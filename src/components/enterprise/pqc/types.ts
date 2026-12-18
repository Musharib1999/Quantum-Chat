export type Jurisdiction = "US_NSA" | "US_NIST" | "EU" | "INDIA";
export type SectorType = "fintech" | "logistics" | "manufacturing" | "general";
export type ComplianceStatus = "compliant" | "transitional" | "deprecated" | "non_compliant" | "unknown";
export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type ReviewStatus = "approved" | "pending_internal_review";

export interface CryptoUse {
  id: string;
  purpose: string;
  algorithm: string;
  algorithm_family?: string | null;
  key_size_bits?: number | null;
  protocol?: string | null;
  library?: string | null;
  is_hybrid: boolean;
  is_pqc: boolean;
  hsm_backed: boolean;
  certificate_expiry?: string | null;
  agility: string;
  evidence_source: string;
  evidence_confidence: "verified_scan" | "declared" | "inferred";
}

export interface AssetRecord {
  id: string;
  name: string;
  owner: string;
  sector: SectorType;
  category: string;
  business_criticality: "critical" | "high" | "medium" | "low";
  exposure: string;
  data_confidentiality_years: number;
  estimated_migration_years: number;
  crypto_uses: CryptoUse[];
}

export interface KbSummary {
  kb_id: string;
  jurisdiction: Jurisdiction;
  name: string;
  version: string;
  publication_date: string;
  primary_source_url: string;
  review_status: ReviewStatus;
  reviewer?: string | null;
  reviewed_at?: string | null;
  rule_count: number;
  key_milestones: Record<string, string>;
  disclaimer: string;
}

export interface AssessmentFinding {
  finding_id: string;
  asset_id: string;
  asset_name: string;
  crypto_use_id: string;
  jurisdiction: Jurisdiction;
  kb_id: string;
  kb_review_status: ReviewStatus;
  status: ComplianceStatus;
  severity: Severity;
  algorithm: string;
  purpose: string;
  deadline?: string | null;
  evidence_source: string;
  evidence_confidence: "verified_scan" | "declared" | "inferred";
  citation: string;
  primary_source_url: string;
  message: string;
  recommended_action: string;
}

export interface AssetRiskScore {
  asset_id: string;
  asset_name: string;
  category: string;
  hndl_exposed: boolean;
  mosca_margin_years: number;
  hndl_risk_score: number;
  crypto_agility_score: number;
  quantum_vulnerable_uses: number;
  total_crypto_uses: number;
  earliest_regulatory_deadline?: string | null;
  overall_priority: "P0_IMMEDIATE" | "P1_HIGH" | "P2_MEDIUM" | "P3_LOW";
}

export interface JurisdictionGapSummary {
  jurisdiction: Jurisdiction;
  kb_name: string;
  kb_version: string;
  review_status: ReviewStatus;
  compliant_count: number;
  transitional_count: number;
  deprecated_count: number;
  non_compliant_count: number;
  unknown_count: number;
  earliest_deadline?: string | null;
}

export interface PqcAssessmentResult {
  organization_name: string;
  sector: SectorType;
  assessment_date: string;
  crqc_horizon_years: number;
  disclaimer: string;
  kb_versions: Record<string, string>;
  unreviewed_kbs: string[];
  total_assets: number;
  total_crypto_uses: number;
  quantum_vulnerable_assets: number;
  hndl_exposed_assets: number;
  overall_readiness_score: number;
  jurisdiction_gaps: JurisdictionGapSummary[];
  asset_scores: AssetRiskScore[];
  findings: AssessmentFinding[];
}

export interface MigrationProject {
  id: string;
  asset_id: string;
  title: string;
  cost_usd: number;
  duration_quarters: number;
  downtime_hours: number;
  risk_reduction: number;
  depends_on: string[];
  deadline_quarter?: number | null;
  team_capacity_units: number;
}

export interface ScheduledMigrationProject {
  project_id: string;
  asset_id: string;
  title: string;
  start_quarter: number;
  end_quarter: number;
  cost_usd: number;
  risk_reduction: number;
  met_deadline: boolean;
}

export interface RoadmapOptimizerResult {
  status: "OPTIMAL" | "FEASIBLE" | "INFEASIBLE" | "UNKNOWN";
  feasible: boolean;
  solve_time_ms: number;
  total_risk_reduced: number;
  total_risk_available: number;
  risk_reduction_pct: number;
  total_cost_usd: number;
  scheduled_projects: ScheduledMigrationProject[];
  deferred_project_ids: string[];
  quarterly_spend_usd: Record<string, number>;
  quarterly_capacity_used: Record<string, number>;
  verifier_violations: string[];
}
