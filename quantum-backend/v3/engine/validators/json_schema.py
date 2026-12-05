"""
JSON Schema Validator — QuantumGuru Engine v3
Validates Qwen outputs for Steps 2 and 3.
Auto-retries with corrective prompt if output is malformed.
Patch v3.1: Strip <think>...</think> blocks before JSON extraction (Qwen3 thinking mode).
"""
import json
import re
from typing import Callable, Awaitable

# Required keys for NLP Parser output (Step 2)
NLP_PARSER_REQUIRED = {"entities_count", "entities_name", "slots_count", "slots_name"}

# Required keys for Reasoner output (Step 3)
REASONER_REQUIRED = {"feasible", "reasoning_trace", "verified_constraints"}


def _strip_think_tags(text: str) -> str:
    """Remove <think>...</think> blocks emitted by Qwen3 thinking mode."""
    return re.sub(r'<think>.*?</think>', '', text, flags=re.DOTALL).strip()


def _repair_json_brackets(raw: str) -> str:
    """
    Deterministically repair common LLM minified-JSON syntax glitches:
    - trailing commas before '}' or ']'
    - misplaced/missing closing '}' or ']' (e.g. '...31,42]]}}' -> '...31,42]}}]}')
    - stray trailing closing brackets
    """
    s = raw.strip()
    start = s.find("{")
    if start == -1:
        return s
    s = s[start:]

    # Auto-quote bare NUMBLK_xxx placeholders emitted without quotes (e.g. [9, NUMBLK_000, 41])
    s = re.sub(r'(?<!")\b(NUMBLK_\d{3})\b(?!")', r'"\1"', s)

    # Remove trailing commas before closing brackets/braces
    s = re.sub(r",\s*([}\]])", r"\1", s)

    out: list[str] = []
    stack: list[str] = []
    in_str = False
    escape = False

    for ch in s:
        if in_str:
            out.append(ch)
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
            continue

        if ch == '"':
            in_str = True
            out.append(ch)
        elif ch == "{":
            stack.append("}")
            out.append(ch)
        elif ch == "[":
            stack.append("]")
            out.append(ch)
        elif ch in ("}", "]"):
            if not stack:
                # Drop stray extra closing bracket after root object closed
                continue
            if stack[-1] == ch:
                stack.pop()
                out.append(ch)
            else:
                # If `ch` matches a deeper opener (e.g. missing '}' before ']'), close intermediate frames first
                if ch in stack[-4:]:
                    while stack and stack[-1] != ch:
                        out.append(stack.pop())
                    if stack and stack[-1] == ch:
                        stack.pop()
                        out.append(ch)
                else:
                    # Wrong closer type — emit what the stack expects instead
                    out.append(stack.pop())
        else:
            out.append(ch)
            if not stack and ch in ("\n", "\r") and out:
                break

    while stack:
        out.append(stack.pop())

    repaired = "".join(out)
    repaired = re.sub(r",\s*([}\]])", r"\1", repaired)
    return repaired


def _extract_json(text: str) -> dict:
    """Try to extract JSON from text, even if wrapped in markdown, prose, or <think> tags."""
    # Strip Qwen3 <think> blocks first
    text = _strip_think_tags(text)

    # Direct parse
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    # Try to find JSON block
    patterns = [
        r'```json\s*({.*?})\s*```',
        r'```\s*({.*?})\s*```',
        r'({\s*"[^"]+"\s*:.*})',
    ]
    for pattern in patterns:
        match = re.search(pattern, text, re.DOTALL)
        if match:
            candidate = match.group(1)
            try:
                parsed = json.loads(candidate)
                if isinstance(parsed, dict):
                    return parsed
            except json.JSONDecodeError:
                try:
                    repaired = _repair_json_brackets(candidate)
                    parsed = json.loads(repaired)
                    if isinstance(parsed, dict):
                        print("[VALIDATOR] Repaired minor JSON bracket mismatch successfully.")
                        return parsed
                except json.JSONDecodeError:
                    continue

    # Last-resort repair on full text
    try:
        repaired = _repair_json_brackets(text)
        parsed = json.loads(repaired)
        if isinstance(parsed, dict):
            print("[VALIDATOR] Repaired minor JSON bracket mismatch successfully.")
            return parsed
    except json.JSONDecodeError:
        pass

    raise ValueError(f"No valid JSON found in output: {text[:200]}")


def validate_nlp_parser(data: dict) -> list:
    """Returns list of missing/invalid fields. Empty list = valid."""
    errors = []
    for key in NLP_PARSER_REQUIRED:
        if key not in data:
            errors.append(f"Missing required key: {key}")
    if "entities_count" in data and not isinstance(data["entities_count"], int):
        errors.append("entities_count must be an integer")
    if "slots_count" in data and not isinstance(data["slots_count"], int):
        errors.append("slots_count must be an integer")
    return errors


