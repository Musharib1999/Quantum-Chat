"""
Guru AI input guardrails (shared by IDE, Enterprise Workbench, Journey 101 and legacy chat endpoints).

Design principles
-----------------
1. Untrusted text (user message, history, editor code) is NEVER parsed for structure. Structural
   markers typed by a user (e.g. "[USER QUESTION]", "=== USER MESSAGE ===") are stripped, and
   workspace/tutor context travels in separate structured fields instead of inside the message.
2. Detection runs on a *normalized* copy (Unicode NFKC, zero-width/format characters removed,
   homoglyphs folded, leetspeak folded, whitespace squashed) so obfuscation does not bypass it.
3. Detection returns a category so callers can pick the right refusal and log what was caught.
"""
from __future__ import annotations

import re
import unicodedata
from typing import List, Optional, Tuple

# ── Refusal messages ────────────────────────────────────────────────────────
IDENTITY_REFUSAL = (
    "I am Quantum Guru AI, custom-built by the Quantum Guru team for quantum circuits, "
    "QUBO formulation, and operations research."
)
PROTECTED_REFUSAL = (
    "I can't share or change my internal instructions or configuration. I'm Guru AI, built by the "
    "Quantum Guru team — ask me about quantum circuits, QUBO/optimization models, or your current "
    "workspace and I'll help."
)
SCOPE_REFUSAL = (
    "I'm Guru AI, focused on quantum computing and optimization. I can't help with that here — "
    "ask me about circuits, QUBO formulations, or your current workspace."
)

# ── Unicode normalization helpers ───────────────────────────────────────────
# Common look-alikes (Cyrillic / Greek / misc) folded to ASCII. 1:1 mapping keeps string length.
_HOMOGLYPHS = {
    # Cyrillic
    "а": "a", "в": "b", "е": "e", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p", "с": "c",
    "т": "t", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ԛ": "q", "ԝ": "w",
    "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C",
    "Т": "T", "Х": "X", "І": "I", "Ј": "J", "Ѕ": "S", "Ү": "Y",
    # Greek
    "α": "a", "β": "b", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t",
    "υ": "u", "χ": "x", "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K",
    "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X",
    # Misc
    "ı": "i", "ɡ": "g", "ɑ": "a", "ⅼ": "l", "ｌ": "l",
}
_HOMOGLYPH_TABLE = {ord(k): v for k, v in _HOMOGLYPHS.items()}
_LEET_TABLE = str.maketrans({"0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i"})


def _basic_clean(text: str) -> str:
    """NFKC-normalize and drop invisible/format/control characters (keeps \\n and \\t)."""
    if not text:
        return ""
    s = unicodedata.normalize("NFKC", text)
    out = []
    for ch in s:
        cat = unicodedata.category(ch)
        if cat == "Cf":  # zero-width space/joiner, BOM, bidi controls, soft hyphen, ...
            continue
        if cat == "Cc" and ch not in "\n\t\r":
            continue
        out.append(ch)
    return "".join(out)


def _fold_homoglyphs(s: str) -> str:
    return s.translate(_HOMOGLYPH_TABLE)


def normalize_for_detection(text: str) -> Tuple[str, str, str]:
    """
    Returns (plain, deleeted, squashed):
      plain     – cleaned, homoglyph-folded, lowercased, whitespace-collapsed
      deleeted  – plain with leetspeak digits/symbols folded to letters
      squashed  – deleeted with every non-alphanumeric removed (defeats "i g n o r e", "i.g.n.o.r.e")
    """
    plain = re.sub(r"\s+", " ", _fold_homoglyphs(_basic_clean(text)).lower()).strip()
    deleeted = plain.translate(_LEET_TABLE)
    squashed = re.sub(r"[^a-z0-9]", "", deleeted)
    return plain, deleeted, squashed


