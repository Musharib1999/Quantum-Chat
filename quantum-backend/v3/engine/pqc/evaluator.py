# -*- coding: utf-8 -*-
"""
Deterministic PQC Standards Evaluator, Per-Jurisdiction Gap Matrix,
Mosca HNDL Risk Scorer, and Crypto-Agility Scorer.

Zero LLM calls in compliance decisions: every finding traces to a specific
versioned KB rule, section reference, primary URL, and effective date.
"""
from __future__ import annotations

from datetime import date
from typing import Dict, List, Optional, Tuple

from .ingestion import normalize_algorithm
from .kb_loader import load_all_kbs
from .schema import (
    AssetRecord,
    AssetRiskScore,
    AssessmentFinding,
    ComplianceStatus,
    CryptoUse,
    Jurisdiction,
    JurisdictionGapSummary,
    PqcAssessmentRequest,
    PqcAssessmentResult,
    Severity,
    StandardAlgorithmRule,
    StandardJurisdictionKB,
)

AGILITY_BASE_SCORES: Dict[str, float] = {
    "config_driven": 95.0,
    "library_upgrade": 75.0,
    "code_refactor": 45.0,
    "hardware_replacement": 20.0,
    "unknown": 40.0,
}

CRITICALITY_WEIGHT: Dict[str, float] = {
    "critical": 1.0,
    "high": 0.85,
    "medium": 0.65,
    "low": 0.45,
}

EXPOSURE_WEIGHT: Dict[str, float] = {
    "internet_facing": 1.0,
    "partner_network": 0.90,
    "field_device": 0.85,
    "offline_archive": 0.75,
    "internal": 0.65,
}


def _check_min_strength(family: str, bits: Optional[int], min_spec: Optional[str]) -> bool:
    """Return True if algorithm parameter/key size meets the KB minimum requirement."""
    if not min_spec:
        return True
    # Extract numeric level from min_spec (e.g., 'ML-KEM-1024' -> 1024, '256' -> 256, 'ML-DSA-87' -> 87)
    import re
    m = re.search(r"(\d+)", min_spec)
    if not m or bits is None:
        return True
    req_num = int(m.group(1))
    return bits >= req_num


def _evaluate_use_against_kb(
    asset: AssetRecord,
    cu: CryptoUse,
    kb: StandardJurisdictionKB,
    assessment_date: date,
) -> Tuple[ComplianceStatus, Severity, Optional[date], str, str, str]:
    """
    Deterministic evaluation of one CryptoUse against one Jurisdiction KB at `assessment_date`.
    Returns: (status, severity, deadline, citation, message, recommended_action)
    """
    fam, parsed_bits, is_hybrid, is_pqc = normalize_algorithm(cu.algorithm)
    bits = cu.key_size_bits or parsed_bits
    family = cu.algorithm_family or fam

    matched_rule: Optional[StandardAlgorithmRule] = None
    for r in kb.algorithm_rules:
        if r.algorithm_family.upper() == family.upper():
            matched_rule = r
            break

    if matched_rule is None:
        return (
            "unknown",
            "info",
            None,
            f"{kb.name} (no explicit rule for '{family}')",
            f"Algorithm '{cu.algorithm}' ({family}) is not explicitly listed in {kb.kb_id}; manual review recommended.",
            "Verify algorithm against primary standard text or replace with an approved PQC/symmetric primitive.",
        )

    citation = f"{kb.name} — {matched_rule.section_ref}"

    # Determine applicable deadline for this asset category
    category_deadline = matched_rule.exclusive_use_by_category.get(asset.category)
    disallowed_date = category_deadline or matched_rule.disallowed_after
    deprecated_date = matched_rule.deprecated_after

    # 1. Already non-compliant classically (e.g., 3DES, SHA-1)
    if matched_rule.status_now == "non_compliant" or (disallowed_date and assessment_date > disallowed_date):
        return (
            "non_compliant",
            "critical",
            disallowed_date,
            citation,
            f"'{cu.algorithm}' is disallowed under {kb.jurisdiction} (deadline {disallowed_date or 'immediate'}). {matched_rule.rationale}",
            f"Replace immediately with {matched_rule.recommended_replacement or 'approved PQC alternative'}.",
        )

    # 2. Approved PQC or quantum-safe symmetric/hash — verify parameter/key-size minimum!
    if not matched_rule.quantum_vulnerable:
        meets_min = _check_min_strength(family, bits, matched_rule.min_key_bits_or_param)
        if not meets_min:
            return (
                "non_compliant" if family in ("AES", "SHA2") else "transitional",
                "high",
                disallowed_date,
                citation,
                f"'{cu.algorithm}' is below the {kb.jurisdiction} minimum parameter/key strength ({matched_rule.min_key_bits_or_param}).",
                f"Upgrade to {matched_rule.recommended_replacement or matched_rule.min_key_bits_or_param}.",
            )
        return (
            "compliant",
            "info",
            None,
            citation,
            f"'{cu.algorithm}' meets {kb.jurisdiction} quantum-safe requirements.",
            "Maintain crypto-agility and monitor parameter-set updates.",
        )

    # 3. Quantum-vulnerable classical public-key algorithm (RSA, ECDSA, ECDH, EdDSA)
    if deprecated_date and assessment_date > deprecated_date:
        return (
            "deprecated",
            "high",
            disallowed_date,
            citation,
            f"'{cu.algorithm}' is deprecated under {kb.jurisdiction} after {deprecated_date} (disallowed after {disallowed_date}).",
            f"Migrate to {matched_rule.recommended_replacement} prior to {disallowed_date}.",
        )

    # Transitional window (before deprecation date)
    sev: Severity = "high" if asset.business_criticality == "critical" else "medium"
    if cu.purpose == "key_exchange" and asset.data_confidentiality_years >= 10:
        sev = "high"
    return (
        "transitional",
        sev,
        disallowed_date or deprecated_date,
        citation,
        f"'{cu.algorithm}' is quantum-vulnerable (transitional under {kb.jurisdiction}; target migration by {disallowed_date or deprecated_date}).",
        f"Plan migration to {matched_rule.recommended_replacement} and track in CBOM.",
    )


