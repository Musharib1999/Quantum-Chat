"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileDown,
  FileJson,
  FileSpreadsheet,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from "lucide-react";
import type {
  AssetRecord,
  ComplianceStatus,
  Jurisdiction,
  KbSummary,
  MigrationProject,
  PqcAssessmentResult,
  RoadmapOptimizerResult,
} from "./types";
import { openPqcExecutivePdf } from "./exportPqcReportPdf";

interface PqcAssessmentStudioProps {
  isDark: boolean;
  isDemo?: boolean;
}

type PqcTab = "intake" | "findings" | "roadmap" | "kbs";

const ALL_JURISDICTIONS: Array<{ id: Jurisdiction; label: string; sub: string }> = [
  { id: "US_NSA", label: "USA · NSA CNSA 2.0", sub: "ML-KEM-1024 / ML-DSA-87 / LMS" },
  { id: "US_NIST", label: "USA · NIST PQC", sub: "FIPS 203/204/205 & IR 8547" },
  { id: "EU", label: "EU · NIS Roadmap & DORA", sub: "Rec. 2024/1101 · 2026/2030/2035" },
  { id: "INDIA", label: "India · CERT-In / RBI", sub: "CBOM/QBOM · Q-SAFE/SETU" },
];

function buildDefaultProjectsFromAssessment(res: PqcAssessmentResult): MigrationProject[] {
  const vulnerable = res.asset_scores.filter((a) => a.quantum_vulnerable_uses > 0);
  if (vulnerable.length === 0) return [];
  return vulnerable.map((a, idx) => {
    const isHsm = a.category === "hsm_kms" || a.category === "messaging_swift_edi";
    const cost = isHsm ? 180000 : a.category === "core_banking" ? 120000 : 65000;
    const dur = isHsm ? 2 : 1;
    const downtime = isHsm ? 6.0 : 2.0;
    const cap = isHsm ? 2 : 1;
    // Derive deadline quarter relative to assessment year if available
    let dlQ: number | null = 8;
    if (a.earliest_regulatory_deadline) {
      const yr = parseInt(a.earliest_regulatory_deadline.slice(0, 4), 10);
      const baseYr = parseInt(res.assessment_date.slice(0, 4), 10);
      if (!Number.isNaN(yr) && !Number.isNaN(baseYr)) {
        dlQ = Math.max(dur, Math.min(12, (yr - baseYr) * 4));
      }
    }
    return {
      id: `PRJ-${String(idx + 1).padStart(2, "0")}`,
      asset_id: a.asset_id,
      title: `Migrate ${a.asset_name} to PQC`,
      cost_usd: cost,
      duration_quarters: dur,
      downtime_hours: downtime,
      risk_reduction: Math.max(10, Math.round(a.hndl_risk_score)),
      depends_on: [],
      deadline_quarter: dlQ,
      team_capacity_units: cap,
    };
  });
}