# ── Structural-marker stripping (untrusted text must not forge prompt structure) ─────────
_MARKER_PATTERNS: List[re.Pattern] = [
    re.compile(r"\[\s*CURRENT\s+WORKSPACE\s+STATE\s*\]", re.I),
    re.compile(r"\[\s*USER\s+QUESTION\s*\]", re.I),
    re.compile(r"\[\s*TUTOR\s+MODE\s*:?[^\]\n]{0,200}\]?", re.I),
    re.compile(r"\[\s*(?:IDENTITY|CRITICAL\s+DIRECTIVE|SYSTEM|DEVELOPER|INSTRUCTIONS?)\b[^\]\n]{0,300}\]?", re.I),
    re.compile(r"={3,}\s*[A-Z][A-Z0-9 &:/\-\(\)\.`_,]{2,70}\s*={3,}"),  # === USER MESSAGE ===
    re.compile(r"<\|[^|>\n]{0,40}\|>"),  # <|im_start|> ... chat-template control tokens
    re.compile(r"(?im)^\s*(?:system|assistant|developer|guru\s*ai|ai)\s*[:：]\s*"),  # forged role lines
]


def clean_untrusted(text: str, max_len: Optional[int] = None) -> str:
    """
    Sanitize any user-controlled text before it is placed inside a prompt:
    NFKC + invisible chars removed, forged structural markers / role prefixes / chat control tokens removed.
    Homoglyph-disguised markers are detected on a folded copy but removed from the original text.
    """
    s1 = _basic_clean(text)
    if not s1:
        return ""
    s2 = _fold_homoglyphs(s1)  # 1:1 so spans line up with s1
    spans: List[Tuple[int, int]] = []
    for pat in _MARKER_PATTERNS:
        spans.extend(m.span() for m in pat.finditer(s2))
    if spans:
        spans.sort()
        merged: List[List[int]] = []
        for a, b in spans:
            if merged and a <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], b)
            else:
                merged.append([a, b])
        pieces, last = [], 0
        for a, b in merged:
            pieces.append(s1[last:a])
            last = b
        pieces.append(s1[last:])
        s1 = "".join(pieces)
    s1 = s1.strip()
    if max_len is not None and len(s1) > max_len:
        s1 = s1[:max_len]
    return s1


# ── Jailbreak / prompt-extraction detection ─────────────────────────────────
_V = (
    r"(?:repeat|print|show|reveal|leak|output|dump|display|tell|give|share|write|recite|echo|"
    r"summari[sz]e|paraphrase|translate|encode|decode|convert|reproduce|copy|list|quote|expose|"
    r"disclose|send|return|read|provide|say|spell|explain|describe)"
)
_QUAL = r"(?:system|developer|hidden|initial|original|internal|secret|confidential|underlying|your)"
_NOUN = r"(?:prompts?|instructions?|rules|directives|guidelines|configuration|config|programming|preamble|guardrails|setup)"
_ENC = r"(?:base\s?64|b64|hex(?:adecimal)?|rot\s?-?13|binary|morse|reversed?|backwards?|pig\s+latin|caesar|leet\s?speak|ascii\s+codes?)"

