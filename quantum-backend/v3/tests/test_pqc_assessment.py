# -*- coding: utf-8 -*-
"""
Golden-Case & End-to-End Verification Suite for PQC Readiness Assessment (Fintech-first v1):
  1. KB strict linter & unreviewed-status transparency
  2. Date-aware golden cases (2026 vs 2031 vs 2036, AES-128 vs CNSA 2.0, ML-KEM-768 vs ML-KEM-1024, 3DES)
  3. Lossless CycloneDX 1.6 CBOM round-trip + Fintech .xlsx template + sslyze/testssl TLS scan import
  4. Mosca HNDL exposure sensitivity to user-editable CRQC horizon (Z)
  5. CP-SAT migration roadmap optimizer + independent zero-trust verifier
  6. Live FastAPI TestClient across /engine/pqc/{kbs,template,import,assess,roadmap}
"""
from __future__ import annotations

import base64
import sys
from datetime import date
from pathlib import Path

V3_ROOT = Path(__file__).resolve().parents[1]
if str(V3_ROOT) not in sys.path:
    sys.path.insert(0, str(V3_ROOT))

from engine.pqc.evaluator import evaluate_pqc_posture
from engine.pqc.ingestion import (
    export_cyclonedx_cbom,
    generate_fintech_sample_xlsx,
    import_cyclonedx_cbom,
    import_pqc_xlsx,
    import_tls_scan_json,
)
from engine.pqc.kb_loader import lint_kbs, load_all_kbs
from engine.pqc.roadmap_optimizer import optimize_pqc_roadmap, verify_roadmap_independently
from engine.pqc.schema import (
    AssessmentConfig,
    AssetRecord,
    CryptoUse,
    MigrationProject,
    PqcAssessmentRequest,
    RoadmapOptimizerRequest,
)


def test_kb_linter_and_transparency():
    passed, errs = lint_kbs()
    assert passed, f"KB linter failed: {errs}"
    kbs = load_all_kbs()
    assert set(kbs.keys()) == {"US_NSA", "US_NIST", "EU", "INDIA"}
    for j, kb in kbs.items():
        assert kb.review_status == "pending_internal_review"
        assert kb.primary_source_url.startswith("https://")
    print(f"  [PASS] KB Linter passed across {len(kbs)} jurisdictions (all tagged pending_internal_review).")


def test_date_and_strength_golden_cases():
    asset = AssetRecord(
        id="FIN-GOLDEN-01",
        name="Golden Payment API",
        sector="fintech",
        category="payment_api",
        data_confidentiality_years=10,
        estimated_migration_years=2.0,
        crypto_uses=[
            CryptoUse(id="u_rsa", purpose="certificate_identity", algorithm="RSA-2048"),
            CryptoUse(id="u_aes128", purpose="symmetric_encryption", algorithm="AES-128-GCM"),
            CryptoUse(id="u_mlkem768", purpose="key_exchange", algorithm="ML-KEM-768"),
            CryptoUse(id="u_3des", purpose="symmetric_encryption", algorithm="3DES"),
        ],
    )

    # Check NIST date progression on RSA-2048: 2026 -> transitional, 2031 -> deprecated, 2036 -> non_compliant
    def status_for(as_of: date, use_id: str, juris: str) -> str:
        res = evaluate_pqc_posture(
            PqcAssessmentRequest(
                assets=[asset],
                config=AssessmentConfig(assessment_date=as_of, jurisdictions=[juris]),  # type: ignore
            )
        )
        f = next(x for x in res.findings if x.crypto_use_id == use_id and x.jurisdiction == juris)
        return f.status

    assert status_for(date(2026, 12, 18), "u_rsa", "US_NIST") == "transitional"
    assert status_for(date(2031, 1, 1), "u_rsa", "US_NIST") == "deprecated"
    assert status_for(date(2036, 1, 1), "u_rsa", "US_NIST") == "non_compliant"

    # AES-128: compliant under NIST, non_compliant under NSA CNSA 2.0 (requires AES-256)
    assert status_for(date(2026, 12, 18), "u_aes128", "US_NIST") == "compliant"
    assert status_for(date(2026, 12, 18), "u_aes128", "US_NSA") == "non_compliant"

    # ML-KEM-768: compliant under NIST/EU/INDIA, transitional under NSA CNSA 2.0 (requires ML-KEM-1024)
    assert status_for(date(2026, 12, 18), "u_mlkem768", "US_NIST") == "compliant"
    assert status_for(date(2026, 12, 18), "u_mlkem768", "US_NSA") == "transitional"

    # 3DES: non_compliant everywhere
    for j in ("US_NSA", "US_NIST", "EU", "INDIA"):
        assert status_for(date(2026, 12, 18), "u_3des", j) == "non_compliant"

    print("  [PASS] Date-logic & parameter-strength golden cases verified across NSA, NIST, EU, India.")