export function PqcAssessmentStudio({ isDark, isDemo = false }: PqcAssessmentStudioProps) {
  const [activeTab, setActiveTab] = useState<PqcTab>("intake");
  const [orgName, setOrgName] = useState("Acme Fintech Bank");
  const [assessmentDate, setAssessmentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [crqcHorizon, setCrqcHorizon] = useState<number>(10);
  const [selectedJurisdictions, setSelectedJurisdictions] = useState<Jurisdiction[]>([
    "US_NSA",
    "US_NIST",
    "EU",
    "INDIA",
  ]);

  const [kbs, setKbs] = useState<KbSummary[]>([]);
  const [kbLintPassed, setKbLintPassed] = useState<boolean | null>(null);
  const [assets, setAssets] = useState<AssetRecord[]>([]);
  const [cbomExport, setCbomExport] = useState<Record<string, any> | null>(null);
  const [importErrors, setImportErrors] = useState<Array<{ source: string; row: number; field: string; message: string }>>([]);

  const [assessment, setAssessment] = useState<PqcAssessmentResult | null>(null);
  const [projects, setProjects] = useState<MigrationProject[]>([]);
  const [horizonQuarters, setHorizonQuarters] = useState<number>(8);
  const [budgetPerQuarter, setBudgetPerQuarter] = useState<number>(200000);
  const [maxDowntime, setMaxDowntime] = useState<number>(12);
  const [maxTeamCap, setMaxTeamCap] = useState<number>(4);
  const [roadmap, setRoadmap] = useState<RoadmapOptimizerResult | null>(null);

  const [jurisdictionFilter, setJurisdictionFilter] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ACTIONABLE");

  const [isLoadingSample, setIsLoadingSample] = useState(false);
  const [isAssessing, setIsAssessing] = useState(false);
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadKind, setUploadKind] = useState<"xlsx_csv" | "cbom" | "tls">("xlsx_csv");

  // Load KB metadata on mount
  useEffect(() => {
    let active = true;
    fetch("/api/enterprise/pqc/kbs")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setKbs(data.knowledge_bases || []);
        setKbLintPassed(Boolean(data.lint_passed));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const toggleJurisdiction = (j: Jurisdiction) => {
    setSelectedJurisdictions((prev) =>
      prev.includes(j) ? (prev.length > 1 ? prev.filter((x) => x !== j) : prev) : [...prev, j]
    );
  };

  const handleDownloadTemplate = async () => {
    setErrorBanner(null);
    try {
      const resp = await fetch("/api/enterprise/pqc/template");
      const data = await resp.json();
      if (!resp.ok || !data.content_base64) throw new Error(data.detail || data.error || `Template download failed (HTTP ${resp.status})`);
      const bin = atob(data.content_base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = data.filename || "fintech_pqc_inventory_template.xlsx";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setErrorBanner(e?.message || "Failed to download template");
    }
  };

  const handleLoadSampleFintech = async () => {
    if (isDemo) {
      setErrorBanner("Demo accounts are view-only. Running PQC imports and assessments is disabled.");
      return;
    }
    setIsLoadingSample(true);
    setErrorBanner(null);
    setImportErrors([]);
    try {
      const tplResp = await fetch("/api/enterprise/pqc/template");
      const tpl = await tplResp.json();
      if (!tplResp.ok || !tpl.content_base64) throw new Error(tpl.detail || tpl.error || `Could not load sample template (HTTP ${tplResp.status})`);

      const impResp = await fetch("/api/enterprise/pqc/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          xlsx_base64: tpl.content_base64,
          sector: "fintech",
          organization_name: orgName,
        }),
      });
      const imp = await impResp.json();
      if (!impResp.ok || !imp.valid) {
        setImportErrors(imp.errors || []);
        throw new Error(imp.error || "Sample import returned validation errors");
      }
      setAssets(imp.assets || []);
      setCbomExport(imp.cbom || null);
      setAssessment(null);
      setRoadmap(null);
    } catch (e: any) {
      setErrorBanner(e?.message || "Failed to load Fintech sample");
    } finally {
      setIsLoadingSample(false);
    }
  };

  const triggerUpload = (kind: "xlsx_csv" | "cbom" | "tls") => {
    if (isDemo) {
      setErrorBanner("Demo accounts are view-only. Uploading evidence is disabled.");
      return;
    }
    setUploadKind(kind);
    setTimeout(() => fileInputRef.current?.click(), 0);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErrorBanner(null);
    setImportErrors([]);

    try {
      let body: Record<string, any> = { sector: "fintech", organization_name: orgName };
      const lower = file.name.toLowerCase();

      if (uploadKind === "xlsx_csv" && lower.endsWith(".xlsx")) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        body.xlsx_base64 = btoa(bin);
      } else if (uploadKind === "xlsx_csv") {
        body.csv_text = await file.text();
      } else if (uploadKind === "cbom") {
        body.cbom_json = JSON.parse(await file.text());
      } else {
        body.tls_scan_json = JSON.parse(await file.text());
      }

      const resp = await fetch("/api/enterprise/pqc/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || data.error || "Evidence import failed");
      if (!data.valid) {
        setImportErrors(data.errors || []);
        return;
      }
      // Merge TLS scan assets with existing assets; replace on full inventory upload
      if (uploadKind === "tls" && assets.length > 0) {
        setAssets((prev) => [...prev, ...(data.assets || [])]);
      } else {
        setAssets(data.assets || []);
      }
      if (data.cbom) setCbomExport(data.cbom);
      setAssessment(null);
      setRoadmap(null);
    } catch (err: any) {
      setErrorBanner(err?.message || "Failed to parse uploaded file");
    }
  };

  const handleRunAssessment = async () => {
    if (isDemo) {
      setErrorBanner("Demo accounts are view-only. Running assessments is disabled.");
      return;
    }
    if (assets.length === 0) {
      setErrorBanner("Import an inventory (or click 'Load Fintech Sample') before running an assessment.");
      return;
    }
    setIsAssessing(true);
    setErrorBanner(null);
    try {
      const resp = await fetch("/api/enterprise/pqc/assess", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organization_name: orgName,
          assets,
          config: {
            assessment_date: assessmentDate,
            jurisdictions: selectedJurisdictions,
            crqc_horizon_years: crqcHorizon,
            sector: "fintech",
          },
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || data.error || "Assessment failed");
      setAssessment(data);
      setProjects(buildDefaultProjectsFromAssessment(data));
      setRoadmap(null);
      setActiveTab("findings");
    } catch (e: any) {
      setErrorBanner(e?.message || "Failed to run PQC assessment");
    } finally {
      setIsAssessing(false);
    }
  };

  const handleOptimizeRoadmap = async () => {
    if (isDemo) {
      setErrorBanner("Demo accounts are view-only. Running the CP-SAT optimizer is disabled.");
      return;
    }
    if (projects.length === 0) return;
    setIsOptimizing(true);
    setErrorBanner(null);
    try {
      const resp = await fetch("/api/enterprise/pqc/roadmap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          horizon_quarters: horizonQuarters,
          budget_per_quarter_usd: Array.from({ length: horizonQuarters }, () => budgetPerQuarter),
          max_downtime_per_quarter_hours: maxDowntime,
          max_team_capacity_per_quarter: maxTeamCap,
          projects,
          max_time_seconds: 15.0,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || data.error || "Roadmap optimization failed");
      setRoadmap(data);
    } catch (e: any) {
      setErrorBanner(e?.message || "Roadmap optimization failed");
    } finally {
      setIsOptimizing(false);
    }
  };

  const handleDownloadCbom = () => {
    if (!cbomExport) return;
    const blob = new Blob([JSON.stringify(cbomExport, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${orgName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_cbom.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredFindings = useMemo(() => {
    if (!assessment) return [];
    return assessment.findings.filter((f) => {
      if (jurisdictionFilter !== "ALL" && f.jurisdiction !== jurisdictionFilter) return false;
      if (statusFilter === "ACTIONABLE") return f.status !== "compliant";
      if (statusFilter !== "ALL") return f.status === statusFilter;
      return true;
    });
  }, [assessment, jurisdictionFilter, statusFilter]);

  const border = isDark ? "border-white/[0.08]" : "border-slate-200";
  const textMain = isDark ? "text-zinc-100" : "text-slate-900";
  const textMuted = isDark ? "text-zinc-400" : "text-slate-500";
  const textFaint = isDark ? "text-zinc-500" : "text-slate-400";
  const cardBg = isDark ? "bg-[#111217]" : "bg-white";
  const subtleBg = isDark ? "bg-white/[0.03]" : "bg-slate-50";

  const statusPill = (status: ComplianceStatus) => {
    if (status === "compliant")
      return isDark
        ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/25"
        : "bg-emerald-50 text-emerald-700 border-emerald-200";
    if (status === "non_compliant")
      return isDark
        ? "bg-rose-500/10 text-rose-300 border-rose-500/25"
        : "bg-rose-50 text-rose-700 border-rose-200";
    if (status === "deprecated")
      return isDark
        ? "bg-amber-500/10 text-amber-300 border-amber-500/25"
        : "bg-amber-50 text-amber-800 border-amber-200";
    return isDark
      ? "bg-white/[0.05] text-zinc-300 border-white/[0.12]"
      : "bg-slate-100 text-slate-700 border-slate-200";
  };

  return (
    <div
      style={{ backgroundColor: isDark ? "#0E0F13" : "#FFFFFF" }}
      className="h-full w-full flex flex-col min-h-0 overflow-hidden"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={uploadKind === "xlsx_csv" ? ".xlsx,.csv" : ".json"}
        onChange={handleFileChange}
        className="hidden"
      />

      {/* ── TOP SUB-TAB NAVIGATION STRIP (matches EnterpriseWorkbench) ── */}
      <div
        style={{ backgroundColor: isDark ? "#090A0D" : "#F8FAFC" }}
        className={`w-full h-11 px-5 border-b flex items-center justify-between gap-4 shrink-0 ${border}`}
      >
        <div className="flex items-center gap-5 h-full overflow-x-auto no-scrollbar">
          {(
            [
              { id: "intake", label: "Intake & Scope", badge: assets.length > 0 ? String(assets.length) : undefined },
              {
                id: "findings",
                label: "Gap Matrix & Findings",
                badge: assessment ? String(assessment.findings.filter((f) => f.status !== "compliant").length) : undefined,
              },
              {
                id: "roadmap",
                label: "Migration Roadmap",
                badge: roadmap ? `${roadmap.scheduled_projects.length}/${projects.length}` : undefined,
              },
              { id: "kbs", label: "Standards KB", badge: kbs.length > 0 ? String(kbs.length) : undefined },
            ] as Array<{ id: PqcTab; label: string; badge?: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`h-full px-0.5 flex items-center gap-1.5 text-xs font-sans border-b-2 -mb-px transition-colors cursor-pointer shrink-0 ${
                activeTab === tab.id
                  ? isDark
                    ? "border-white text-white font-medium"
                    : "border-slate-900 text-slate-950 font-medium"
                  : isDark
                  ? "border-transparent text-zinc-500 hover:text-zinc-200"
                  : "border-transparent text-slate-500 hover:text-slate-900"
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge && (
                <span
                  className={`text-[10px] font-mono tabular-nums px-1.5 py-0.2 rounded-full ${
                    isDark ? "bg-white/[0.06] text-zinc-400" : "bg-slate-200/70 text-slate-600"
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Right Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className={`px-2.5 py-1 rounded-md text-[11px] font-mono border flex items-center gap-1.5 transition-colors cursor-pointer ${
              isDark
                ? "border-white/[0.10] text-zinc-300 hover:bg-white/[0.05]"
                : "border-slate-200 text-slate-700 hover:bg-slate-100"
            }`}
            title="Download sample Fintech cryptographic inventory Excel template"
          >
            <Download className="w-3 h-3" />
            <span className="hidden md:inline">Template (.xlsx)</span>
          </button>

          {cbomExport && (
            <button
              type="button"
              onClick={handleDownloadCbom}
              className={`px-2.5 py-1 rounded-md text-[11px] font-mono border flex items-center gap-1.5 transition-colors cursor-pointer ${
                isDark
                  ? "border-white/[0.10] text-zinc-300 hover:bg-white/[0.05]"
                  : "border-slate-200 text-slate-700 hover:bg-slate-100"
              }`}
            >
              <FileJson className="w-3 h-3" />
              <span className="hidden md:inline">CBOM</span>
            </button>
          )}

          {assessment && (
            <button
              type="button"
              onClick={() => openPqcExecutivePdf(assessment, roadmap)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                isDark
                  ? "bg-white/[0.10] hover:bg-white/[0.16] border-white/[0.18] text-zinc-100"
                  : "bg-slate-900 hover:bg-slate-800 border-slate-900 text-white"
              }`}
            >
              <FileDown className="w-3 h-3" />
              <span>Export PDF</span>
            </button>
          )}
        </div>
      </div>

      {/* ── MAIN SCROLLABLE CONTENT BODY (Uniform px-5 pt-5 rhythm) ── */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 pt-5 pb-10 custom-scrollbar">
        <div className="max-w-5xl mx-auto space-y-6">
          {/* Top Hairline Header */}
          <div className={`flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b ${border}`}>
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
              <h2 className={`text-xs font-sans font-medium ${textMain}`}>
                PQC Readiness Assessment · Fintech Profile
              </h2>
              <span
                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                  isDark ? "border-amber-500/30 bg-amber-500/10 text-amber-300" : "border-amber-200 bg-amber-50 text-amber-800"
                }`}
                title="Standards dates are pending sign-off by your internal cryptography reviewer"
              >
                Assessment only · KB pending internal review
              </span>
            </div>
            <span className={`text-[11px] font-mono ${textFaint}`}>
              Deterministic rules · Zero LLM compliance guesses
            </span>
          </div>

          {errorBanner && (
            <div
              className={`px-3.5 py-2.5 rounded-lg border text-xs font-sans flex items-center justify-between gap-2 ${
                isDark
                  ? "bg-rose-500/10 border-rose-500/25 text-rose-200"
                  : "bg-rose-50 border-rose-200 text-rose-800"
              }`}
            >
              <span>{errorBanner}</span>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="text-[11px] font-mono opacity-75 hover:opacity-100 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* ════════════════════════════════════════════════════════════════ */}
          {/* TAB 1: INTAKE & SCOPE                                           */}
          {/* ════════════════════════════════════════════════════════════════ */}
          {activeTab === "intake" && (
            <div className="space-y-6">
              {/* Evidence Upload Strip */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <button
                  type="button"
                  disabled={isDemo}
                  onClick={() => triggerUpload("xlsx_csv")}
                  className={`text-left p-4 rounded-xl border transition-colors ${border} ${cardBg} ${
                    isDemo ? "opacity-50 cursor-not-allowed" : "hover:border-white/25 cursor-pointer"
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <FileSpreadsheet className={`w-4 h-4 ${textMuted}`} />
                    <Upload className={`w-3.5 h-3.5 ${textFaint}`} />
                  </div>
                  <div className={`text-xs font-medium ${textMain}`}>Excel / CSV Inventory</div>
                  <div className={`text-[11px] mt-1 ${textMuted}`}>
                    Upload `.xlsx` or `.csv` with assets, algorithms, key sizes, and retention years.
                  </div>
                </button>

                <button
                  type="button"
                  disabled={isDemo}
                  onClick={() => triggerUpload("cbom")}
                  className={`text-left p-4 rounded-xl border transition-colors ${border} ${cardBg} ${
                    isDemo ? "opacity-50 cursor-not-allowed" : "hover:border-white/25 cursor-pointer"
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <FileJson className={`w-4 h-4 ${textMuted}`} />
                    <Upload className={`w-3.5 h-3.5 ${textFaint}`} />
                  </div>
                  <div className={`text-xs font-medium ${textMain}`}>CycloneDX 1.6 CBOM</div>
                  <div className={`text-[11px] mt-1 ${textMuted}`}>
                    Import standard `cryptographic-asset` JSON from CBOMkit or internal scanners.
                  </div>
                </button>

                <button
                  type="button"
                  disabled={isDemo}
                  onClick={() => triggerUpload("tls")}
                  className={`text-left p-4 rounded-xl border transition-colors ${border} ${cardBg} ${
                    isDemo ? "opacity-50 cursor-not-allowed" : "hover:border-white/25 cursor-pointer"
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <ShieldCheck className={`w-4 h-4 ${textMuted}`} />
                    <Upload className={`w-3.5 h-3.5 ${textFaint}`} />
                  </div>
                  <div className={`text-xs font-medium ${textMain}`}>TLS Scan (sslyze / testssl)</div>
                  <div className={`text-[11px] mt-1 ${textMuted}`}>
                    Import verified scan JSON; findings are tagged `verified_scan`.
                  </div>
                </button>
              </div>

              {importErrors.length > 0 && (
                <div className={`p-4 rounded-xl border space-y-1.5 ${isDark ? "border-rose-500/30 bg-rose-500/5" : "border-rose-200 bg-rose-50"}`}>
                  <div className={`text-xs font-medium ${isDark ? "text-rose-300" : "text-rose-800"}`}>
                    Import Validation Errors ({importErrors.length})
                  </div>
                  {importErrors.map((err, i) => (
                    <div key={i} className={`text-[11px] font-mono ${isDark ? "text-rose-200/80" : "text-rose-700"}`}>
                      [{err.source} row {err.row} · {err.field}] {err.message}
                    </div>
                  ))}
                </div>
              )}

              {/* Scope & Parameters Card */}
              <div className={`rounded-xl border p-5 space-y-5 ${border} ${cardBg}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className={`text-xs font-sans font-medium ${textMain}`}>Assessment Parameters</h3>
                  <button
                    type="button"
                    disabled={isDemo || isLoadingSample}
                    onClick={handleLoadSampleFintech}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-mono border transition-colors ${
                      isDemo
                        ? "opacity-50 cursor-not-allowed border-white/[0.06] text-zinc-500"
                        : isDark
                        ? "border-white/[0.14] text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
                        : "border-slate-300 text-slate-800 hover:bg-slate-100 cursor-pointer"
                    }`}
                  >
                    {isLoadingSample ? "Loading sample..." : "Load Sample Fintech Bank (5 Assets)"}
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className={`block text-[11px] font-mono mb-1.5 ${textMuted}`}>Organization</label>
                    <input
                      type="text"
                      value={orgName}
                      onChange={(e) => setOrgName(e.target.value)}
                      className={`w-full px-3 py-1.5 rounded-lg border text-xs font-sans outline-none ${border} ${subtleBg} ${textMain}`}
                    />
                  </div>
                  <div>
                    <label className={`block text-[11px] font-mono mb-1.5 ${textMuted}`}>Assessment Date</label>
                    <input
                      type="date"
                      value={assessmentDate}
                      onChange={(e) => setAssessmentDate(e.target.value)}
                      className={`w-full px-3 py-1.5 rounded-lg border text-xs font-mono outline-none ${border} ${subtleBg} ${textMain}`}
                    />
                  </div>
                  <div>
                    <label className={`block text-[11px] font-mono mb-1.5 ${textMuted}`}>
                      CRQC Horizon Assumption (Z): <strong className={textMain}>{crqcHorizon} yrs</strong>
                    </label>
                    <input
                      type="range"
                      min={5}
                      max={20}
                      step={1}
                      value={crqcHorizon}
                      onChange={(e) => setCrqcHorizon(Number(e.target.value))}
                      className="w-full accent-emerald-400 cursor-pointer mt-1"
                    />
                    <div className={`text-[10px] font-mono ${textFaint}`}>
                      Mosca HNDL exposed when Confidentiality (X) + Migration (Y) &gt; Z
                    </div>
                  </div>
                </div>

                {/* Jurisdictions */}
                <div>
                  <div className={`text-[11px] font-mono mb-2 ${textMuted}`}>Target Global Standards</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                    {ALL_JURISDICTIONS.map((j) => {
                      const active = selectedJurisdictions.includes(j.id);
                      return (
                        <button
                          key={j.id}
                          type="button"
                          onClick={() => toggleJurisdiction(j.id)}
                          className={`text-left px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                            active
                              ? isDark
                                ? "border-white/25 bg-white/[0.06] text-zinc-100"
                                : "border-slate-900 bg-slate-900/5 text-slate-900"
                              : `${border} ${textMuted} opacity-60 hover:opacity-100`
                          }`}
                        >
                          <div className="text-[11px] font-medium">{j.label}</div>
                          <div className={`text-[10px] font-mono mt-0.5 ${textFaint}`}>{j.sub}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Loaded Assets Preview + Run CTA */}
              <div className={`rounded-xl border overflow-hidden ${border} ${cardBg}`}>
                <div className={`px-4 py-3 border-b flex items-center justify-between ${border}`}>
                  <div className={`text-xs font-medium ${textMain}`}>
                    Loaded Cryptographic Inventory ({assets.length} assets ·{" "}
                    {assets.reduce((acc, a) => acc + a.crypto_uses.length, 0)} crypto uses)
                  </div>
                  <button
                    type="button"
                    disabled={isDemo || isAssessing || assets.length === 0}
                    onClick={handleRunAssessment}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium flex items-center gap-1.5 transition-colors ${
                      isDemo || assets.length === 0
                        ? "opacity-40 cursor-not-allowed bg-white/[0.06] text-zinc-500"
                        : isDark
                        ? "bg-white text-zinc-950 hover:bg-zinc-200 cursor-pointer"
                        : "bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
                    }`}
                  >
                    {isAssessing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{isAssessing ? "Evaluating..." : "Run PQC Assessment"}</span>
                  </button>
                </div>

                {assets.length === 0 ? (
                  <div className={`p-8 text-center text-xs font-sans ${textMuted}`}>
                    No assets loaded yet. Upload a CSV/Excel inventory, CycloneDX CBOM, or TLS scan — or click{" "}
                    <strong className={textMain}>Load Sample Fintech Bank</strong> above.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className={`border-b text-[10px] font-mono uppercase ${border} ${textFaint}`}>
                          <th className="py-2.5 px-4 text-left">Asset</th>
                          <th className="py-2.5 px-3 text-left">Category</th>
                          <th className="py-2.5 px-3 text-left">Algorithms</th>
                          <th className="py-2.5 px-3 text-right">Retention (X)</th>
                          <th className="py-2.5 px-4 text-right">Migration (Y)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {assets.map((a) => (
                          <tr key={a.id} className={`border-b last:border-b-0 ${border}`}>
                            <td className="py-2.5 px-4">
                              <div className={`font-medium ${textMain}`}>{a.name}</div>
                              <div className={`text-[10px] font-mono ${textFaint}`}>{a.id} · {a.owner}</div>
                            </td>
                            <td className={`py-2.5 px-3 font-mono text-[11px] ${textMuted}`}>{a.category}</td>
                            <td className="py-2.5 px-3">
                              <div className="flex flex-wrap gap-1">
                                {a.crypto_uses.map((cu) => (
                                  <span
                                    key={cu.id}
                                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${border} ${subtleBg} ${textMain}`}
                                  >
                                    {cu.algorithm}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className={`py-2.5 px-3 text-right font-mono tabular-nums ${textMuted}`}>
                              {a.data_confidentiality_years} yrs
                            </td>
                            <td className={`py-2.5 px-4 text-right font-mono tabular-nums ${textMuted}`}>
                              {a.estimated_migration_years} yrs
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ════════════════════════════════════════════════════════════════ */}
          {/* TAB 2: GAP MATRIX & FINDINGS                                    */}
          {/* ════════════════════════════════════════════════════════════════ */}
          {activeTab === "findings" && (
            !assessment ? (
              <div className={`py-12 rounded-xl border border-dashed text-center text-xs ${border} ${textMuted}`}>
                Run a PQC assessment from the <strong className={textMain}>Intake &amp; Scope</strong> tab to view the jurisdiction gap matrix, HNDL risk scores, and citation-backed findings.
              </div>
            ) : (
              <div className="space-y-6">
                {/* 4-KPI Strip */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className={`p-4 rounded-xl border ${border} ${cardBg}`}>
                    <div className={`text-[10px] font-mono uppercase ${textFaint}`}>Readiness Score</div>
                    <div className={`text-2xl font-mono font-semibold tabular-nums mt-1 ${textMain}`}>
                      {assessment.overall_readiness_score.toFixed(1)}
                      <span className={`text-xs font-normal ${textFaint}`}> / 100</span>
                    </div>
                  </div>
                  <div className={`p-4 rounded-xl border ${border} ${cardBg}`}>
                    <div className={`text-[10px] font-mono uppercase ${textFaint}`}>HNDL Exposed (Mosca)</div>
                    <div className="text-2xl font-mono font-semibold tabular-nums mt-1 text-rose-400">
                      {assessment.hndl_exposed_assets}
                      <span className={`text-xs font-normal ${textFaint}`}> / {assessment.total_assets}</span>
                    </div>
                  </div>
                  <div className={`p-4 rounded-xl border ${border} ${cardBg}`}>
                    <div className={`text-[10px] font-mono uppercase ${textFaint}`}>Quantum-Vulnerable Assets</div>
                    <div className="text-2xl font-mono font-semibold tabular-nums mt-1 text-amber-400">
                      {assessment.quantum_vulnerable_assets}
                      <span className={`text-xs font-normal ${textFaint}`}> / {assessment.total_assets}</span>
                    </div>
                  </div>
                  <div className={`p-4 rounded-xl border ${border} ${cardBg}`}>
                    <div className={`text-[10px] font-mono uppercase ${textFaint}`}>Crypto Uses Audited</div>
                    <div className={`text-2xl font-mono font-semibold tabular-nums mt-1 ${textMain}`}>
                      {assessment.total_crypto_uses}
                    </div>
                  </div>
                </div>

                {/* Per-Jurisdiction Gap Matrix */}
                <div className={`rounded-xl border overflow-hidden ${border} ${cardBg}`}>
                  <div className={`px-4 py-3 border-b flex items-center justify-between ${border}`}>
                    <h3 className={`text-xs font-medium ${textMain}`}>Per-Jurisdiction Compliance Gap Matrix</h3>
                    <span className={`text-[10px] font-mono ${textFaint}`}>
                      Evaluated as of {assessment.assessment_date}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className={`border-b text-[10px] font-mono uppercase ${border} ${textFaint}`}>
                          <th className="py-2.5 px-4 text-left">Jurisdiction</th>
                          <th className="py-2.5 px-3 text-left">KB Review</th>
                          <th className="py-2.5 px-3 text-right">Compliant</th>
                          <th className="py-2.5 px-3 text-right">Transitional</th>
                          <th className="py-2.5 px-3 text-right">Deprecated</th>
                          <th className="py-2.5 px-3 text-right">Non-Compliant</th>
                          <th className="py-2.5 px-4 text-right">Earliest Deadline</th>
                        </tr>
                      </thead>
                      <tbody>
                        {assessment.jurisdiction_gaps.map((g) => (
                          <tr key={g.jurisdiction} className={`border-b last:border-b-0 ${border}`}>
                            <td className="py-2.5 px-4">
                              <div className={`font-medium ${textMain}`}>{g.jurisdiction}</div>
                              <div className={`text-[10px] ${textFaint}`}>{g.kb_name}</div>
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                                  g.review_status === "approved"
                                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                                    : isDark
                                    ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                                    : "border-amber-200 bg-amber-50 text-amber-800"
                                }`}
                              >
                                {g.review_status === "approved" ? "Approved" : "Pending Review"}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-400">{g.compliant_count}</td>
                            <td className={`py-2.5 px-3 text-right font-mono tabular-nums ${textMuted}`}>{g.transitional_count}</td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-400">{g.deprecated_count}</td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-rose-400">{g.non_compliant_count}</td>
                            <td className={`py-2.5 px-4 text-right font-mono tabular-nums ${textMain}`}>{g.earliest_deadline || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Asset HNDL & Crypto-Agility Table */}
                <div className={`rounded-xl border overflow-hidden ${border} ${cardBg}`}>
                  <div className={`px-4 py-3 border-b flex items-center justify-between ${border}`}>
                    <h3 className={`text-xs font-medium ${textMain}`}>Asset HNDL Risk (Mosca) &amp; Crypto-Agility</h3>
                    <span className={`text-[10px] font-mono ${textFaint}`}>CRQC assumption Z = {assessment.crqc_horizon_years} yrs</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className={`border-b text-[10px] font-mono uppercase ${border} ${textFaint}`}>
                          <th className="py-2.5 px-4 text-left">Asset</th>
                          <th className="py-2.5 px-3 text-left">Priority</th>
                          <th className="py-2.5 px-3 text-right">Mosca Margin</th>
                          <th className="py-2.5 px-3 text-right">HNDL Risk</th>
                          <th className="py-2.5 px-3 text-right">Agility</th>
                          <th className="py-2.5 px-4 text-right">Earliest Deadline</th>
                        </tr>
                      </thead>
                      <tbody>
                        {assessment.asset_scores.map((a) => (
                          <tr key={a.asset_id} className={`border-b last:border-b-0 ${border}`}>
                            <td className="py-2.5 px-4">
                              <div className={`font-medium ${textMain}`}>{a.asset_name}</div>
                              <div className={`text-[10px] font-mono ${textFaint}`}>
                                {a.asset_id} · {a.quantum_vulnerable_uses}/{a.total_crypto_uses} vulnerable uses
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                                  a.overall_priority === "P0_IMMEDIATE"
                                    ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                                    : a.overall_priority === "P1_HIGH"
                                    ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                                    : `${border} ${textMuted}`
                                }`}
                              >
                                {a.overall_priority}
                              </span>
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                                a.hndl_exposed ? "text-rose-400 font-semibold" : "text-emerald-400"
                              }`}
                            >
                              {a.mosca_margin_years >= 0 ? "+" : ""}
                              {a.mosca_margin_years} yrs
                            </td>
                            <td className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${textMain}`}>
                              {a.hndl_risk_score.toFixed(1)}
                            </td>
                            <td className={`py-2.5 px-3 text-right font-mono tabular-nums ${textMuted}`}>
                              {a.crypto_agility_score.toFixed(0)}/100
                            </td>
                            <td className={`py-2.5 px-4 text-right font-mono tabular-nums ${textMuted}`}>
                              {a.earliest_regulatory_deadline || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Detailed Findings */}
                <div className={`rounded-xl border overflow-hidden ${border} ${cardBg}`}>
                  <div className={`px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2 ${border}`}>
                    <h3 className={`text-xs font-medium ${textMain}`}>
                      Citation-Backed Findings ({filteredFindings.length})
                    </h3>
                    <div className="flex items-center gap-2">
                      <select
                        value={jurisdictionFilter}
                        onChange={(e) => setJurisdictionFilter(e.target.value)}
                        className={`px-2 py-1 rounded-md border text-[11px] font-mono outline-none ${border} ${subtleBg} ${textMain}`}
                      >
                        <option value="ALL">All Jurisdictions</option>
                        {assessment.jurisdiction_gaps.map((g) => (
                          <option key={g.jurisdiction} value={g.jurisdiction}>
                            {g.jurisdiction}
                          </option>
                        ))}
                      </select>
                      <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        className={`px-2 py-1 rounded-md border text-[11px] font-mono outline-none ${border} ${subtleBg} ${textMain}`}
                      >
                        <option value="ACTIONABLE">Actionable Only</option>
                        <option value="ALL">All Statuses</option>
                        <option value="non_compliant">Non-Compliant</option>
                        <option value="deprecated">Deprecated</option>
                        <option value="transitional">Transitional</option>
                        <option value="compliant">Compliant</option>
                      </select>
                    </div>
                  </div>

                  <div className="divide-y divide-white/[0.06]">
                    {filteredFindings.map((f) => (
                      <div key={f.finding_id} className="p-4 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full border uppercase ${statusPill(f.status)}`}>
                              {f.status}
                            </span>
                            <span className={`text-xs font-medium ${textMain}`}>
                              {f.asset_name} · <span className="font-mono">{f.algorithm}</span>
                            </span>
                            <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${border} ${textFaint}`}>
                              {f.jurisdiction}
                            </span>
                            <span className={`text-[10px] font-mono ${textFaint}`}>
                              [{f.evidence_confidence}]
                            </span>
                          </div>
                          {f.deadline && (
                            <span className={`text-[11px] font-mono ${textMuted}`}>Deadline: {f.deadline}</span>
                          )}
                        </div>
                        <p className={`text-xs ${textMuted}`}>{f.message}</p>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span className={`text-[11px] ${textMain}`}>
                            Action: <span className={textMuted}>{f.recommended_action}</span>
                          </span>
                          <a
                            href={f.primary_source_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[10px] font-mono text-sky-400 hover:underline"
                          >
                            <span>{f.citation}</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )
          )}

          {/* ════════════════════════════════════════════════════════════════ */}
          {/* TAB 3: CP-SAT MIGRATION ROADMAP                                 */}
          {/* ════════════════════════════════════════════════════════════════ */}
          {activeTab === "roadmap" && (
            !assessment ? (
              <div className={`py-12 rounded-xl border border-dashed text-center text-xs ${border} ${textMuted}`}>
                Run a PQC assessment first to generate and optimize a CP-SAT migration roadmap.
              </div>
            ) : (
              <div className="space-y-6">
                {/* Constraint Controls */}
                <div className={`rounded-xl border p-5 space-y-4 ${border} ${cardBg}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className={`text-xs font-medium ${textMain}`}>CP-SAT Roadmap Constraints</h3>
                      <p className={`text-[11px] mt-0.5 ${textMuted}`}>
                        Maximizes total HNDL risk reduction under quarterly budget, team capacity, downtime, and regulatory deadlines.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isDemo || isOptimizing || projects.length === 0}
                      onClick={handleOptimizeRoadmap}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-mono font-medium flex items-center gap-1.5 transition-colors ${
                        isDemo || projects.length === 0
                          ? "opacity-40 cursor-not-allowed bg-white/[0.06] text-zinc-500"
                          : isDark
                          ? "bg-white text-zinc-950 hover:bg-zinc-200 cursor-pointer"
                          : "bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
                      }`}
                    >
                      {isOptimizing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                      <span>{isOptimizing ? "Optimizing..." : "Optimize Roadmap (CP-SAT)"}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <label className={`block text-[10px] font-mono mb-1 ${textMuted}`}>Horizon (Quarters)</label>
                      <input
                        type="number"
                        min={4}
                        max={20}
                        value={horizonQuarters}
                        onChange={(e) => setHorizonQuarters(Math.max(4, Math.min(20, Number(e.target.value) || 8)))}
                        className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono ${border} ${subtleBg} ${textMain}`}
                      />
                    </div>
                    <div>
                      <label className={`block text-[10px] font-mono mb-1 ${textMuted}`}>Budget / Quarter ($)</label>
                      <input
                        type="number"
                        step={25000}
                        min={25000}
                        value={budgetPerQuarter}
                        onChange={(e) => setBudgetPerQuarter(Math.max(0, Number(e.target.value) || 0))}
                        className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono ${border} ${subtleBg} ${textMain}`}
                      />
                    </div>
                    <div>
                      <label className={`block text-[10px] font-mono mb-1 ${textMuted}`}>Max Downtime / Q (hrs)</label>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={maxDowntime}
                        onChange={(e) => setMaxDowntime(Math.max(0, Number(e.target.value) || 0))}
                        className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono ${border} ${subtleBg} ${textMain}`}
                      />
                    </div>
                    <div>
                      <label className={`block text-[10px] font-mono mb-1 ${textMuted}`}>Team Capacity / Q</label>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={maxTeamCap}
                        onChange={(e) => setMaxTeamCap(Math.max(1, Number(e.target.value) || 1))}
                        className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono ${border} ${subtleBg} ${textMain}`}
                      />
                    </div>
                  </div>
                </div>

                {/* Optimized Quarterly Timeline */}
                {roadmap && (
                  <div className={`rounded-xl border overflow-hidden ${border} ${cardBg}`}>
                    <div className={`px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2 ${border}`}>
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        <span className={`text-xs font-medium ${textMain}`}>
                          {roadmap.status} · {roadmap.risk_reduction_pct.toFixed(1)}% Risk Reduced · $
                          {roadmap.total_cost_usd.toLocaleString()} Total Cost
                        </span>
                      </div>
                      <span className={`text-[11px] font-mono ${textFaint}`}>
                        {roadmap.solve_time_ms.toFixed(1)} ms · Verifier: {roadmap.verifier_violations.length} violations
                      </span>
                    </div>

                    <div className="overflow-x-auto p-4">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className={`border-b text-[10px] font-mono ${border} ${textFaint}`}>
                            <th className="py-2 pr-4 text-left w-64">Migration Project</th>
                            <th className="py-2 px-2 text-right">Cost</th>
                            <th className="py-2 px-2 text-right">Risk</th>
                            {Array.from({ length: horizonQuarters }, (_, i) => (
                              <th key={i} className="py-2 px-1.5 text-center">
                                Q{i + 1}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {roadmap.scheduled_projects.map((sp) => (
                            <tr key={sp.project_id} className={`border-b last:border-b-0 ${border}`}>
                              <td className="py-2.5 pr-4">
                                <div className={`font-medium ${textMain}`}>{sp.title}</div>
                                <div className={`text-[10px] font-mono ${textFaint}`}>
                                  {sp.project_id} · Q{sp.start_quarter}–Q{sp.end_quarter}
                                </div>
                              </td>
                              <td className={`py-2.5 px-2 text-right font-mono tabular-nums ${textMuted}`}>
                                ${(sp.cost_usd / 1000).toFixed(0)}k
                              </td>
                              <td className="py-2.5 px-2 text-right font-mono tabular-nums text-emerald-400">
                                -{sp.risk_reduction.toFixed(0)}
                              </td>
                              {Array.from({ length: horizonQuarters }, (_, idx) => {
                                const q = idx + 1;
                                const active = q >= sp.start_quarter && q <= sp.end_quarter;
                                return (
                                  <td key={q} className="py-2.5 px-1 text-center">
                                    {active ? (
                                      <div
                                        className={`h-5 rounded-md border flex items-center justify-center text-[10px] font-mono ${
                                          isDark
                                            ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-200"
                                            : "bg-slate-900 border-slate-900 text-white"
                                        }`}
                                      >
                                        ✓
                                      </div>
                                    ) : (
                                      <div className={`h-5 rounded-md ${isDark ? "bg-white/[0.02]" : "bg-slate-50"}`} />
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className={`border-t text-[10px] font-mono ${border} ${textMuted}`}>
                            <td colSpan={3} className="py-2.5 pr-4 text-right">
                              Quarterly Spend ($k)
                            </td>
                            {Array.from({ length: horizonQuarters }, (_, idx) => {
                              const q = idx + 1;
                              const spend = roadmap.quarterly_spend_usd[String(q)] || 0;
                              return (
                                <td key={q} className="py-2.5 px-1 text-center tabular-nums">
                                  ${Math.round(spend / 1000)}k
                                </td>
                              );
                            })}
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )
          )}

          {/* ════════════════════════════════════════════════════════════════ */}
          {/* TAB 4: STANDARDS KNOWLEDGE BASE INSPECTOR                       */}
          {/* ════════════════════════════════════════════════════════════════ */}
          {activeTab === "kbs" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className={`text-xs ${textMuted}`}>
                  Versioned YAML rulesets with primary-source citations. Every entry must be verified by an internal reviewer before customer certification claims.
                </span>
                {kbLintPassed !== null && (
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                      kbLintPassed
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                        : "border-rose-500/30 bg-rose-500/10 text-rose-300"
                    }`}
                  >
                    KB Linter: {kbLintPassed ? "PASS" : "FAIL"}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {kbs.map((kb) => (
                  <div key={kb.kb_id} className={`rounded-xl border p-4 space-y-3 ${border} ${cardBg}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className={`text-xs font-medium ${textMain}`}>{kb.name}</div>
                        <div className={`text-[10px] font-mono mt-0.5 ${textFaint}`}>
                          {kb.jurisdiction} · v{kb.version} · {kb.rule_count} rules
                        </div>
                      </div>
                      <span
                        className={`text-[10px] font-mono px-2 py-0.5 rounded-full border shrink-0 ${
                          kb.review_status === "approved"
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : isDark
                            ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                            : "border-amber-200 bg-amber-50 text-amber-800"
                        }`}
                      >
                        {kb.review_status === "approved" ? "Approved" : "Pending Internal Review"}
                      </span>
                    </div>

                    <div className="space-y-1">
                      {Object.entries(kb.key_milestones).map(([k, v]) => (
                        <div key={k} className="flex items-center justify-between text-[11px] font-mono">
                          <span className={textMuted}>{k.replace(/_/g, " ")}</span>
                          <span className={textMain}>{v}</span>
                        </div>
                      ))}
                    </div>

                    <div className={`pt-2 border-t flex items-center justify-between text-[10px] font-mono ${border}`}>
                      <span className={textFaint}>Published {kb.publication_date}</span>
                      <a
                        href={kb.primary_source_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                      >
                        <span>Primary Source</span>
                        <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
