/**
 * One-Click Branded Executive Decision Brief (Print-to-PDF) Generator
 * for Quantum Guru Enterprise Workbench.
 */
import {
  MathematicalModel,
  OptimizationVariable,
  FeasibilityCheckResult,
  SolverExecution,
} from "./types";

export interface ExecutiveBriefInput {
  problemTitle: string;
  problemText?: string;
  mathModel: MathematicalModel;
  variables: OptimizationVariable[];
  feasibilityResults: FeasibilityCheckResult[];
  execution?: SolverExecution | null;
  penaltyLambda?: number;
  selectedRows?: Array<{
    label: string;
    detail?: string;
    cost?: number | null;
    value?: number | null;
    roi?: number | null;
  }>;
  excludedCount?: number;
  archetypeLabel?: string;
  displayObjective?: number | null;
  auditConfirmedAt?: number | null;
  auditWarnCount?: number;
}

function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function openExecutiveBriefPdf(input: ExecutiveBriefInput): boolean {
  if (typeof window === "undefined") return false;

  const {
    problemTitle,
    problemText = "",
    mathModel,
    variables,
    feasibilityResults,
    execution,
    penaltyLambda,
    selectedRows = [],
    excludedCount = 0,
    archetypeLabel = "Optimization Model",
    displayObjective,
    auditConfirmedAt = null,
    auditWarnCount = 0,
  } = input;

  const nowStr = new Date().toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const sense = mathModel?.objectiveSense || "Optimize";
  const qSide = execution?.solverComparison?.quantum;
  const cSide = execution?.solverComparison?.classical;
  const objVal =
    displayObjective !== undefined && displayObjective !== null
      ? displayObjective
      : qSide?.objective_value ?? execution?.objectiveValue ?? null;
  const feasible = qSide?.feasible ?? execution?.feasible ?? null;
  const decisionCount = variables.filter((v) => !/^slack/i.test(v.name)).length;
  const selectedCount =
    selectedRows.length > 0
      ? selectedRows.length
      : (qSide?.selected_variables ?? execution?.selectedVariables ?? []).length;

  const satisfiedCount = feasibilityResults.filter((f) => f.satisfied).length;

  const comparisonHtml = execution?.solverComparison
    ? `
    <section class="section">
      <h2>Quantum vs. Classical Benchmark Scorecard</h2>
      <div class="verdict-banner">
        <strong>Verdict:</strong> ${escapeHtml(execution.solverComparison.verdict_badge || "Completed")}
        ${
          execution.solverComparison.decision_overlap_pct !== null &&
          execution.solverComparison.decision_overlap_pct !== undefined
            ? ` · <strong>Decision Overlap:</strong> ${execution.solverComparison.decision_overlap_pct.toFixed(0)}%`
            : ""
        }
        ${
          execution.solverComparison.optimality_gap_pct !== null &&
          execution.solverComparison.optimality_gap_pct !== undefined
            ? ` · <strong>Optimality Gap:</strong> ${execution.solverComparison.optimality_gap_pct.toFixed(2)}%`
            : ""
        }
      </div>
      <table>
        <thead>
          <tr>
            <th>Solver Engine</th>
            <th>Status</th>
            <th>Feasible</th>
            <th>Objective Value</th>
            <th>Constraints Met</th>
            <th>Solve Time</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>Quantum (D-Wave SA)</strong></td>
            <td>${escapeHtml(qSide?.status || "Completed")}</td>
            <td><span class="pill ${qSide?.feasible ? "pass" : "fail"}">${qSide?.feasible ? "Feasible" : "Violated"}</span></td>
            <td class="num">${objVal !== null ? objVal.toLocaleString(undefined, { maximumFractionDigits: 4 }) : "—"}</td>
            <td class="num">${qSide ? `${qSide.constraints_satisfied}/${qSide.constraints_total}` : "—"}</td>
            <td class="num">${qSide?.solve_time_ms != null ? `${qSide.solve_time_ms.toFixed(1)} ms` : "—"}</td>
          </tr>
          <tr>
            <td><strong>Classical (Google OR-Tools CP-SAT)</strong></td>
            <td>${escapeHtml(cSide?.status || "Completed")}</td>
            <td><span class="pill ${cSide?.feasible ? "pass" : "fail"}">${cSide?.feasible ? "Feasible" : "Violated"}</span></td>
            <td class="num">${cSide?.objective_value != null ? Math.abs(cSide.objective_value).toLocaleString(undefined, { maximumFractionDigits: 4 }) : "—"}</td>
            <td class="num">${cSide ? `${cSide.constraints_satisfied}/${cSide.constraints_total}` : "—"}</td>
            <td class="num">${cSide?.solve_time_ms != null ? `${cSide.solve_time_ms.toFixed(1)} ms` : "—"}</td>
          </tr>
        </tbody>
      </table>
    </section>
  `
    : "";

  const planTableHtml =
    selectedRows.length > 0
      ? `
    <section class="section">
      <h2>Recommended Decision Plan (${selectedRows.length} Selected${excludedCount > 0 ? `, ${excludedCount} Excluded` : ""})</h2>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Decision / Assignment</th>
            ${selectedRows.some((r) => r.detail) ? "<th>Details</th>" : ""}
            ${selectedRows.some((r) => r.cost !== undefined && r.cost !== null) ? '<th class="num">Resource Cost</th>' : ""}
            ${selectedRows.some((r) => r.value !== undefined && r.value !== null) ? '<th class="num">Objective Weight</th>' : ""}
            ${selectedRows.some((r) => r.roi !== undefined && r.roi !== null) ? '<th class="num">Efficiency (Val/Cost)</th>' : ""}
          </tr>
        </thead>
        <tbody>
          ${selectedRows
            .map(
              (r, i) => `
            <tr>
              <td class="num">${i + 1}</td>
              <td><strong>${escapeHtml(r.label)}</strong></td>
              ${selectedRows.some((x) => x.detail) ? `<td>${escapeHtml(r.detail || "—")}</td>` : ""}
              ${selectedRows.some((x) => x.cost !== undefined && x.cost !== null) ? `<td class="num">${r.cost != null ? r.cost : "—"}</td>` : ""}
              ${selectedRows.some((x) => x.value !== undefined && x.value !== null) ? `<td class="num">${r.value != null ? r.value : "—"}</td>` : ""}
              ${selectedRows.some((x) => x.roi !== undefined && x.roi !== null) ? `<td class="num">${r.roi != null ? r.roi.toFixed(2) : "—"}</td>` : ""}
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </section>
  `
      : "";

  const constraintsHtml =
    feasibilityResults.length > 0
      ? `
    <section class="section">
      <h2>Feasibility &amp; Constraint Audit (${satisfiedCount}/${feasibilityResults.length} Satisfied)</h2>
      <table>
        <thead>
          <tr>
            <th>Constraint</th>
            <th class="num">Computed LHS</th>
            <th class="center">Op</th>
            <th class="num">Target RHS</th>
            <th class="num">Slack</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${feasibilityResults
            .slice(0, 30)
            .map(
              (f) => `
            <tr>
              <td><strong>${escapeHtml(f.name)}</strong></td>
              <td class="num">${f.computedLhs != null ? f.computedLhs : "—"}</td>
              <td class="center">${escapeHtml(f.op)}</td>
              <td class="num">${f.rhs != null ? f.rhs : "—"}</td>
              <td class="num">${f.slack != null ? f.slack : "—"}</td>
              <td><span class="pill ${f.satisfied !== false ? "pass" : "fail"}">${f.satisfied !== false ? "PASS" : "VIOLATED"}</span></td>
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
  <title>Quantum Guru Executive Decision Brief — ${escapeHtml(problemTitle)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      background: #ffffff;
      margin: 0;
      padding: 32px 40px;
      line-height: 1.5;
      font-size: 12.5px;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 16px;
      margin-bottom: 22px;
    }
    .brand {
      font-size: 11px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      font-weight: 700;
      color: #0284c7;
      margin-bottom: 4px;
    }
    h1 {
      font-size: 21px;
      margin: 0 0 4px 0;
      color: #0f172a;
      letter-spacing: -0.02em;
    }
    .subtitle {
      font-size: 12px;
      color: #475569;
    }
    .meta {
      text-align: right;
      font-size: 11px;
      color: #64748b;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 12px;
      margin-bottom: 22px;
    }
    .kpi {
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 12px 14px;
      background: #f8fafc;
    }
    .kpi-label {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #64748b;
      font-weight: 600;
    }
    .kpi-value {
      font-size: 18px;
      font-weight: 700;
      color: #0f172a;
      margin-top: 4px;
    }
    .section {
      margin-bottom: 22px;
      page-break-inside: avoid;
    }
    h2 {
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #334155;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 6px;
      margin: 0 0 10px 0;
    }
    .problem-box {
      background: #f8fafc;
      border-left: 3px solid #0284c7;
      padding: 10px 14px;
      border-radius: 6px;
      font-size: 12px;
      color: #334155;
      white-space: pre-wrap;
    }
    .formula-box {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      background: #f1f5f9;
      padding: 10px 12px;
      border-radius: 6px;
      border: 1px solid #e2e8f0;
      word-break: break-word;
      color: #1e293b;
    }
    .verdict-banner {
      background: #ecfeff;
      border: 1px solid #a5f3fc;
      color: #0e7490;
      padding: 8px 12px;
      border-radius: 8px;
      margin-bottom: 10px;
      font-size: 12px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11.5px;
    }
    th, td {
      padding: 7px 10px;
      border-bottom: 1px solid #e2e8f0;
      text-align: left;
    }
    th {
      background: #f8fafc;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #475569;
    }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .center { text-align: center; }
    .pill {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
    }
    .pill.pass { background: #dcfce7; color: #166534; }
    .pill.fail { background: #fee2e2; color: #991b1b; }
    .footer {
      margin-top: 28px;
      padding-top: 12px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      color: #94a3b8;
    }
    .print-bar {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-bottom: 16px;
    }
    .print-btn {
      background: #0f172a;
      color: #ffffff;
      border: none;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    @media print {
      body { padding: 14px 18px; }
      .print-bar { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="print-bar">
    <button class="print-btn" onclick="window.print()">Save as PDF / Print Brief</button>
  </div>

  <div class="header">
    <div>
      <div class="brand">Quantum Guru Enterprise · Executive Decision Brief</div>
      <h1>${escapeHtml(problemTitle)}</h1>
      <div class="subtitle">${escapeHtml(archetypeLabel)} · ${decisionCount} Decision Variables · ${mathModel?.constraints?.length || 0} Constraints</div>
    </div>
    <div class="meta">
      <div>Generated ${escapeHtml(nowStr)}</div>
      ${penaltyLambda != null ? `<div>Penalty Multiplier (λ): <strong>${penaltyLambda}</strong></div>` : ""}
      <div>Model audit: ${
        auditConfirmedAt
          ? `<strong>Reviewed by user</strong> on ${escapeHtml(
              new Date(auditConfirmedAt).toLocaleDateString(undefined, {
                year: "numeric",
                month: "short",
                day: "numeric",
              })
            )}${
              auditWarnCount > 0
                ? ` (${auditWarnCount} possible ${auditWarnCount === 1 ? "gap" : "gaps"} acknowledged)`
                : ""
            }`
          : "<span>Not reviewed</span>"
      }</div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi">
      <div class="kpi-label">${escapeHtml(sense)} Objective</div>
      <div class="kpi-value">${objVal !== null ? objVal.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "—"}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Feasibility</div>
      <div class="kpi-value" style="color:${feasible ? "#059669" : "#dc2626"}">${feasible === null ? "Not Run" : feasible ? "Feasible ✓" : "Violated ✗"}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Active Selections</div>
      <div class="kpi-value">${selectedCount} / ${decisionCount}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Constraints Met</div>
      <div class="kpi-value">${feasibilityResults.length > 0 ? `${satisfiedCount} / ${feasibilityResults.length}` : "—"}</div>
    </div>
  </div>

  ${
    problemText
      ? `<section class="section">
          <h2>Business Problem Statement</h2>
          <div class="problem-box">${escapeHtml(problemText.slice(0, 1200))}${problemText.length > 1200 ? "…" : ""}</div>
        </section>`
      : ""
  }

  ${comparisonHtml}
  ${planTableHtml}

  <section class="section">
    <h2>Mathematical Objective Formulation</h2>
    <div class="formula-box"><strong>${escapeHtml(sense)}:</strong> ${escapeHtml((mathModel?.objectiveExpr || "—").slice(0, 900))}</div>
  </section>

  ${constraintsHtml}

  <div class="footer">
    <span>Quantum Guru Enterprise Studio &amp; Workbench</span>
    <span>Confidential Decision Support Report</span>
  </div>

  <script>
    window.addEventListener('load', () => {
      setTimeout(() => { window.print(); }, 250);
    });
  </script>
</body>
</html>`;

  const win = window.open("", "_blank", "width=980,height=820");
  if (!win) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  return true;
}