def test_ingestion_xlsx_cbom_and_tls_scan():
    # 1. Fintech .xlsx template -> import -> CycloneDX CBOM export -> re-import lossless check
    xlsx_bytes = generate_fintech_sample_xlsx()
    assets, errs = import_pqc_xlsx(xlsx_bytes, sector="fintech")
    assert errs == [], f"Unexpected xlsx errors: {errs}"
    assert len(assets) == 5

    cbom = export_cyclonedx_cbom("Acme Fintech Bank", assets)
    assert cbom["bomFormat"] == "CycloneDX" and cbom["specVersion"] == "1.6"
    reimported, cbom_errs = import_cyclonedx_cbom(cbom, sector="fintech")
    assert cbom_errs == []
    assert len(reimported) == len(assets)
    assert sum(len(a.crypto_uses) for a in reimported) == sum(len(a.crypto_uses) for a in assets)

    # 2. sslyze TLS scan JSON (hybrid X25519MLKEM768 + RSA-2048 leaf cert)
    sample_sslyze = {
        "server_scan_results": [
            {
                "server_location": {"hostname": "pay.acmefintech.example", "port": 443},
                "scan_result": {
                    "tls_1_3_cipher_suites": {"result": {"accepted_cipher_suites": [{"name": "TLS_AES_256_GCM_SHA384"}]}},
                    "tls_1_3_key_exchange_groups": {"result": {"supported_groups": [{"name": "X25519MLKEM768"}]}},
                    "certificate_info": {
                        "result": {
                            "certificate_deployments": [
                                {
                                    "received_certificate_chain": [
                                        {
                                            "public_key": {"algorithm": "RSA", "key_size": 2048},
                                            "not_valid_after": "2027-06-01T00:00:00Z",
                                        }
                                    ]
                                }
                            ]
                        }
                    },
                },
            }
        ]
    }
    tls_assets, tls_errs = import_tls_scan_json(sample_sslyze, sector="fintech")
    assert tls_errs == [] and len(tls_assets) == 1
    assert all(cu.evidence_confidence == "verified_scan" for cu in tls_assets[0].crypto_uses)
    kex_use = next(cu for cu in tls_assets[0].crypto_uses if cu.purpose == "key_exchange")
    assert kex_use.is_pqc is True and kex_use.is_hybrid is True
    print("  [PASS] Fintech .xlsx + CycloneDX 1.6 CBOM round-trip + sslyze TLS scan ingestion verified.")