def validate_reasoner(data: dict) -> list:
    """Returns list of missing/invalid fields. Empty list = valid."""
    errors = []
    for key in REASONER_REQUIRED:
        if key not in data:
            errors.append(f"Missing required key: {key}")
    if "feasible" in data and not isinstance(data["feasible"], bool):
        errors.append("feasible must be a boolean")
    return errors


async def parse_and_validate(
    raw_output: str,
    validator_fn: Callable[[dict], list],
    call_fn: Callable[..., Awaitable[str]],
    system: str,
    user: str,
    step_name: str = "Step",
    max_retries: int = 2,
    max_tokens: int = 4096,
    user_id: str = None,
) -> dict:
    """
    Parse JSON from LLM output, validate, and auto-retry if invalid.

    Args:
        raw_output: Initial LLM response text
        validator_fn: Function that returns list of errors (empty = valid)
        call_fn: Async function to call LLM again (qwen_client.call_qwen)
        system: System prompt for retry
        user: Original user prompt for retry
        step_name: Name for logging
        max_retries: Max retry attempts
    """
    attempt_output = raw_output

    for attempt in range(max_retries + 1):
        try:
            data = _extract_json(attempt_output)
            errors = validator_fn(data)

            if not errors:
                return data  # Valid

            print(f"[VALIDATOR] {step_name} attempt {attempt+1} invalid: {errors}")

            if attempt < max_retries:
                # Retry with corrective prompt
                corrective_user = (
                    f"{user}\n\n"
                    f"Your previous response had errors: {errors}\n"
                    f"Return ONLY valid JSON with these fixes applied. No markdown, no explanation."
                )
                attempt_output = await call_fn(system=system, user=corrective_user, temperature=0.1, max_tokens=max_tokens, user_id=user_id)

        except ValueError as e:
            print(f"[VALIDATOR] {step_name} attempt {attempt+1} parse error: {e}")
            if attempt < max_retries:
                corrective_user = (
                    f"{user}\n\n"
                    f"Return ONLY a raw JSON object. No markdown, no text, no code blocks. Just {{...}}"
                )
                attempt_output = await call_fn(system=system, user=corrective_user, temperature=0.05, max_tokens=max_tokens, user_id=user_id)

    # All retries exhausted — return safe fallback
    print(f"[VALIDATOR] {step_name} failed after {max_retries+1} attempts, using fallback")
    return {}

# Required keys for Pattern Classifier output (v3)
CLASSIFIER_REQUIRED = {"problem_pattern", "confidence"}

# Required keys for Selection Parser output (v3)
SELECTION_REQUIRED = {"entities_count", "entities_name", "objective"}


def validate_pattern_classifier(data: dict) -> list:
    errors = []
    for key in CLASSIFIER_REQUIRED:
        if key not in data:
            errors.append(f"Missing required key: {key}")
    if "problem_pattern" in data and data["problem_pattern"] not in {"selection", "assignment", "scheduling", "routing", "knapsack", "packing", "other"}:
        errors.append(f"Invalid problem_pattern: {data['problem_pattern']}")
    return errors


def validate_selection_parser(data: dict) -> list:
    errors = []
    for key in SELECTION_REQUIRED:
        if key not in data:
            errors.append(f"Missing required key: {key}")
    if "entities_count" in data and not isinstance(data["entities_count"], int):
        errors.append("entities_count must be an integer")
    return errors

# V6 Compositional schema validation
def validate_compositional_parser(data: dict) -> list:
    errors = []
    if "variable_registry" not in data or not isinstance(data["variable_registry"], list) or len(data["variable_registry"]) == 0:
        errors.append("Missing or empty variable_registry list (must define at least 1 decision variable array)")
    else:
        for i, var in enumerate(data["variable_registry"]):
            for key in ["id", "name", "domain", "dimensions"]:
                if key not in var:
                    errors.append(f"Variable {i} missing key: {key}")
            if "domain" in var and var["domain"] not in {"boolean", "integer", "continuous"}:
                errors.append(f"Variable {i} invalid domain: {var['domain']}")

    if "constraint_registry" not in data or not isinstance(data["constraint_registry"], list) or len(data["constraint_registry"]) == 0:
        errors.append("Missing or empty constraint_registry list (must extract at least 1 constraint from the problem)")
    else:
        for i, c in enumerate(data["constraint_registry"]):
            for key in ["id", "name", "family", "operator"]:
                if key not in c:
                    errors.append(f"Constraint {i} missing key: {key}")
            if "operator" in c:
                allowed_ops = {"<=", ">=", "=="}
                if "logical_relation" in c or c.get("family") in {"dependency", "mutual_exclusion"}:
                    allowed_ops.update({"AND", "OR", "IF_THEN", "XOR", "NOT"})
                if c["operator"] not in allowed_ops:
                    errors.append(f"Constraint {i} invalid operator: {c['operator']}")

    return errors
