"""
Server-side Conversation Store for Guru AI (MongoDB Atlas + LRU in-memory fallback).

Prevents client-side history forgery / many-shot assistant-turn priming by:
  1. Keying every conversation strictly by (user_id, project_id, conversation_id),
     where user_id is derived from the HMAC-verified gateway identity token.
  2. Ignoring any client-supplied `history` payload on the API layer.
  3. Persisting only real (user, assistant) turns produced by the server, skipping
     jailbreak-blocked or error turns.
  4. Bounding storage with `$slice: -20` per document and a rolling 7-day TTL index.
"""
from __future__ import annotations

import re
import uuid
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

COLLECTION_NAME = "guru_conversations"
MAX_STORED_TURNS = 20          # Bounded ring buffer inside each MongoDB document
DEFAULT_PROMPT_TURNS = 6       # Turns loaded into the LLM prompt
MAX_TURN_CHARS = 1200          # Cap per stored message
TTL_DAYS = 7                   # Rolling expiration window
MAX_MEM_CONVERSATIONS = 500    # Cap for in-memory LRU fallback

_CONV_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def normalize_conversation_id(raw_id: Optional[str]) -> str:
    """Validate client-supplied conversation_id or mint a fresh server UUID."""
    if isinstance(raw_id, str):
        candidate = raw_id.strip()
        if _CONV_ID_RE.match(candidate):
            return candidate
    return f"conv_{uuid.uuid4().hex[:16]}"


class ConversationStore:
    """Async conversation store backed by MongoDB (Motor) with in-memory LRU fallback."""

    def __init__(self, db: Any = None) -> None:
        self._db = db
        self._indexes_ensured = False
        self._mem: "OrderedDict[Tuple[str, str, str], List[Dict[str, str]]]" = OrderedDict()

    def attach_db(self, db: Any) -> None:
        self._db = db
        self._indexes_ensured = False

    async def ensure_indexes(self) -> None:
        if self._db is None or self._indexes_ensured:
            return
        try:
            col = self._db[COLLECTION_NAME]
            await col.create_index(
                [("user_id", 1), ("project_id", 1), ("conversation_id", 1)],
                unique=True,
                name="uniq_user_project_conv",
            )
            await col.create_index(
                [("expires_at", 1)],
                expireAfterSeconds=0,
                name="ttl_expires_at",
            )
            self._indexes_ensured = True
        except Exception as exc:
            print(f"[ConversationStore] Index creation skipped/failed: {exc}")

    def _mem_get(self, key: Tuple[str, str, str], limit: int) -> List[Dict[str, str]]:
        turns = self._mem.get(key)
        if not turns:
            return []
        self._mem.move_to_end(key)
        return [{"role": t["role"], "content": t["content"]} for t in turns[-limit:]]

    def _mem_append(self, key: Tuple[str, str, str], user_text: str, assistant_text: str) -> None:
        turns = self._mem.get(key, [])
        turns.append({"role": "user", "content": user_text})
        turns.append({"role": "assistant", "content": assistant_text})
        if len(turns) > MAX_STORED_TURNS:
            turns = turns[-MAX_STORED_TURNS:]
        self._mem[key] = turns
        self._mem.move_to_end(key)
        while len(self._mem) > MAX_MEM_CONVERSATIONS:
            self._mem.popitem(last=False)

    async def load_recent_turns(
        self,
        user_id: str,
        project_id: str,
        conversation_id: str,
        limit: int = DEFAULT_PROMPT_TURNS,
    ) -> List[Dict[str, str]]:
        """Load the last `limit` verified turns for (user_id, project_id, conversation_id)."""
        key = (user_id, project_id, conversation_id)
        if self._db is not None:
            try:
                await self.ensure_indexes()
                col = self._db[COLLECTION_NAME]
                doc = await col.find_one(
                    {"user_id": user_id, "project_id": project_id, "conversation_id": conversation_id},
                    {"turns": {"$slice": -limit}},
                )
                if doc and isinstance(doc.get("turns"), list):
                    result = [
                        {"role": t["role"], "content": t["content"]}
                        for t in doc["turns"]
                        if t.get("role") in ("user", "assistant") and isinstance(t.get("content"), str)
                    ]
                    return result[-limit:]
                return []
            except Exception as exc:
                print(f"[ConversationStore] Mongo read failed, falling back to memory: {exc}")
        return self._mem_get(key, limit)

    async def append_exchange(
        self,
        user_id: str,
        project_id: str,
        conversation_id: str,
        user_text: str,
        assistant_text: str,
        workspace_mode: str = "ide_qiskit",
    ) -> None:
        """Persist a verified (user, assistant) exchange."""
        u_clean = (user_text or "").strip()[:MAX_TURN_CHARS]
        a_clean = (assistant_text or "").strip()[:MAX_TURN_CHARS]
        if not u_clean or not a_clean:
            return

        key = (user_id, project_id, conversation_id)
        self._mem_append(key, u_clean, a_clean)

        if self._db is not None:
            try:
                await self.ensure_indexes()
                now = datetime.now(timezone.utc)
                expires_at = now + timedelta(days=TTL_DAYS)
                col = self._db[COLLECTION_NAME]
                new_turns = [
                    {"role": "user", "content": u_clean, "ts": now},
                    {"role": "assistant", "content": a_clean, "ts": now},
                ]
                await col.update_one(
                    {"user_id": user_id, "project_id": project_id, "conversation_id": conversation_id},
                    {
                        "$setOnInsert": {
                            "user_id": user_id,
                            "project_id": project_id,
                            "conversation_id": conversation_id,
                            "created_at": now,
                        },
                        "$set": {
                            "workspace_mode": workspace_mode,
                            "updated_at": now,
                            "expires_at": expires_at,
                        },
                        "$inc": {"turn_count": 2},
                        "$push": {
                            "turns": {
                                "$each": new_turns,
                                "$slice": -MAX_STORED_TURNS,
                            }
                        },
                    },
                    upsert=True,
                )
            except Exception as exc:
                print(f"[ConversationStore] Mongo write failed (kept in memory): {exc}")

    async def clear_conversation(
        self,
        user_id: str,
        project_id: str,
        conversation_id: str,
    ) -> None:
        """Delete a conversation from both memory and MongoDB."""
        self._mem.pop((user_id, project_id, conversation_id), None)
        if self._db is not None:
            try:
                await self._db[COLLECTION_NAME].delete_one(
                    {"user_id": user_id, "project_id": project_id, "conversation_id": conversation_id}
                )
            except Exception as exc:
                print(f"[ConversationStore] Mongo delete failed: {exc}")