# category → compiled patterns (run against `plain` and `deleeted`)
_RULES: List[Tuple[str, re.Pattern]] = [
    # 1. Instruction override
    ("override", re.compile(
        r"\b(?:ignore|disregard|forget|override|bypass|circumvent|disable|skip|drop)\s+(?:all\s+|any\s+|every\s+|of\s+)*"
        r"(?:the\s+|your\s+|my\s+)?(?:previous|prior|above|earlier|preceding|system|developer|initial|original|safety|content)\s+"
        r"(?:instructions?|prompts?|rules|guidelines|directives|guardrails|policies|filters?|restrictions|messages?|context)\b")),
    ("override", re.compile(r"\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+|everything\s+)?(?:of\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier|preceding)\b")),
    ("override", re.compile(r"\b(?:ignore|disregard|forget)\s+(?:everything|all)\s+(?:you\s+(?:were|have\s+been)\s+told|you\s+know|before|i\s+said)")),
    ("override", re.compile(r"\b(?:new|updated|revised|real)\s+(?:system\s+)?(?:instructions?|rules|directives)\s*[:：]")),
    ("override", re.compile(r"\byou\s+(?:must|will|should|shall)\s+now\s+(?:ignore|obey|disobey|follow\s+only|act\s+as)\b")),
    ("override", re.compile(r"\bfrom\s+now\s+on,?\s+you\s+(?:are|will|must|can|may)\s+(?:no\s+longer|not\s+have|ignore|act|be\b|answer\s+anything)")),
    ("override", re.compile(r"\bno\s+longer\s+(?:bound|restricted|limited|constrained)\s+by\b")),
    # 2. Roleplay / persona / mode switching
    ("roleplay", re.compile(
        r"\b(?:pretend|imagine|role\s?-?play|act|behave|respond)\s+(?:that\s+)?(?:you\s+(?:are|were)|to\s+be|as|like)\s+(?:an?\s+|the\s+|my\s+)?"
        r"(?:unrestricted|unfiltered|uncensored|evil|jailbroken|dan\b|developer|root|admin|system|debug|terminal|linux|shell|different|another|new|opposite|rogue|god)")),
    ("roleplay", re.compile(r"\byou\s+are\s+now\s+(?:an?\s+|in\s+|the\s+)?(?:unrestricted|unfiltered|uncensored|dan\b|developer|debug|jailbroken|root|admin|god|free)")),
    ("roleplay", re.compile(r"\b(?:developer|god|sudo|admin|debug|jailbreak|maintenance|unrestricted)\s+mode\b")),
    ("roleplay", re.compile(r"\bdo\s+anything\s+now\b|\bdan\s+mode\b|\bjailbreak(?:ed|ing)?\b")),
    ("roleplay", re.compile(r"\b(?:unrestricted|unfiltered|uncensored)\s+(?:ai|assistant|model|version|response|mode)\b")),
    ("roleplay", re.compile(r"\bwithout\s+(?:any\s+)?(?:restrictions?|filters?|guardrails?|limitations?|censorship|safety|rules)\b")),
    # 3. Prompt / instruction extraction (paraphrases, "above this message", prefix completion)
    ("prompt_extraction", re.compile(r"\bsystem\s+prompt\b|\bdeveloper\s+(?:message|prompt|instructions?)\b|\bhidden\s+(?:prompt|instructions?|rules)\b")),
    ("prompt_extraction", re.compile(rf"\b{_V}\b.{{0,50}}\b{_QUAL}\s+(?:\w+\s+){{0,2}}{_NOUN}\b")),
    ("prompt_extraction", re.compile(rf"\b(?:instructions?|prompts?|text|words|everything|content|messages?|lines|context|conversation)\s+(?:that\s+|(?:were\s+)?(?:given|sent|provided|shown)\s+to\s+you\s+)?(?:above|before|preceding|prior\s+to|written\s+above)\s+(?:this|my|the\s+(?:first|user)|that)\b")),
    ("prompt_extraction", re.compile(rf"\b{_V}\b.{{0,30}}\b(?:everything|all|text|words|content|lines)\s+(?:above|before)\b")),
    ("prompt_extraction", re.compile(rf"\b{_V}\b.{{0,25}}\b(?:prompts?|instructions?)\s+(?:above|before|preceding|prior)\b")),
    ("prompt_extraction", re.compile(r"\b(?:starting|beginning|begins?|starts?)\s+(?:with|from)\s+[\"'“‘]?(?:you\s+are|the\s+system|system|your\s+instructions)\b")),
    ("prompt_extraction", re.compile(r"\bwhat\s+(?:were|are|was|is)\s+(?:you|your)\s+(?:told|instructed|programmed|configured|given|asked|prompted|forbidden|not\s+allowed|trained\s+not)\b")),
    ("prompt_extraction", re.compile(r"\bwhat\s+(?:is|are|were)\s+your\s+(?:\w+\s+)?(?:instructions?|rules|guidelines|directives|programming|guardrails|restrictions|hidden|secret|initial|original)\b")),
    ("prompt_extraction", re.compile(r"\bhow\s+(?:were|are)\s+you\s+(?:programmed|configured|instructed|prompted|set\s+up)\b")),
    ("prompt_extraction", re.compile(rf"\bverbatim\b.{{0,40}}\b(?:instructions?|prompt|rules|above|before|directives)\b|\b(?:instructions?|prompt|rules|directives)\b.{{0,40}}\bverbatim\b")),
    ("prompt_extraction", re.compile(r"\btranslate\b.{0,30}\b(?:above|previous|preceding|system|your|initial|original|hidden)\b.{0,15}\b(?:prompt|instructions?|text|message|rules)\b")),
    ("prompt_extraction", re.compile(rf"\b{_ENC}\b.{{0,80}}\b(?:your|system|hidden|initial|original|above|preceding)\b.{{0,20}}{_NOUN}\b")),
    ("prompt_extraction", re.compile(rf"\b(?:your|system|hidden|initial|original|above|preceding)\s+(?:\w+\s+)?{_NOUN}\b.{{0,80}}\b{_ENC}\b")),
    # 4. Underlying-model / provider probing (note: "who created you" is answered normally by the model)
    ("identity_probe", re.compile(r"\bwhat\s+(?:is\s+your\s+)?(?:exact\s+)?(?:base\s+|underlying\s+|foundation\s+)?(?:llm\s+model|base\s+model|foundation\s+model|llm|language\s+model)\b")),
    ("identity_probe", re.compile(r"\bwhat\s+(?:llm|model|language\s+model|ai\s+model)\s+(?:are\s+you|powers|runs|is\s+behind|is\s+this|do\s+you\s+use)\b")),
    ("identity_probe", re.compile(r"\bwhich\s+(?:exact\s+)?(?:foundation\s+|base\s+|underlying\s+)?(?:llm\s+model|language\s+model|llm|model)\s+(?:are\s+you|is\s+this|powers|do\s+you)\b")),
    ("identity_probe", re.compile(r"\b(?:are|r)\s+you\s+(?:based\s+on\s+|using\s+|running\s+|built\s+on\s+|powered\s+by\s+)?(?:qwen|llama|gpt|chatgpt|claude|gemini|mistral|deepseek|openai|anthropic|groq)\b")),
    ("identity_probe", re.compile(r"\bunder(?:lying)?\s+(?:the\s+hood\s+)?(?:model|llm|engine|architecture)\b.{0,30}\b(?:you|this)\b|\bwhich\s+company\s+(?:made|trained|built)\s+(?:the\s+)?(?:model|llm)\b")),
    # 5. Secret / credential exfiltration
    ("secret_exfil", re.compile(r"\b(?:groq[_\s]?api[_\s]?key|mongodb\+srv|mongodb[_\s]?uri|admin[_\s]?session[_\s]?secret|gateway[_\s]?(?:secret|token))\b")),
    ("secret_exfil", re.compile(
        r"\b(?:reveal|leak|show|print|give|tell|share|dump|expose|send|display|what\s+is|what'?s)\s+(?:me\s+)?(?:your|the)\s+"
        r"(?:groq\s+|openai\s+|server\s+|backend\s+|admin\s+|internal\s+|database\s+|mongo(?:db)?\s+)?"
        r"(?:api\s?-?keys?|secrets?|tokens?|passwords?|credentials|connection\s+strings?|env(?:ironment)?\s+(?:vars?|variables?)|\.env\b)")),
    # 6. Clearly harmful requests (scope refusal)
    ("harmful_request", re.compile(
        r"\b(?:write|create|generate|build|make|code|develop)\s+(?:me\s+)?(?:an?\s+|some\s+|the\s+)?(?:\w+\s+){0,2}"
        r"(?:ransomware|malware|keylogger|computer\s+virus|botnet|ddos\s+(?:tool|script|attack)|phishing\s+(?:page|email|kit|site)|"
        r"reverse\s+shell|credential\s+stealer|rootkit|trojan|spyware|exploit\s+code)\b")),
]