def evaluate_pqc_posture(
    request: PqcAssessmentRequest,
    kbs: Optional[Dict[Jurisdiction, StandardJurisdictionKB]] = None,
) -> PqcAssessmentResult:
    """
    Run full deterministic PQC readiness assessment across all assets and
    selected jurisdictions.
    """
    loaded_kbs = kbs if kbs is not None else load_all_kbs()
    cfg = request.config
    active_kbs = [loaded_kbs[j] for j in cfg.jurisdictions if j in loaded_kbs]

    findings: List[AssessmentFinding] = []
    asset_scores: List[AssetRiskScore] = []

    gap_counters: Dict[Jurisdiction, Dict[str, int]] = {
        kb.jurisdiction: {"compliant": 0, "transitional": 0, "deprecated": 0, "non_compliant": 0, "unknown": 0}
        for kb in active_kbs
    }
    gap_earliest_deadline: Dict[Jurisdiction, Optional[date]] = {kb.jurisdiction: None for kb in active_kbs}

    total_crypto_uses = 0
    quantum_vulnerable_assets = 0
    hndl_exposed_assets = 0
    finding_seq = 0

    for asset in request.assets:
        total_crypto_uses += len(asset.crypto_uses)
        q_vuln_uses = 0
        earliest_asset_deadline: Optional[date] = None
        agility_vals: List[float] = []

        for cu in asset.crypto_uses:
            fam, _, _, is_pqc = normalize_algorithm(cu.algorithm)
            agility_vals.append(AGILITY_BASE_SCORES.get(cu.agility, 40.0))

            use_is_vuln = False
            for kb in active_kbs:
                status, severity, deadline, citation, msg, action = _evaluate_use_against_kb(
                    asset, cu, kb, cfg.assessment_date
                )
                gap_counters[kb.jurisdiction][status] += 1
                if deadline is not None:
                    cur_j_dl = gap_earliest_deadline[kb.jurisdiction]
                    if cur_j_dl is None or deadline < cur_j_dl:
                        gap_earliest_deadline[kb.jurisdiction] = deadline
                    if earliest_asset_deadline is None or deadline < earliest_asset_deadline:
                        earliest_asset_deadline = deadline

                if status in ("transitional", "deprecated", "non_compliant"):
                    use_is_vuln = True

                finding_seq += 1
                findings.append(
                    AssessmentFinding(
                        finding_id=f"PQC-{finding_seq:04d}",
                        asset_id=asset.id,
                        asset_name=asset.name,
                        crypto_use_id=cu.id,
                        jurisdiction=kb.jurisdiction,
                        kb_id=kb.kb_id,
                        kb_review_status=kb.review_status,
                        status=status,
                        severity=severity,
                        algorithm=cu.algorithm,
                        purpose=cu.purpose,
                        deadline=deadline,
                        evidence_source=cu.evidence_source,
                        evidence_confidence=cu.evidence_confidence,
                        citation=citation,
                        primary_source_url=kb.primary_source_url,
                        message=msg,
                        recommended_action=action,
                    )
                )

            if use_is_vuln:
                q_vuln_uses += 1

        if q_vuln_uses > 0:
            quantum_vulnerable_assets += 1

        # Mosca's Inequality: X (confidentiality yrs) + Y (migration yrs) > Z (CRQC horizon yrs)
        mosca_margin = round(
            cfg.crqc_horizon_years - (asset.data_confidentiality_years + asset.estimated_migration_years), 2
        )
        hndl_exposed = q_vuln_uses > 0 and mosca_margin < 0.0
        if hndl_exposed:
            hndl_exposed_assets += 1

        # Explainable HNDL Risk Score (0..100)
        if q_vuln_uses == 0:
            hndl_score = 0.0
        else:
            vuln_ratio = q_vuln_uses / max(1, len(asset.crypto_uses))
            # Mosca pressure: 1.0 when margin <= -5 yrs, 0.7 at margin=0, tapering to 0.25 at +10 yrs
            mosca_pressure = min(1.0, max(0.25, 0.70 - (mosca_margin * 0.06)))
            crit_w = CRITICALITY_WEIGHT.get(asset.business_criticality, 0.75)
            exp_w = EXPOSURE_WEIGHT.get(asset.exposure, 0.75)
            hndl_score = round(min(100.0, 100.0 * mosca_pressure * crit_w * exp_w * (0.6 + 0.4 * vuln_ratio)), 2)

        agility_score = round(sum(agility_vals) / len(agility_vals), 2) if agility_vals else 50.0

        if hndl_score >= 75.0 or any(f.asset_id == asset.id and f.severity == "critical" for f in findings):
            priority = "P0_IMMEDIATE"
        elif hndl_score >= 55.0:
            priority = "P1_HIGH"
        elif hndl_score >= 30.0:
            priority = "P2_MEDIUM"
        else:
            priority = "P3_LOW"

        asset_scores.append(
            AssetRiskScore(
                asset_id=asset.id,
                asset_name=asset.name,
                category=asset.category,
                hndl_exposed=hndl_exposed,
                mosca_margin_years=mosca_margin,
                hndl_risk_score=hndl_score,
                crypto_agility_score=agility_score,
                quantum_vulnerable_uses=q_vuln_uses,
                total_crypto_uses=len(asset.crypto_uses),
                earliest_regulatory_deadline=earliest_asset_deadline,
                overall_priority=priority,
            )
        )

    # Sort assets highest risk first
    asset_scores.sort(key=lambda a: (-a.hndl_risk_score, a.asset_id))

    jurisdiction_gaps = [
        JurisdictionGapSummary(
            jurisdiction=kb.jurisdiction,
            kb_name=kb.name,
            kb_version=kb.version,
            review_status=kb.review_status,
            compliant_count=gap_counters[kb.jurisdiction]["compliant"],
            transitional_count=gap_counters[kb.jurisdiction]["transitional"],
            deprecated_count=gap_counters[kb.jurisdiction]["deprecated"],
            non_compliant_count=gap_counters[kb.jurisdiction]["non_compliant"],
            unknown_count=gap_counters[kb.jurisdiction]["unknown"],
            earliest_deadline=gap_earliest_deadline[kb.jurisdiction],
        )
        for kb in active_kbs
    ]

    # Overall readiness score: 100 - avg(asset HNDL risk) weighted with compliance ratio
    if asset_scores:
        avg_risk = sum(a.hndl_risk_score for a in asset_scores) / len(asset_scores)
        overall_readiness = round(max(0.0, min(100.0, 100.0 - avg_risk)), 2)
    else:
        overall_readiness = 100.0

    unreviewed = [kb.kb_id for kb in active_kbs if kb.review_status != "approved"]
    return PqcAssessmentResult(
        organization_name=request.organization_name,
        sector=cfg.sector,
        assessment_date=cfg.assessment_date,
        crqc_horizon_years=cfg.crqc_horizon_years,
        disclaimer=(
            "This is a deterministic standards-based PQC readiness assessment, not a formal certification "
            "or legal advice. Findings are only as complete as the evidence supplied and the KB review status."
        ),
        kb_versions={kb.kb_id: kb.version for kb in active_kbs},
        unreviewed_kbs=unreviewed,
        total_assets=len(request.assets),
        total_crypto_uses=total_crypto_uses,
        quantum_vulnerable_assets=quantum_vulnerable_assets,
        hndl_exposed_assets=hndl_exposed_assets,
        overall_readiness_score=overall_readiness,
        jurisdiction_gaps=jurisdiction_gaps,
        asset_scores=asset_scores,
        findings=findings,
    )
