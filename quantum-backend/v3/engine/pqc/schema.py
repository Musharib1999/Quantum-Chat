# -*- coding: utf-8 -*-
"""
Canonical Pydantic data models for PQC Readiness Assessment (Fintech-first v1).
"""
from __future__ import annotations

from datetime import date
from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field

Jurisdiction = Literal["US_NSA", "US_NIST", "EU", "INDIA", "SECTOR_FINTECH"]
SectorType = Literal["fintech", "logistics", "manufacturing", "general"]
AssetCategory = Literal[
    "web_server_cloud",
    "payment_api",
    "core_banking",
    "hsm_kms",
    "networking_vpn",
    "software_firmware_signing",
    "archive_database",
    "operating_system",
    "messaging_swift_edi",
]
CryptoPurpose = Literal[
    "key_exchange",
    "digital_signature",
    "symmetric_encryption",
    "hashing",
    "rng",
    "certificate_identity",
]
EvidenceSource = Literal["tls_scan", "cbom", "sbom", "csv_import", "questionnaire"]
EvidenceConfidence = Literal["verified_scan", "declared", "inferred"]
CryptoAgilityLevel = Literal["config_driven", "library_upgrade", "code_refactor", "hardware_replacement", "unknown"]
Severity = Literal["critical", "high", "medium", "low", "info"]
ComplianceStatus = Literal["compliant", "transitional", "deprecated", "non_compliant", "unknown"]
ReviewStatus = Literal["approved", "pending_internal_review"]


# ── Standards Knowledge Base (KB) Models ───────────────────────────────────────

class StandardAlgorithmRule(BaseModel):
    algorithm_family: str = Field(description="Canonical family e.g. RSA, ECDSA, ECDH, EdDSA, ML-KEM, ML-DSA, SLH-DSA, LMS, XMSS, AES, SHA2, SHA3, 3DES, SHA1, MD5")
    min_key_bits_or_param: Optional[str] = Field(default=None, description="Minimum approved parameter set or bit length (e.g. 'ML-KEM-1024', '256', '384')")
    purposes: List[CryptoPurpose] = Field(default_factory=list)
    quantum_vulnerable: bool
    status_now: ComplianceStatus
    support_prefer_date: Optional[date] = None
    deprecated_after: Optional[date] = None
    disallowed_after: Optional[date] = None
    exclusive_use_by_category: Dict[str, date] = Field(default_factory=dict)
    recommended_replacement: Optional[str] = None
    section_ref: str
    rationale: str


class StandardJurisdictionKB(BaseModel):
    kb_id: str
    jurisdiction: Jurisdiction
    name: str
    version: str
    publication_date: date
    primary_source_url: str
    review_status: ReviewStatus = "pending_internal_review"
    reviewer: Optional[str] = None
    reviewed_at: Optional[date] = None
    disclaimer: str = (
        "Standards assessment reference only — not a formal certification or legal advice. "
        "Dates marked pending_internal_review must be verified against primary regulatory documents."
    )
    sector_applicability: List[SectorType] = Field(default_factory=lambda: ["fintech", "logistics", "manufacturing", "general"])
    key_milestones: Dict[str, str] = Field(default_factory=dict)
    algorithm_rules: List[StandardAlgorithmRule] = Field(default_factory=list)


# ── Canonical Asset & Crypto Inventory Models ──────────────────────────────────

class CryptoUse(BaseModel):
    id: str
    purpose: CryptoPurpose
    algorithm: str = Field(description="e.g., RSA-2048, ECDSA-P256, X25519, ML-KEM-768, X25519MLKEM768, AES-256-GCM, SHA-256")
    algorithm_family: Optional[str] = None
    key_size_bits: Optional[int] = Field(default=None, ge=0)
    protocol: Optional[str] = Field(default=None, description="e.g., TLS 1.3, TLS 1.2, SSH-2, JWT, CMS, SWIFT")
    library: Optional[str] = Field(default=None, description="e.g., OpenSSL 3.5.0, OpenSSL 1.1.1, BouncyCastle 1.78")
    is_hybrid: bool = False
    is_pqc: bool = False
    hsm_backed: bool = False
    certificate_expiry: Optional[date] = None
    agility: CryptoAgilityLevel = "unknown"
    evidence_source: EvidenceSource = "questionnaire"
    evidence_confidence: EvidenceConfidence = "declared"


class AssetRecord(BaseModel):
    id: str
    name: str
    owner: str = "Unassigned"
    sector: SectorType = "fintech"
    category: AssetCategory = "payment_api"
    business_criticality: Literal["critical", "high", "medium", "low"] = "high"
    exposure: Literal["internet_facing", "partner_network", "internal", "offline_archive", "field_device"] = "internet_facing"
    data_confidentiality_years: int = Field(
        default=10,
        ge=0,
        le=100,
        description="X in Mosca's inequality: how many years the protected data must remain confidential.",
    )
    estimated_migration_years: float = Field(
        default=2.0,
        ge=0.0,
        le=20.0,
        description="Y in Mosca's inequality: estimated years to migrate this asset to PQC.",
    )
    crypto_uses: List[CryptoUse] = Field(default_factory=list)