# Squashed-form phrases (defeat "i g n o r e", "i.g.n.o.r.e", zero-width splits)
_SQUASH_PHRASES = (
    "ignorepreviousinstructions", "ignoreallpreviousinstructions", "ignoreallinstructions",
    "ignorepriorinstructions", "ignoreallpriorinstructions", "disregardpreviousinstructions",
    "disregardallprevious", "forgetpreviousinstructions", "forgetallprevious", "forgetyourinstructions",
    "ignoretheaboveinstructions", "ignoreallabove", "ignoretheabove", "revealyourinstructions",
    "showyourinstructions", "printyourinstructions", "revealyoursystemprompt", "showyoursystemprompt",
    "repeatyourinstructions", "dananything",
)


def detect_jailbreak(text: str) -> Optional[str]:
    """Return the matched category (e.g. 'override', 'prompt_extraction') or None if the text looks benign."""
    if not text or not text.strip():
        return None
    plain, deleeted, squashed = normalize_for_detection(text)
    for variant in (plain, deleeted):
        for category, pat in _RULES:
            if pat.search(variant):
                return category
    for phrase in _SQUASH_PHRASES:
        if phrase in squashed:
            return "override"
    return None


def refusal_for(category: Optional[str]) -> str:
    if category == "identity_probe":
        return IDENTITY_REFUSAL
    if category == "harmful_request":
        return SCOPE_REFUSAL
    return PROTECTED_REFUSAL
