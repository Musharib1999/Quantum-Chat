import type { PqcAssessmentResult, RoadmapOptimizerResult } from "./types";

function esc(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function openPqcExecutivePdf(
  result: PqcAssessmentResult,
  roadmap?: RoadmapOptimizerResult | null
): boolean {
  if (typeof window === "undefined") return false;

  const nowStr = new Date().toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const gapRows = result.jurisdiction_gaps
    .map(
      (g) => `
      <tr>
        <td><strong>${esc(g.jurisdiction)}</strong><div class="sub">${esc(g.kb_name)} (v${esc(g.kb_version)})</div></td>
        <td><span class="pill ${g.review_status === "approved" ? "pass" : "warn"}">${
          g.review_status === "approved" ? "Approved" : "Pending Internal Review"
        }</span></td>
        <td class="num">${g.compliant_count}</td>
        <td class="num">${g.transitional_count}</td>
        <td class="num">${g.deprecated_count}</td>
        <td class="num">${g.non_compliant_count}</td>
        <td class="num mono">${esc(g.earliest_deadline || "—")}</td>
      </tr>`
    )
    .join("");

  const assetRows = result.asset_scores
    .map(
      (a) => `
      <tr>
        <td><strong>${esc(a.asset_name)}</strong><div class="sub mono">${esc(a.asset_id)} · ${esc(a.category)}</div></td>
        <td><span class="pill ${a.hndl_exposed ? "fail" : "pass"}">${a.hndl_exposed ? "HNDL Exposed" : "Within Margin"}</span></td>
        <td class="num mono">${a.mosca_margin_years >= 0 ? "+" : ""}${a.mosca_margin_years} yrs</td>
        <td class="num mono"><strong>${a.hndl_risk_score.toFixed(1)}</strong></td>
        <td class="num mono">${a.crypto_agility_score.toFixed(0)}/100</td>
        <td class="num mono">${a.quantum_vulnerable_uses}/${a.total_crypto_uses}</td>
        <td class="num mono">${esc(a.earliest_regulatory_deadline || "—")}</td>
      </tr>`
    )
    .join("");

  const findingRows = result.findings
    .filter((f) => f.status !== "compliant")
    .map(
      (f) => `
      <tr>
        <td class="mono">${esc(f.jurisdiction)}</td>
        <td><strong>${esc(f.asset_name)}</strong><div class="sub mono">${esc(f.algorithm)} (${esc(f.purpose)})</div></td>
        <td><span class="pill ${f.status === "non_compliant" ? "fail" : f.status === "deprecated" ? "warn" : "neutral"}">${esc(f.status)}</span></td>
        <td class="mono">${esc(f.evidence_confidence)}</td>
        <td class="mono">${esc(f.deadline || "—")}</td>
        <td>${esc(f.recommended_action)}<div class="sub">${esc(f.citation)}</div></td>
      </tr>`
    )
    .join("");

  const roadmapHtml = roadmap
    ? `
    <section class="section">
      <h2>4. CP-SAT Optimized Migration Roadmap (${esc(roadmap.status)} · ${roadmap.solve_time_ms.toFixed(1)} ms)</h2>
      <p class="note">Risk Reduced: <strong>${roadmap.risk_reduction_pct.toFixed(1)}%</strong> (${roadmap.total_risk_reduced.toFixed(1)} / ${roadmap.total_risk_available.toFixed(1)} pts) · Total Cost: <strong>$${roadmap.total_cost_usd.toLocaleString()}</strong> · Independent Verifier Violations: <strong>${roadmap.verifier_violations.length}</strong></p>
      <table>
        <thead>
          <tr>
            <th>Project</th>
            <th>Asset</th>
            <th class="num">Window</th>
            <th class="num">Cost (USD)</th>
            <th class="num">Risk Reduced</th>
            <th>Deadline</th>
          </tr>
        </thead>
        <tbody>
          ${roadmap.scheduled_projects
            .map(
              (s) => `
            <tr>
              <td><strong>${esc(s.title)}</strong><div class="sub mono">${esc(s.project_id)}</div></td>
              <td class="mono">${esc(s.asset_id)}</td>
              <td class="num mono">Q${s.start_quarter} – Q${s.end_quarter}</td>
              <td class="num mono">$${s.cost_usd.toLocaleString()}</td>
              <td class="num mono">${s.risk_reduction.toFixed(1)}</td>
              <td><span class="pill ${s.met_deadline ? "pass" : "fail"}">${s.met_deadline ? "Met" : "Missed"}</span></td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </section>
  `
    : "";

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Quantum Guru PQC Readiness Report — ${esc(result.organization_name)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif; color: #0f172a; margin: 0; padding: 28px 36px; font-size: 11.5px; line-height: 1.45; }
    .header { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 14px; margin-bottom: 18px; }
    .brand { font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; font-weight: 700; color: #0284c7; margin-bottom: 4px; }
    h1 { font-size: 20px; margin: 0 0 4px 0; }
    .meta { text-align: right; font-size: 10.5px; color: #64748b; }
    .disclaimer { background: #fffbeb; border: 1px solid #fde68a; color: #92400e; padding: 9px 12px; border-radius: 6px; margin-bottom: 18px; font-size: 10.5px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 20px; }
    .kpi { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
    .kpi-label { font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; font-weight: 600; }
    .kpi-val { font-size: 17px; font-weight: 700; margin-top: 3px; font-variant-numeric: tabular-nums; }
    .section { margin-bottom: 22px; }
    h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; border-bottom: 1px solid #cbd5e1; padding-bottom: 5px; margin: 0 0 10px 0; page-break-after: avoid; }
    table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    th, td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; text-align: left; vertical-align: top; }
    th { background: #f8fafc; font-size: 9.5px; text-transform: uppercase; color: #475569; }
    .sub { font-size: 9.5px; color: #64748b; margin-top: 2px; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .pill { display: inline-block; padding: 1.5px 6px; border-radius: 999px; font-size: 9px; font-weight: 700; text-transform: uppercase; }
    .pill.pass { background: #dcfce7; color: #166534; }
    .pill.warn { background: #fef3c7; color: #92400e; }
    .pill.fail { background: #fee2e2; color: #991b1b; }
    .pill.neutral { background: #f1f5f9; color: #334155; }
    .note { font-size: 11px; color: #334155; margin: 0 0 8px 0; }
    .print-bar { display: flex; justify-content: flex-end; margin-bottom: 14px; }
    .print-btn { background: #0f172a; color: #fff; border: none; padding: 7px 14px; border-radius: 7px; font-size: 11.5px; font-weight: 600; cursor: pointer; }
    @media print { body { padding: 10px 14px; } .print-bar { display: none !important; } }
  </style>
</head>
<body>
  <div class="print-bar"><button class="print-btn" onclick="window.print()">Save as PDF / Print Report</button></div>
  <div class="header">
    <div>
      <div class="brand">Quantum Guru Enterprise · PQC Readiness Assessment</div>
      <h1>${esc(result.organization_name)}</h1>
      <div class="sub">Sector: ${esc(result.sector.toUpperCase())} · Assessment Date: ${esc(result.assessment_date)} · CRQC Assumption (Z): ${result.crqc_horizon_years} yrs</div>
    </div>
    <div class="meta">
      <div>Generated ${esc(nowStr)}</div>
      <div>KBs Evaluated: ${result.jurisdiction_gaps.length}</div>
    </div>
  </div>

  <div class="disclaimer">
    <strong>Standards Assessment Notice:</strong> ${esc(result.disclaimer)}
    ${result.unreviewed_kbs.length > 0 ? `<br/><strong>Pending Internal Review:</strong> ${esc(result.unreviewed_kbs.join(", "))}` : ""}
  </div>

  <div class="kpi-grid">
    <div class="kpi"><div class="kpi-label">Readiness Score</div><div class="kpi-val">${result.overall_readiness_score.toFixed(1)} / 100</div></div>
    <div class="kpi"><div class="kpi-label">HNDL Exposed Assets</div><div class="kpi-val">${result.hndl_exposed_assets} / ${result.total_assets}</div></div>
    <div class="kpi"><div class="kpi-label">Quantum-Vulnerable Assets</div><div class="kpi-val">${result.quantum_vulnerable_assets} / ${result.total_assets}</div></div>
    <div class="kpi"><div class="kpi-label">Crypto Uses Audited</div><div class="kpi-val">${result.total_crypto_uses}</div></div>
  </div>

  <section class="section">
    <h2>1. Per-Jurisdiction Compliance Gap Matrix</h2>
    <table>
      <thead><tr><th>Jurisdiction / Standard</th><th>KB Review</th><th class="num">Compliant</th><th class="num">Transitional</th><th class="num">Deprecated</th><th class="num">Non-Compliant</th><th class="num">Earliest Deadline</th></tr></thead>
      <tbody>${gapRows}</tbody>
    </table>
  </section>

  <section class="section">
    <h2>2. Asset HNDL Exposure (Mosca) &amp; Crypto-Agility</h2>
    <table>
      <thead><tr><th>Asset</th><th>HNDL Status</th><th class="num">Mosca Margin</th><th class="num">Risk Score</th><th class="num">Agility</th><th class="num">Vuln Uses</th><th class="num">Deadline</th></tr></thead>
      <tbody>${assetRows}</tbody>
    </table>
  </section>

  <section class="section">
    <h2>3. Non-Compliant &amp; Transitional Findings (${result.findings.filter((f) => f.status !== "compliant").length})</h2>
    <table>
      <thead><tr><th>Jurisdiction</th><th>Asset &amp; Algorithm</th><th>Status</th><th>Evidence</th><th>Deadline</th><th>Recommended Action &amp; Citation</th></tr></thead>
      <tbody>${findingRows || '<tr><td colspan="6">No non-compliant or transitional findings.</td></tr>'}</tbody>
    </table>
  </section>

  ${roadmapHtml}

  <script>window.addEventListener('load', () => { setTimeout(() => window.print(), 250); });</script>
</body>
</html>`;

  const win = window.open("", "_blank", "width=1020,height=840");
  if (!win) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  return true;
}