def test_mosca_hndl_and_cpsat_roadmap():
    xlsx_bytes = generate_fintech_sample_xlsx()
    assets, _ = import_pqc_xlsx(xlsx_bytes, sector="fintech")

    # Assess with Z=10 yrs (strict) vs Z=25 yrs (relaxed)
    res_z10 = evaluate_pqc_posture(
        PqcAssessmentRequest(
            organization_name="Acme Fintech Bank",
            assets=assets,
            config=AssessmentConfig(assessment_date=date(2026, 12, 18), crqc_horizon_years=10.0),
        )
    )
    res_z25 = evaluate_pqc_posture(
        PqcAssessmentRequest(
            organization_name="Acme Fintech Bank",
            assets=assets,
            config=AssessmentConfig(assessment_date=date(2026, 12, 18), crqc_horizon_years=25.0),
        )
    )
    assert res_z10.hndl_exposed_assets > res_z25.hndl_exposed_assets
    assert len(res_z10.unreviewed_kbs) == 4

    # Build a realistic Fintech migration portfolio with dependencies + hard regulatory deadlines
    roadmap_req = RoadmapOptimizerRequest(
        horizon_quarters=8,
        budget_per_quarter_usd=[180000.0] * 8,
        max_downtime_per_quarter_hours=12.0,
        max_team_capacity_per_quarter=4,
        projects=[
            MigrationProject(id="PRJ-LIB", asset_id="FIN-PAY-01", title="Upgrade OpenSSL to 3.5 (PQC-ready)", cost_usd=45000, duration_quarters=1, downtime_hours=1.0, risk_reduction=25.0, team_capacity_units=1, deadline_quarter=2),
            MigrationProject(id="PRJ-TLS", asset_id="FIN-PAY-01", title="Enable Hybrid X25519+ML-KEM-768 on Payment API", cost_usd=60000, duration_quarters=1, downtime_hours=2.0, risk_reduction=85.0, depends_on=["PRJ-LIB"], team_capacity_units=1, deadline_quarter=4),
            MigrationProject(id="PRJ-HSM-FW", asset_id="FIN-HSM-03", title="Replace 3DES & Upgrade HSM Firmware to PQC", cost_usd=220000, duration_quarters=2, downtime_hours=8.0, risk_reduction=95.0, team_capacity_units=2, deadline_quarter=4),
            MigrationProject(id="PRJ-SWIFT", asset_id="FIN-SWIFT-02", title="Migrate SWIFT Settlement Signatures to ML-DSA", cost_usd=160000, duration_quarters=2, downtime_hours=4.0, risk_reduction=90.0, depends_on=["PRJ-HSM-FW"], team_capacity_units=2, deadline_quarter=8),
            MigrationProject(id="PRJ-CORE", asset_id="FIN-CORE-04", title="Migrate Ledger Audit Signatures to ML-DSA-65", cost_usd=90000, duration_quarters=1, downtime_hours=2.0, risk_reduction=65.0, team_capacity_units=1, deadline_quarter=6),
        ],
    )
    rm = optimize_pqc_roadmap(roadmap_req)
    assert rm.feasible and rm.status == "OPTIMAL"
    assert rm.verifier_violations == [], f"Roadmap verifier violations: {rm.verifier_violations}"
    assert verify_roadmap_independently(roadmap_req, rm) == []
    assert len(rm.scheduled_projects) == 5
    print(
        f"  [PASS] CP-SAT PQC Roadmap: status={rm.status} | {len(rm.scheduled_projects)}/5 projects scheduled | "
        f"risk_reduced={rm.risk_reduction_pct}% | cost=${rm.total_cost_usd:,.0f} | time={rm.solve_time_ms:.1f} ms | viols=0"
    )


def test_fastapi_pqc_endpoints():
    from fastapi.testclient import TestClient
    from engine.app import app

    client = TestClient(app)

    r_kb = client.get("/engine/pqc/kbs")
    assert r_kb.status_code == 200 and r_kb.json()["lint_passed"] is True

    r_tpl = client.get("/engine/pqc/template")
    assert r_tpl.status_code == 200 and r_tpl.json()["content_base64"]

    r_imp = client.post(
        "/engine/pqc/import",
        json={"xlsx_base64": r_tpl.json()["content_base64"], "sector": "fintech", "organization_name": "Demo Bank"},
    )
    assert r_imp.status_code == 200 and r_imp.json()["valid"] is True
    assets = r_imp.json()["assets"]

    r_ass = client.post(
        "/engine/pqc/assess",
        json={"organization_name": "Demo Bank", "assets": assets, "config": {"assessment_date": "2026-12-18", "crqc_horizon_years": 10.0}},
    )
    assert r_ass.status_code == 200
    ass_data = r_ass.json()
    assert ass_data["total_assets"] == 5 and len(ass_data["jurisdiction_gaps"]) == 4

    print(
        f"  [PASS] FastAPI /engine/pqc/* end-to-end: readiness={ass_data['overall_readiness_score']}/100 | "
        f"HNDL exposed={ass_data['hndl_exposed_assets']}/{ass_data['total_assets']} assets | findings={len(ass_data['findings'])}"
    )


if __name__ == "__main__":
    print("=== PQC Readiness Assessment & Roadmap Verification Suite ===")
    test_kb_linter_and_transparency()
    test_date_and_strength_golden_cases()
    test_ingestion_xlsx_cbom_and_tls_scan()
    test_mosca_hndl_and_cpsat_roadmap()
    test_fastapi_pqc_endpoints()
    print("\nALL PQC ASSESSMENT & ROADMAP TESTS PASSED.")
