# -*- coding: utf-8 -*-
"""
Versioned Standards Knowledge Base (KB) Loader & Strict Linter.

Guarantees:
  - Every KB file parses cleanly into StandardJurisdictionKB.
  - Every KB has a valid primary_source_url (https://...), publication_date, and
    non-empty algorithm_rules with section_ref citations.
  - Every date ordering is consistent (deprecated_after <= disallowed_after).
  - Unreviewed KBs are explicitly surfaced to callers so no unverified date is
    ever presented as certified fact.
"""
from __future__ import annotations

from pathlib import Path
from typing import Dict, List, Optional, Tuple
import yaml

from .schema import Jurisdiction, StandardJurisdictionKB

KB_DIR = Path(__file__).resolve().parent / "kb"


def load_all_kbs(kb_dir: Path = KB_DIR) -> Dict[Jurisdiction, StandardJurisdictionKB]:
    """Load and validate all YAML standards KB files in kb_dir."""
    kbs: Dict[Jurisdiction, StandardJurisdictionKB] = {}
    for yml_path in sorted(kb_dir.glob("*.yaml")):
        raw = yaml.safe_load(yml_path.read_text(encoding="utf-8"))
        kb = StandardJurisdictionKB.model_validate(raw)
        kbs[kb.jurisdiction] = kb
    return kbs


def lint_kbs(kb_dir: Path = KB_DIR) -> Tuple[bool, List[str]]:
    """
    Strict linter for Standards KB YAML files.
    Returns (passed, error_messages).
    """
    errors: List[str] = []
    files = sorted(kb_dir.glob("*.yaml"))
    if not files:
        return False, ["No KB YAML files found."]

    seen_ids = set()
    for yml_path in files:
        try:
            raw = yaml.safe_load(yml_path.read_text(encoding="utf-8"))
            kb = StandardJurisdictionKB.model_validate(raw)
        except Exception as e:
            errors.append(f"{yml_path.name}: schema validation failed: {e}")
            continue

        if kb.kb_id in seen_ids:
            errors.append(f"{yml_path.name}: duplicate kb_id '{kb.kb_id}'")
        seen_ids.add(kb.kb_id)

        if not kb.primary_source_url.startswith("https://"):
            errors.append(f"{yml_path.name}: primary_source_url must be https://")
        if kb.review_status == "approved" and (not kb.reviewer or not kb.reviewed_at):
            errors.append(f"{yml_path.name}: review_status='approved' requires reviewer and reviewed_at")
        if not kb.algorithm_rules:
            errors.append(f"{yml_path.name}: algorithm_rules is empty")

        seen_algos = set()
        for rule in kb.algorithm_rules:
            if rule.algorithm_family in seen_algos:
                errors.append(f"{yml_path.name}: duplicate algorithm_family '{rule.algorithm_family}'")
            seen_algos.add(rule.algorithm_family)
            if not rule.section_ref.strip():
                errors.append(f"{yml_path.name}/{rule.algorithm_family}: missing section_ref citation")
            if rule.deprecated_after and rule.disallowed_after and rule.deprecated_after > rule.disallowed_after:
                errors.append(
                    f"{yml_path.name}/{rule.algorithm_family}: deprecated_after ({rule.deprecated_after}) "
                    f"> disallowed_after ({rule.disallowed_after})"
                )

    return len(errors) == 0, errors
