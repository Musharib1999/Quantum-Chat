/**
 * One-Click Branded Executive Decision Brief (Print-to-PDF) Generator
 * for Quantum Guru Enterprise Workbench.
 *
 * Includes:
 *   1. Problem Statement
 *   2. Mathematical Model (Objective, QUBO Hamiltonian, Decision Variables)
 *   3. Extracted Constraints
 *   4. Compiled Solver Code (D-Wave QUBO & Google OR-Tools CP-SAT)
 *   5. Feasibility & Constraint Presolve
 *   6. Results & Solver Comparison (if present)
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
  quboCode?: string;
  ortoolsCode?: string;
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

function fmtSolveTime(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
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
    quboCode = "",
    ortoolsCode = "",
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

  const sense = mathModel?.objectiveSense || "Minimize";
  const comp = execution?.solverComparison;
  const qSide = comp?.quantum;
  const cSide = comp?.classical;

  const qRan = comp
    ? qSide?.status !== "NOT_RUN" &&
      qSide?.status !== "SKIPPED" &&
      (qSide?.objective_value !== null || qSide?.solve_time_ms !== null)
    : Boolean(execution);
  const cRan = Boolean(
    comp &&
      cSide &&
      cSide.status !== "NOT_RUN" &&
      cSide.status !== "SKIPPED" &&
      (cSide.objective_value !== null || cSide.solve_time_ms !== null)
  );

  const objVal =
    displayObjective !== undefined && displayObjective !== null
      ? displayObjective
      : (qRan ? qSide?.objective_value : null) ??
        (cRan ? cSide?.objective_value : null) ??
        execution?.objectiveValue ??
        null;
  const feasible =
    (qRan ? qSide?.feasible : null) ??
    (cRan ? cSide?.feasible : null) ??
    execution?.feasible ??
    null;

  const decisionVars = variables.filter((v) => !/^slack/i.test(v.name));
  const decisionCount = decisionVars.length;
  const selectedCount =
    selectedRows.length > 0
      ? selectedRows.length
      : (qSide?.selected_variables ?? cSide?.selected_variables ?? execution?.selectedVariables ?? []).length;

  const extractedConstraints = mathModel?.constraints || [];
  const satisfiedCount = feasibilityResults.filter((f) => f.satisfied).length;

  // ── 1. PROBLEM STATEMENT ──
  const problemHtml = problemText.trim()
    ? `
    <section class="section">
      <h2>1. Problem Statement</h2>
      <div class="problem-box">${escapeHtml(problemText.trim())}</div>
    </section>
  `
    : "";

  // ── 2. MATHEMATICAL MODEL ──
  const varTypeSummary = (() => {
    const counts: Record<string, number> = {};
    for (const v of decisionVars) {
      const t = (v.varType || "BINARY").toLowerCase();
      counts[t] = (counts[t] || 0) + 1;
    }
    return Object.entries(counts)
      .map(([t, c]) => `${c} ${t}`)
      .join(", ") || `${decisionCount} binary`;
  })();

  const lambdaDisplay = penaltyLambda != null ? String(penaltyLambda) : "λ";
  const mathModelHtml = `
    <section class="section">
      <h2>2. Mathematical Model</h2>
      <div class="sub-label">Objective Function (${escapeHtml(sense)})</div>
      <div class="formula-box"><strong>${escapeHtml(sense)}</strong> &nbsp; H_obj(x) = ${escapeHtml(mathModel?.objectiveExpr || "—")}</div>

      <div class="sub-label" style="margin-top: 12px;">QUBO Penalty Hamiltonian</div>
      <div class="formula-box">H_QUBO(x) = H_obj(x) + ${escapeHtml(lambdaDisplay)} · Σ<sub>k=1..${extractedConstraints.length}</sub> P_k(x), &nbsp;&nbsp; x ∈ {0, 1}<sup>${decisionCount}</sup></div>

      <div class="sub-label" style="margin-top: 12px;">Decision Variables (${escapeHtml(varTypeSummary)})</div>
      <div class="var-chips">
        ${decisionVars.map((v) => `<span class="chip">${escapeHtml(v.name)}</span>`).join("") || '<span class="muted">No variables extracted.</span>'}
      </div>
    </section>
  `;

  // ── 3. EXTRACTED CONSTRAINTS ──
  const extractedConstraintsHtml = `
    <section class="section section-flow">
      <h2>3. Extracted Constraints (${extractedConstraints.length})</h2>
      ${
        extractedConstraints.length > 0
          ? `
      <table>
        <thead>
          <tr>
            <th style="width: 36px;">#</th>
            <th style="width: 190px;">Constraint Name</th>
            <th>Mathematical Expression</th>
            <th class="center" style="width: 60px;">Sense</th>
            <th class="num" style="width: 80px;">RHS</th>
          </tr>
        </thead>
        <tbody>
          ${extractedConstraints
            .map(
              (c, idx) => `
            <tr>
              <td class="num">${idx + 1}</td>
              <td><strong>${escapeHtml(c.name || `constraint_${idx + 1}`)}</strong></td>
              <td class="mono">${escapeHtml(c.leftExpr)} ${escapeHtml(c.op)} ${c.rightVal !== null && c.rightVal !== undefined ? escapeHtml(String(c.rightVal)) : "—"}</td>
              <td class="center mono">${escapeHtml(c.op)}</td>
              <td class="num mono">${c.rightVal !== null && c.rightVal !== undefined ? escapeHtml(String(c.rightVal)) : "—"}</td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
      `
          : `<div class="muted-box">No constraints extracted for this model.</div>`
      }
    </section>
  `;

  // ── 4. COMPILED SOLVER CODE (QUBO & OR-TOOLS) ──
  const resolvedQuboCode = quboCode.trim();
  const resolvedOrtoolsCode = (
    ortoolsCode ||
    execution?.ortoolsCode ||
    execution?.solverComparison?.classical?.code ||
    ""
  ).trim();

  const codeHtml =
    resolvedQuboCode || resolvedOrtoolsCode
      ? `
    <section class="section section-flow">
      <h2>4. Compiled Solver Code</h2>
      ${
        resolvedQuboCode
          ? `
        <div class="code-block-wrap">
          <div class="code-header">
            <span>D-Wave QUBO (AutoQUBO + Simulated Annealing)</span>
            <span class="mono">solution.py${penaltyLambda != null ? ` · λ = ${penaltyLambda}` : ""}</span>
          </div>
          <pre class="code-pre">${escapeHtml(resolvedQuboCode)}</pre>
        </div>
      `
          : ""
      }
      ${
        resolvedOrtoolsCode
          ? `
        <div class="code-block-wrap" style="margin-top: 14px;">
          <div class="code-header">
            <span>Classical Exact Baseline (Google OR-Tools CP-SAT)</span>
            <span class="mono">ortools_baseline.py</span>
          </div>
          <pre class="code-pre">${escapeHtml(resolvedOrtoolsCode)}</pre>
        </div>
      `
          : ""
      }
    </section>
  `
      : "";

  // ── 5. FEASIBILITY & CONSTRAINT PRESOLVE ──
  const feasibilityHtml = `
    <section class="section section-flow">
      <h2>5. Feasibility &amp; Constraint Presolve (${
        feasibilityResults.length > 0 ? `${satisfiedCount}/${feasibilityResults.length} Satisfied` : "Not Evaluated"
      })</h2>
      ${
        feasibilityResults.length > 0
          ? `
      <table>
        <thead>
          <tr>
            <th>Constraint</th>
            <th class="num">Evaluated LHS</th>
            <th class="center">Op</th>
            <th class="num">Target RHS</th>
            <th class="num">Slack</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${feasibilityResults
            .map(
              (f) => `
            <tr>
              <td><strong>${escapeHtml(f.name)}</strong></td>
              <td class="num mono">${f.computedLhs != null ? f.computedLhs : "—"}</td>
              <td class="center mono">${escapeHtml(f.op)}</td>
              <td class="num mono">${f.rhs != null ? f.rhs : "—"}</td>
              <td class="num mono">${f.slack != null ? f.slack : "—"}</td>
              <td><span class="pill ${f.satisfied !== false ? "pass" : "fail"}">${f.satisfied !== false ? "Satisfied" : "Violated"}</span></td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
      `
          : `<div class="muted-box">Run a solver to evaluate constraint satisfaction and slack values.</div>`
      }
    </section>
  `;

  // ── 6. RESULTS & SOLVER COMPARISON ──
  const solverRowsHtml: string[] = [];
  if (qRan && qSide) {
    solverRowsHtml.push(`
      <tr>
        <td><strong>D-Wave QUBO (Simulated Annealing)</strong></td>
        <td>${escapeHtml(qSide.status || "Completed")}</td>
        <td><span class="pill ${qSide.feasible ? "pass" : "fail"}">${qSide.feasible ? "Feasible" : "Violated"}</span></td>
        <td class="num mono">${qSide.objective_value != null ? qSide.objective_value.toLocaleString(undefined, { maximumFractionDigits: 4 }) : "—"}</td>
        <td class="num mono">${qSide.constraints_satisfied}/${qSide.constraints_total}</td>
        <td class="num mono">${fmtSolveTime(qSide.solve_time_ms)}</td>
      </tr>
    `);
  }
  if (cRan && cSide) {
    solverRowsHtml.push(`
      <tr>
        <td><strong>Google OR-Tools CP-SAT (Exact)</strong></td>
        <td>${escapeHtml(cSide.status || "Completed")}</td>
        <td><span class="pill ${cSide.feasible ? "pass" : "fail"}">${cSide.feasible ? "Feasible" : "Violated"}</span></td>
        <td class="num mono">${cSide.objective_value != null ? cSide.objective_value.toLocaleString(undefined, { maximumFractionDigits: 4 }) : "—"}</td>
        <td class="num mono">${cSide.constraints_satisfied}/${cSide.constraints_total}</td>
        <td class="num mono">${fmtSolveTime(cSide.solve_time_ms)}</td>
      </tr>
    `);
  }

  const comparisonBlockHtml =
    comp && solverRowsHtml.length > 0
      ? `
      <div class="sub-label">${qRan && cRan ? "Quantum vs. Classical Solver Comparison" : "Solver Execution Summary"}</div>
      <div class="verdict-banner">
        <strong>Verdict:</strong> ${escapeHtml(comp.verdict_badge || "Completed")}
        ${
          qRan && cRan && comp.optimality_gap_pct !== null && comp.optimality_gap_pct !== undefined
            ? ` &nbsp;·&nbsp; <strong>Optimality Gap:</strong> ${comp.optimality_gap_pct.toFixed(2)}%`
            : ""
        }
        ${
          qRan && cRan && comp.decision_overlap_pct !== null && comp.decision_overlap_pct !== undefined
            ? ` &nbsp;·&nbsp; <strong>Decision Overlap:</strong> ${comp.decision_overlap_pct.toFixed(0)}%`
            : ""
        }
      </div>
      <table style="margin-bottom: 16px;">
        <thead>
          <tr>
            <th>Solver Engine</th>
            <th>Status</th>
            <th>Feasibility</th>
            <th class="num">Objective Value</th>
            <th class="num">Constraints Met</th>
            <th class="num">Solve Time</th>
          </tr>
        </thead>
        <tbody>
          ${solverRowsHtml.join("")}
        </tbody>
      </table>
    `
      : "";

  const planTableHtml =
    selectedRows.length > 0
      ? `
      <div class="sub-label">Recommended Decision Plan (${selectedRows.length} Selected${excludedCount > 0 ? `, ${excludedCount} Excluded` : ""})</div>
      <table>
        <thead>
          <tr>
            <th style="width: 36px;">#</th>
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
              ${selectedRows.some((x) => x.cost !== undefined && x.cost !== null) ? `<td class="num mono">${r.cost != null ? r.cost : "—"}</td>` : ""}
              ${selectedRows.some((x) => x.value !== undefined && x.value !== null) ? `<td class="num mono">${r.value != null ? r.value : "—"}</td>` : ""}
              ${selectedRows.some((x) => x.roi !== undefined && x.roi !== null) ? `<td class="num mono">${r.roi != null ? r.roi.toFixed(2) : "—"}</td>` : ""}
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    `
      : execution?.selectedVariables && execution.selectedVariables.length > 0
      ? `
      <div class="sub-label">Active Decision Variables (${execution.selectedVariables.length})</div>
      <div class="var-chips">
        ${execution.selectedVariables.map((v) => `<span class="chip chip-active">${escapeHtml(v)} = 1</span>`).join("")}
      </div>
    `
      : !comparisonBlockHtml
      ? `<div class="muted-box">No solver results recorded yet. Run D-Wave QUBO, Google OR-Tools, or both to populate results.</div>`
      : "";

  const resultsHtml = `
    <section class="section section-flow">
      <h2>6. Results &amp; Solver Comparison</h2>
      ${comparisonBlockHtml}
      ${planTableHtml}
    </section>
  `;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Quantum Guru Enterprise Report — ${escapeHtml(problemTitle)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      background: #ffffff;
      margin: 0;
      padding: 32px 40px;
      line-height: 1.5;
      font-size: 12px;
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
      font-size: 10.5px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      font-weight: 700;
      color: #0284c7;
      margin-bottom: 4px;
    }
    h1 {
      font-size: 20px;
      margin: 0 0 4px 0;
      color: #0f172a;
      letter-spacing: -0.02em;
    }
    .subtitle {
      font-size: 11.5px;
      color: #475569;
    }
    .meta {
      text-align: right;
      font-size: 10.5px;
      color: #64748b;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 12px;
      margin-bottom: 24px;
    }
    .kpi {
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 11px 14px;
      background: #f8fafc;
    }
    .kpi-label {
      font-size: 9.5px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #64748b;
      font-weight: 600;
    }
    .kpi-value {
      font-size: 17px;
      font-weight: 700;
      color: #0f172a;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }
    .section {
      margin-bottom: 24px;
      page-break-inside: avoid;
    }
    .section-flow {
      page-break-inside: auto;
    }
    h2 {
      font-size: 12.5px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #1e293b;
      border-bottom: 1px solid #cbd5e1;
      padding-bottom: 6px;
      margin: 0 0 12px 0;
      page-break-after: avoid;
    }
    .sub-label {
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #475569;
      margin-bottom: 6px;
      page-break-after: avoid;
    }
    .problem-box {
      background: #f8fafc;
      border-left: 3px solid #0284c7;
      padding: 12px 14px;
      border-radius: 6px;
      font-size: 11.5px;
      color: #334155;
      white-space: pre-wrap;
    }
    .formula-box {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11px;
      background: #f1f5f9;
      padding: 10px 12px;
      border-radius: 6px;
      border: 1px solid #e2e8f0;
      word-break: break-word;
      color: #0f172a;
    }
    .var-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .chip {
      display: inline-block;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10px;
      padding: 2px 7px;
      border-radius: 5px;
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
      color: #334155;
    }
    .chip-active {
      background: #ecfdf5;
      border-color: #a7f3d0;
      color: #065f46;
      font-weight: 600;
    }
    .code-block-wrap {
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      overflow: hidden;
      background: #f8fafc;
    }
    .code-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 7px 12px;
      background: #f1f5f9;
      border-bottom: 1px solid #cbd5e1;
      font-size: 10.5px;
      font-weight: 600;
      color: #334155;
      page-break-after: avoid;
    }
    .code-pre {
      margin: 0;
      padding: 10px 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 9.5px;
      line-height: 1.45;
      color: #0f172a;
      white-space: pre-wrap;
      word-break: break-word;
      background: #ffffff;
    }
    .verdict-banner {
      background: #f0f9ff;
      border: 1px solid #bae6fd;
      color: #0369a1;
      padding: 8px 12px;
      border-radius: 8px;
      margin-bottom: 10px;
      font-size: 11.5px;
    }
    .muted-box {
      padding: 10px 12px;
      border-radius: 6px;
      border: 1px dashed #cbd5e1;
      color: #64748b;
      font-size: 11px;
    }
    .muted { color: #64748b; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    th, td {
      padding: 6.5px 9px;
      border-bottom: 1px solid #e2e8f0;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #f8fafc;
      font-size: 9.5px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #475569;
    }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .center { text-align: center; }
    .pill {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 9.5px;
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
      font-size: 10px;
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
      body { padding: 12px 16px; }
      .print-bar { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="print-bar">
    <button class="print-btn" onclick="window.print()">Save as PDF / Print Report</button>
  </div>

  <div class="header">
    <div>
      <div class="brand">Quantum Guru Enterprise · Full Optimization Report</div>
      <h1>${escapeHtml(problemTitle)}</h1>
      <div class="subtitle">${escapeHtml(archetypeLabel)} · ${decisionCount} Decision Variables · ${extractedConstraints.length} Constraints</div>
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
      <div class="kpi-value" style="color:${feasible === null ? "#475569" : feasible ? "#059669" : "#dc2626"}">${feasible === null ? "Not Run" : feasible ? "Feasible ✓" : "Violated ✗"}</div>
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

  ${problemHtml}
  ${mathModelHtml}
  ${extractedConstraintsHtml}
  ${codeHtml}
  ${feasibilityHtml}
  ${resultsHtml}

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