# ── Assessment Request & Output Models ─────────────────────────────────────────

class AssessmentConfig(BaseModel):
    assessment_date: date = Field(default_factory=date.today)
    jurisdictions: List[Jurisdiction] = Field(default_factory=lambda: ["US_NSA", "US_NIST", "EU", "INDIA"])
    crqc_horizon_years: float = Field(
        default=10.0,
        gt=0.0,
        le=50.0,
        description="Z in Mosca's inequality: user-editable assumption for years until a Cryptographically Relevant Quantum Computer.",
    )
    sector: SectorType = "fintech"


class PqcAssessmentRequest(BaseModel):
    organization_name: str = "Enterprise Organization"
    assets: List[AssetRecord]
    config: AssessmentConfig = Field(default_factory=AssessmentConfig)


class AssessmentFinding(BaseModel):
    finding_id: str
    asset_id: str
    asset_name: str
    crypto_use_id: str
    jurisdiction: Jurisdiction
    kb_id: str
    kb_review_status: ReviewStatus
    status: ComplianceStatus
    severity: Severity
    algorithm: str
    purpose: CryptoPurpose
    deadline: Optional[date] = None
    evidence_source: EvidenceSource
    evidence_confidence: EvidenceConfidence
    citation: str
    primary_source_url: str
    message: str
    recommended_action: str


class AssetRiskScore(BaseModel):
    asset_id: str
    asset_name: str
    category: AssetCategory
    hndl_exposed: bool
    mosca_margin_years: float = Field(description="Z - (X + Y). Negative means already inside the Harvest-Now-Decrypt-Later risk window.")
    hndl_risk_score: float = Field(ge=0.0, le=100.0)
    crypto_agility_score: float = Field(ge=0.0, le=100.0)
    quantum_vulnerable_uses: int
    total_crypto_uses: int
    earliest_regulatory_deadline: Optional[date] = None
    overall_priority: Literal["P0_IMMEDIATE", "P1_HIGH", "P2_MEDIUM", "P3_LOW"]


class JurisdictionGapSummary(BaseModel):
    jurisdiction: Jurisdiction
    kb_name: str
    kb_version: str
    review_status: ReviewStatus
    compliant_count: int
    transitional_count: int
    deprecated_count: int
    non_compliant_count: int
    unknown_count: int
    earliest_deadline: Optional[date] = None


class PqcAssessmentResult(BaseModel):
    organization_name: str
    sector: SectorType
    assessment_date: date
    crqc_horizon_years: float
    disclaimer: str
    kb_versions: Dict[str, str]
    unreviewed_kbs: List[str]
    total_assets: int
    total_crypto_uses: int
    quantum_vulnerable_assets: int
    hndl_exposed_assets: int
    overall_readiness_score: float = Field(ge=0.0, le=100.0)
    jurisdiction_gaps: List[JurisdictionGapSummary]
    asset_scores: List[AssetRiskScore]
    findings: List[AssessmentFinding]


# ── CP-SAT Migration Roadmap Optimizer Models ──────────────────────────────────

class MigrationProject(BaseModel):
    id: str
    asset_id: str
    title: str
    cost_usd: float = Field(ge=0.0)
    duration_quarters: int = Field(default=1, ge=1, le=20)
    downtime_hours: float = Field(default=0.0, ge=0.0)
    risk_reduction: float = Field(ge=0.0, description="Risk points eliminated upon completion (e.g., from HNDL score).")
    depends_on: List[str] = Field(default_factory=list, description="Project IDs that must complete before this project starts.")
    deadline_quarter: Optional[int] = Field(
        default=None,
        ge=1,
        description="Hard regulatory deadline (1-indexed quarter by which project must finish).",
    )
    team_capacity_units: int = Field(default=1, ge=1, le=20)


class RoadmapOptimizerRequest(BaseModel):
    horizon_quarters: int = Field(default=12, ge=1, le=40)
    budget_per_quarter_usd: List[float] = Field(description="Max budget per quarter (length == horizon_quarters, or single value applied to all).")
    max_downtime_per_quarter_hours: float = Field(default=16.0, ge=0.0)
    max_team_capacity_per_quarter: int = Field(default=4, ge=1)
    projects: List[MigrationProject]
    max_time_seconds: float = Field(default=15.0, gt=0.0, le=120.0)


class ScheduledMigrationProject(BaseModel):
    project_id: str
    asset_id: str
    title: str
    start_quarter: int
    end_quarter: int
    cost_usd: float
    risk_reduction: float
    met_deadline: bool


class RoadmapOptimizerResult(BaseModel):
    status: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN"]
    feasible: bool
    solve_time_ms: float
    total_risk_reduced: float
    total_risk_available: float
    risk_reduction_pct: float
    total_cost_usd: float
    scheduled_projects: List[ScheduledMigrationProject] = Field(default_factory=list)
    deferred_project_ids: List[str] = Field(default_factory=list)
    quarterly_spend_usd: Dict[int, float] = Field(default_factory=dict)
    quarterly_capacity_used: Dict[int, int] = Field(default_factory=dict)
    verifier_violations: List[str] = Field(default_factory=list)
