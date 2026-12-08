import {
  ExecutionRun,
  FeasibilityCheckResult,
  MathematicalModel,
  OptimizationConstraint,
  OptimizationVariable,
  ProjectRecord,
  QMatrixData,
  SolverComparisonData,
  SolverComparisonSide,
  SolverExecution,
  SolverRouting,
  SolverType,
  WorkspaceState,
} from "./types";

export const DEFAULT_PENALTY_LAMBDA = 5.0;

export function emptyMathModel(): MathematicalModel {
  return { objectiveSense: null, objectiveExpr: "", constraints: [] };
}

export function emptyWorkspace(): WorkspaceState {
  return {
    mathModel: emptyMathModel(),
    variables: [],
    feasibility: [],
    qMatrix: null,
    execution: null,
    solverRouting: null,
    code: "",
    ortoolsCode: "",
    cudaqCode: "",
    penaltyLambda: DEFAULT_PENALTY_LAMBDA,
    selectedSolver: "dwave_sa",
    terminal: [],
  };
}

export function newProject(title = "New optimization model", domain = "Custom domain"): ProjectRecord {
  const now = Date.now();
  return {
    id: `proj_${now}_${Math.random().toString(36).slice(2, 7)}`,
    title,
    domain,
    createdAt: now,
    updatedAt: now,
    lastProblemText: "",
    messages: [],
    runs: [],
    activeRunId: null,
    workspace: emptyWorkspace(),
  };
}

const asNumber = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function adaptExecution(raw: any): SolverExecution | null {
  if (!raw || typeof raw !== "object") return null;
  const energy = asNumber(raw.energy);
  const objectiveValue = asNumber(raw.objective_value ?? raw.objectiveValue);
  const solution = raw.solution && typeof raw.solution === "object" ? raw.solution : {};
  const selectedVariables = Array.isArray(raw.selected_variables ?? raw.selectedVariables)
    ? (raw.selected_variables ?? raw.selectedVariables)
    : [];
  const numReads = asNumber(raw.num_reads ?? raw.numReads);
  const solverComparison = raw.solver_comparison ?? raw.solverComparison ?? null;
  const hasRealTelemetry =
    (numReads !== null && numReads > 0) ||
    solverComparison != null ||
    selectedVariables.length > 0 ||
    Object.keys(solution).length > 0 ||
    objectiveValue !== null;
  if (!hasRealTelemetry) return null;
  return {
    feasible: typeof raw.feasible === "boolean" ? raw.feasible : null,
    energy,
    objectiveValue,
    solution,
    selectedVariables,
    numReads,
    penaltyWeight: asNumber(raw.penalty_weight ?? raw.penaltyWeight),
    penaltyLabel: typeof (raw.penalty_label ?? raw.penaltyLabel) === "string" ? (raw.penalty_label ?? raw.penaltyLabel) : null,
    solverComparison,
    ortoolsCode: typeof (raw.ortools_code ?? raw.ortoolsCode) === "string" ? (raw.ortools_code ?? raw.ortoolsCode) : "",
  };
}

function adaptQMatrix(raw: any): QMatrixData | null {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.entries) || !Array.isArray(raw.variables)) return null;
  return {
    size: asNumber(raw.size) ?? raw.variables.length,
    variables: raw.variables,
    entries: raw.entries,
    nnz: asNumber(raw.nnz) ?? raw.entries.length,
    truncated: Boolean(raw.truncated),
    offset: asNumber(raw.offset),
    penaltyWeight: asNumber(raw.penalty_weight),
    penaltyLabel: typeof raw.penalty_label === "string" ? raw.penalty_label : null,
    decisionCount: asNumber(raw.decision_count) ?? 0,
    slackCount: asNumber(raw.slack_count) ?? 0,
  };
}

function toOp(op: string): OptimizationConstraint["op"] {
  if (op === ">=" || op === "==") return op;
  if (op === "=") return "==";
  return "<=";
}

/**
 * Convert the backend `complete` payload into workspace state.
 * Prefers the structured `result.enterprise` block. When it is absent (e.g. the Next.js
 * zero-inference fallback path), only what that path actually provides is mapped; every
 * other field stays empty rather than being invented.
 */
export function adaptPipelineResult(result: any, prev: WorkspaceState): WorkspaceState {
  const res = result || {};
  const ent = res.enterprise;

  let mathModel: MathematicalModel;
  let variables: OptimizationVariable[];
  let feasibility: FeasibilityCheckResult[];
  let qMatrix: QMatrixData | null;
  let execution: SolverExecution | null;

  if (ent && typeof ent === "object") {
    const sense = ent.objective?.sense;
    const constraints: any[] = Array.isArray(ent.constraints) ? ent.constraints : [];
    mathModel = {
      objectiveSense: sense === "maximize" ? "Maximize" : sense === "minimize" ? "Minimize" : null,
      objectiveExpr: ent.objective?.expression || "",
      constraints: constraints.map((c, idx) => ({
        id: c.id || `c_${idx}`,
        name: c.name || `Constraint ${idx + 1}`,
        leftExpr: c.left || "",
        op: toOp(c.op),
        rightVal: asNumber(c.right),
      })),
    };
    variables = (Array.isArray(ent.variables) ? ent.variables : []).map((v: any) => ({
      name: v.name,
      varType: v.var_type || "BINARY",
      lowerBound: asNumber(v.lower_bound),
      upperBound: asNumber(v.upper_bound),
      description: v.description ?? null,
    }));
    feasibility = constraints.map((c) => ({
      name: c.name,
      lhsFormula: c.left || "",
      op: toOp(c.op),
      rhs: asNumber(c.right),
      computedLhs: asNumber(c.lhs_value),
      satisfied: typeof c.satisfied === "boolean" ? c.satisfied : null,
      slack: asNumber(c.slack),
      slackBits: asNumber(c.slack_bits),
    }));
    qMatrix = adaptQMatrix(ent.q_matrix);
    execution = adaptExecution(ent.execution);
  } else {
    // Legacy / fallback shape
    let parsed = res.parsed_math;
    if (typeof parsed === "string") {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        parsed = null;
      }
    }
    const legacyConstraints: any[] = Array.isArray(parsed?.constraints) ? parsed.constraints : [];
    const objSense = parsed?.objective?.sense;
    mathModel = {
      objectiveSense:
        typeof objSense === "string" ? (objSense.toLowerCase() === "maximize" ? "Maximize" : "Minimize") : null,
      objectiveExpr: typeof parsed?.objective?.expression === "string" ? parsed.objective.expression : "",
      constraints: legacyConstraints.map((c, idx) => ({
        id: `c_${idx}`,
        name: c.name || `Constraint ${idx + 1}`,
        leftExpr: c.left || "",
        op: toOp(c.op || "<="),
        rightVal: asNumber(typeof c.right === "string" ? parseFloat(c.right) : c.right),
      })),
    };
    variables = (Array.isArray(res.variable_map) ? res.variable_map : []).map((n: any) => ({
      name: typeof n === "string" ? n : n?.name,
      varType: "BINARY" as const,
      lowerBound: 0,
      upperBound: 1,
      description: null,
    }));
    feasibility = [];
    qMatrix = null;
    execution = adaptExecution(res.execution_result);
  }

  const routing: SolverRouting | null = res.solver_routing
    ? {
        selected: typeof res.solver_routing.selected_solver === "string" ? res.solver_routing.selected_solver : null,
        reasons: Array.isArray(res.solver_routing.reasons) ? res.solver_routing.reasons : [],
      }
    : null;

  // The QUBO pipeline always samples with the D-Wave simulated annealer.
  const selectedSolver: SolverType =
    routing?.selected && /qubo/i.test(routing.selected) ? "dwave_sa" : prev.selectedSolver;

  const ortoolsCode =
    (typeof ent?.ortools_code === "string" && ent.ortools_code) ||
    (typeof ent?.execution?.ortools_code === "string" && ent.execution.ortools_code) ||
    (typeof ent?.execution?.solver_comparison?.classical?.code === "string" &&
      ent.execution.solver_comparison.classical.code) ||
    (typeof res?.execution_result?.ortools_code === "string" && res.execution_result.ortools_code) ||
    (typeof res?.execution_result?.solver_comparison?.classical?.code === "string" &&
      res.execution_result.solver_comparison.classical.code) ||
    execution?.ortoolsCode ||
    execution?.solverComparison?.classical?.code ||
    "";

  return {
    mathModel,
    variables,
    feasibility,
    qMatrix,
    execution,
    solverRouting: routing,
    code: typeof res.final_code === "string" ? res.final_code : "",
    ortoolsCode,
    cudaqCode:
      typeof ent?.cudaq_code === "string"
        ? ent.cudaq_code
        : typeof res.cudaq_code === "string"
        ? res.cudaq_code
        : "",
    penaltyLambda: qMatrix?.penaltyWeight ?? execution?.penaltyWeight ?? prev.penaltyLambda,
    selectedSolver,
    terminal: prev.terminal,
  };
}

/** Convert a variable identifier like `sched_0_1` or `x_2` into clean LaTeX with real subscripts. */
function varIdToLatex(id: string): string {
  const m = id.match(/^([A-Za-z][A-Za-z0-9_]*?)((?:_\d+)+)$/);
  if (m) {
    const base = m[1];
    const indices = m[2].slice(1).split("_").join(",");
    const baseTex = base.length === 1 ? base : `\\mathrm{${base.replace(/_/g, "\\_")}}`;
    return `${baseTex}_{${indices}}`;
  }
  return id.length === 1 ? id : `\\mathrm{${id.replace(/_/g, "\\_")}}`;
}

/** Format a single additive term such as `(29.0 * sched_0_1)` into clean textbook LaTeX. */
function formatTermToLatex(rawTerm: string): string {
  let t = rawTerm.trim();
  if (t === "\\cdots") return t;

  // Strip wrapping parens around the entire term
  while (t.startsWith("(") && t.endsWith(")")) {
    let d = 0;
    let wrapsAll = true;
    for (let i = 0; i < t.length - 1; i++) {
      if (t[i] === "(") d++;
      else if (t[i] === ")") d--;
      if (d === 0) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll) break;
    t = t.slice(1, -1).trim();
  }

  // Split multiplicative factors
  const factors = t.split("*").map((f) => f.trim()).filter(Boolean);
  if (factors.length > 1) {
    let numSign = 1;
    let numVal: number | null = null;
    const varParts: string[] = [];
    let allSimple = true;

    for (const f of factors) {
      if (/^[+-]?\d+(?:\.\d+)?$/.test(f)) {
        const parsed = parseFloat(f);
        numVal = numVal === null ? parsed : numVal * parsed;
      } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(f)) {
        varParts.push(varIdToLatex(f));
      } else if (/^-[A-Za-z_][A-Za-z0-9_]*$/.test(f)) {
        numSign *= -1;
        varParts.push(varIdToLatex(f.slice(1)));
      } else {
        allSimple = false;
        break;
      }
    }

    if (allSimple && varParts.length > 0) {
      const combined = (numVal ?? 1) * numSign;
      const absVal = Math.abs(combined);
      const signPrefix = combined < 0 ? "-" : "";
      const numStr =
        Math.abs(absVal - 1) < 1e-9
          ? ""
          : Number.isInteger(absVal) || Math.abs(absVal - Math.round(absVal)) < 1e-9
          ? String(Math.round(absVal))
          : String(Number(absVal.toFixed(4)));
      return `${signPrefix}${numStr}${numStr ? "\\," : ""}${varParts.join("\\,")}`;
    }
  }

  // Fallback for general single-factor or parenthesized expressions
  return t
    .replace(/(?<![A-Za-z0-9_])(\d+)\.0(?![0-9])/g, "$1")
    .replace(/[A-Za-z_][A-Za-z0-9_]*/g, (id) => varIdToLatex(id))
    .replace(/\s*\*\s*/g, " \\cdot ");
}

/** Compact textbook LaTeX for an algebraic expression such as `(29 * sched_0_0) + (50 * sched_0_1)`. */
export function exprToLatex(expr: string, maxTerms: number = 5): string {
  if (!expr || !expr.trim()) return "";

  const terms: Array<{ sign: "+" | "-"; body: string }> = [];
  let depth = 0;
  let cur = "";
  let curSign: "+" | "-" = "+";
  const s = expr.trim();

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") {
      depth++;
      cur += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (
      depth === 0 &&
      (ch === "+" || ch === "-") &&
      cur.trim().length > 0 &&
      s[i - 1] === " " &&
      s[i + 1] === " "
    ) {
      terms.push({ sign: curSign, body: cur.trim() });
      cur = "";
      curSign = ch;
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) {
    terms.push({ sign: curSign, body: cur.trim() });
  }
  if (terms.length === 0) return "";

  const headCount = Math.max(2, maxTerms - 1);
  const shown: Array<{ sign: "+" | "-"; body: string }> =
    terms.length > maxTerms + 1
      ? [...terms.slice(0, headCount), { sign: "+", body: "\\cdots" }, terms[terms.length - 1]]
      : terms;

  return shown
    .map((item, idx) => {
      const formatted = formatTermToLatex(item.body);
      const hasLeadingMinus = formatted.startsWith("-");
      const effectiveNeg = item.sign === "-" ? !hasLeadingMinus : hasLeadingMinus;
      const unsigned = hasLeadingMinus ? formatted.slice(1).trim() : formatted;
      if (idx === 0) {
        return effectiveNeg ? `-${unsigned}` : unsigned;
      }
      return effectiveNeg ? `- ${unsigned}` : `+ ${unsigned}`;
    })
    .join(" ");
}

export function termCount(expr: string): number {
  if (!expr) return 0;
  let depth = 0;
  let count = 1;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && ch === "+" && expr[i - 1] === " " && expr[i + 1] === " ") count++;
  }
  return count;
}

export function runFromWorkspace(args: {
  id: string;
  runNumber: number;
  title: string;
  runtimeMs: number | null;
  changesSummary: string;
  workspace: WorkspaceState;
  auditConfirmedAt?: number | null;
}): ExecutionRun {
  const { workspace } = args;
  return {
    id: args.id,
    runNumber: args.runNumber,
    timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    problemTitle: args.title,
    solver: workspace.selectedSolver,
    penaltyLambda: workspace.penaltyLambda,
    energy: workspace.execution?.energy ?? null,
    feasible: workspace.execution?.feasible ?? null,
    runtimeMs: args.runtimeMs,
    objectiveSense: workspace.mathModel.objectiveSense,
    solution: workspace.execution?.solution ?? {},
    activeSelections: workspace.execution?.selectedVariables ?? [],
    changesSummary: args.changesSummary,
    auditConfirmedAt: args.auditConfirmedAt ?? null,
    snapshot: workspace,
  };
}

/**
 * Scale all numeric literals in a linear expression (and optional RHS) into exact integers
 * for Google OR-Tools CP-SAT, which strictly rejects FloatAffine expressions in model.Add().
 */
function scaleLinearExprToInt(expr: string, rhs?: number): { expr: string; rhs: number; scale: number } {
  const numRe = /(?<![A-Za-z0-9_])(\d+(?:\.\d+)?)(?![A-Za-z0-9_])/g;
  const nums: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = numRe.exec(expr)) !== null) {
    nums.push(parseFloat(m[1]));
  }
  if (typeof rhs === "number" && Number.isFinite(rhs)) {
    nums.push(rhs);
  }

  let scale = 1;
  for (const candidate of [1, 10, 100, 1000]) {
    if (nums.every((v) => Math.abs(v * candidate - Math.round(v * candidate)) < 1e-6)) {
      scale = candidate;
      break;
    }
    scale = 1000;
  }

  const intExpr = expr.replace(numRe, (_, raw) => String(Math.round(parseFloat(raw) * scale)));
  const intRhs = typeof rhs === "number" && Number.isFinite(rhs) ? Math.round(rhs * scale) : 0;
  return { expr: intExpr, rhs: intRhs, scale };
}

/**
 * Sanitize legacy saved QUBO scripts that contained `if '_xxx' in globals():`
 * (which the execution sandbox AST security guard rejects).
 */
export function sanitizeLegacyQuboScript(code: string): string {
  if (!code || !code.includes("globals()")) return code;
  const specNames = ["_obj_indices", "_obj_coefs", "_dep_specs", "_mut_specs", "_clique_specs", "_eq_specs", "_ineq_specs"];
  const missingDecls = specNames
    .filter((name) => !new RegExp(`^\\s*${name}\\s*=`, "m").test(code))
    .map((name) => `${name} = []`);

  let cleaned = code.replace(/if\s+['"](_[a-z_]+)['"]\s+in\s+globals\(\)\s*:/g, "if $1:");
  if (missingDecls.length > 0) {
    cleaned = `${missingDecls.join("\n")}\n${cleaned}`;
  }
  return cleaned;
}

/**
 * Parse a polynomial objective expression over binary variables into exact linear and
 * quadratic terms so Google OR-Tools CP-SAT can linearize `u * v` via McCormick envelopes
 * (CP-SAT LinearExpr.__mul__ rejects multiplying two BoolVars directly).
 */
function parseQuadraticObjectiveForCpSat(expr: string): {
  linear: Array<[number, string]>;
  quadratic: Array<[number, string, string]>;
  constant: number;
  scale: number;
} | null {
  if (!expr || !expr.trim()) return null;

  // Split top-level additive terms while respecting parentheses
  const rawTerms: Array<{ sign: number; body: string }> = [];
  let depth = 0;
  let cur = "";
  let curSign = 1;
  const s = expr.trim();

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") {
      depth++;
      cur += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (depth === 0 && (ch === "+" || ch === "-")) {
      const trimmed = cur.trim();
      if (trimmed) {
        rawTerms.push({ sign: curSign, body: trimmed });
        cur = "";
        curSign = ch === "-" ? -1 : 1;
      } else {
        if (ch === "-") curSign *= -1;
      }
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) {
    rawTerms.push({ sign: curSign, body: cur.trim() });
  }
  if (rawTerms.length === 0) return null;

  const linearMap = new Map<string, number>();
  const quadMap = new Map<string, number>();
  let constant = 0;

  for (const t of rawTerms) {
    let sign = t.sign;
    let body = t.body.trim();
    // Strip wrapping parens and leading unary signs
    let changed = true;
    while (changed) {
      changed = false;
      if (body.startsWith("+")) {
        body = body.slice(1).trim();
        changed = true;
      } else if (body.startsWith("-")) {
        sign *= -1;
        body = body.slice(1).trim();
        changed = true;
      } else if (body.startsWith("(") && body.endsWith(")")) {
        let d = 0;
        let wrapsAll = true;
        for (let i = 0; i < body.length - 1; i++) {
          if (body[i] === "(") d++;
          else if (body[i] === ")") d--;
          if (d === 0) {
            wrapsAll = false;
            break;
          }
        }
        if (wrapsAll) {
          body = body.slice(1, -1).trim();
          changed = true;
        }
      }
    }

    const factors = body.split("*").map((f) => f.trim()).filter(Boolean);
    if (factors.length === 0) return null;

    let coef = sign;
    const vars: string[] = [];
    for (let f of factors) {
      while (f.startsWith("(") && f.endsWith(")")) {
        f = f.slice(1, -1).trim();
      }
      if (/^[+-]?\d+(?:\.\d+)?$/.test(f)) {
        coef *= parseFloat(f);
      } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(f)) {
        vars.push(f);
      } else if (/^-[A-Za-z_][A-Za-z0-9_]*$/.test(f)) {
        coef *= -1;
        vars.push(f.slice(1));
      } else {
        return null;
      }
    }

    if (Math.abs(coef) < 1e-12) continue;
    if (vars.length === 0) {
      constant += coef;
    } else if (vars.length === 1) {
      linearMap.set(vars[0], (linearMap.get(vars[0]) ?? 0) + coef);
    } else if (vars.length === 2) {
      if (vars[0] === vars[1]) {
        // Binary idempotence: x^2 == x
        linearMap.set(vars[0], (linearMap.get(vars[0]) ?? 0) + coef);
      } else {
        const key = vars[0] < vars[1] ? `${vars[0]}\0${vars[1]}` : `${vars[1]}\0${vars[0]}`;
        quadMap.set(key, (quadMap.get(key) ?? 0) + coef);
      }
    } else {
      return null;
    }
  }

  if (quadMap.size === 0) return null;

  const allCoefs: number[] = [
    ...Array.from(linearMap.values()),
    ...Array.from(quadMap.values()),
    ...(Math.abs(constant) > 1e-12 ? [constant] : []),
  ];
  let scale = 1;
  for (const candidate of [1, 10, 100, 1000]) {
    if (allCoefs.every((v) => Math.abs(v * candidate - Math.round(v * candidate)) < 1e-6)) {
      scale = candidate;
      break;
    }
    scale = 1000;
  }

  const linear: Array<[number, string]> = [];
  for (const [v, c] of linearMap.entries()) {
    const ic = Math.round(c * scale);
    if (ic !== 0) linear.push([ic, v]);
  }
  const quadratic: Array<[number, string, string]> = [];
  for (const [key, c] of quadMap.entries()) {
    const ic = Math.round(c * scale);
    if (ic !== 0) {
      const [u, v] = key.split("\0");
      quadratic.push([ic, u, v]);
    }
  }
  return { linear, quadratic, constant: Math.round(constant * scale), scale };
}

function emitLinearizedCpSatObjectiveLines(
  senseFn: "Minimize" | "Maximize",
  parsed: {
    linear: Array<[number, string]>;
    quadratic: Array<[number, string, string]>;
    constant: number;
  },
  indent: string
): string[] {
  const out: string[] = [];
  out.push(`${indent}# Linearize quadratic binary products via McCormick envelopes`);
  const linParts: string[] = [];
  if (parsed.constant !== 0) linParts.push(String(parsed.constant));
  for (const [c, v] of parsed.linear) {
    linParts.push(`${c} * ${v}`);
  }
  out.push(`${indent}_obj_terms = [${linParts.join(", ")}]`);
  const quadTuples = parsed.quadratic.map(([c, u, v]) => `(${c}, ${u}, ${v})`).join(", ");
  out.push(`${indent}for _qi, (_qc, _qu, _qv) in enumerate([${quadTuples}]):`);
  out.push(`${indent}    _qz = model.NewBoolVar(f'_q_{_qi}')`);
  out.push(`${indent}    model.Add(_qz <= _qu)`);
  out.push(`${indent}    model.Add(_qz <= _qv)`);
  out.push(`${indent}    model.Add(_qz >= _qu + _qv - 1)`);
  out.push(`${indent}    _obj_terms.append(_qc * _qz)`);
  out.push(`${indent}model.${senseFn}(sum(_obj_terms))`);
  return out;
}

/**
 * Sanitize legacy saved OR-Tools scripts:
 * 1) Rewrite `model.Add(...)` lines containing `.0` float literals (prevents CP-SAT FloatAffine TypeError).
 * 2) Linearize `model.Minimize(...)` / `model.Maximize(...)` containing binary variable products (`u * v`)
 *    via McCormick auxiliary BoolVars (prevents CP-SAT `LinearExpr.__mul__` TypeError on QAP/Max-Cut/Ising).
 */
export function sanitizeLegacyOrtoolsScript(code: string): string {
  if (!code) return code;
  let objScaleOverride: number | null = null;
  const outLines: string[] = [];

  for (const line of code.split("\n")) {
    const addMatch = line.match(/^(\s*model\.Add\()(.+)(\).*)$/);
    if (addMatch) {
      const inner = addMatch[2];
      if (/(?<![A-Za-z0-9_])\d+\.\d+(?![A-Za-z0-9_])/.test(inner)) {
        const { expr } = scaleLinearExprToInt(inner);
        outLines.push(`${addMatch[1]}${expr}${addMatch[3]}`);
        continue;
      }
    }

    const objMatch = line.match(/^(\s*)model\.(Minimize|Maximize)\((.+)\)\s*$/);
    if (objMatch) {
      const [, indent, senseFn, inner] = objMatch;
      const parsedQuad = parseQuadraticObjectiveForCpSat(inner);
      if (parsedQuad) {
        objScaleOverride = parsedQuad.scale;
        outLines.push(
          ...emitLinearizedCpSatObjectiveLines(
            senseFn as "Minimize" | "Maximize",
            parsedQuad,
            indent
          )
        );
        continue;
      }
    }

    if (objScaleOverride !== null && objScaleOverride !== 1) {
      const divMatch = line.match(/^(\s*obj_val\s*=\s*solver\.ObjectiveValue\(\)\s*\/\s*)1(?:\.0)?(\b.*)$/);
      if (divMatch) {
        outLines.push(`${divMatch[1]}${objScaleOverride.toFixed(1)}${divMatch[2]}`);
        continue;
      }
    }

    outLines.push(line);
  }

  return outLines.join("\n");
}

/** Synthesize deterministic Google OR-Tools CP-SAT script when none was persisted yet. */
export function buildFallbackOrtoolsCode(
  variables: OptimizationVariable[],
  mathModel: MathematicalModel | null | undefined
): string {
  if (!variables || variables.length === 0) return "";

  const lines: string[] = [
    "# ── Deterministic Google OR-Tools CP-SAT Classical Baseline ──",
    "import time",
    "from ortools.sat.python import cp_model",
    "",
    "def solve_classical_baseline():",
    "    t0 = time.perf_counter()",
    "    model = cp_model.CpModel()",
    "",
    "    # 1. Decision Variables",
  ];
  for (const v of variables) {
    if (v.varType === "BINARY") {
      lines.push(`    ${v.name} = model.NewBoolVar('${v.name}')`);
    } else {
      const lb = typeof v.lowerBound === "number" ? Math.round(v.lowerBound) : 0;
      const ub = typeof v.upperBound === "number" ? Math.round(v.upperBound) : 10000;
      lines.push(`    ${v.name} = model.NewIntVar(${lb}, ${ub}, '${v.name}')`);
    }
  }
  lines.push("");
  lines.push("    # 2. Hard Constraints");
  for (const c of mathModel?.constraints || []) {
    if (!c.leftExpr?.trim()) continue;
    const rawRhs = typeof c.rightVal === "number" ? c.rightVal : 0;
    const { expr: intLeft, rhs: intRhs } = scaleLinearExprToInt(c.leftExpr, rawRhs);
    const op = c.op === "==" ? "==" : c.op;
    lines.push(`    model.Add(${intLeft} ${op} ${intRhs})  # ${c.name}`);
  }
  lines.push("");
  lines.push("    # 3. Objective Function");
  const senseFn: "Minimize" | "Maximize" = mathModel?.objectiveSense === "Maximize" ? "Maximize" : "Minimize";
  const rawObj = mathModel?.objectiveExpr?.trim() ? mathModel.objectiveExpr : "0";
  const parsedQuad = parseQuadraticObjectiveForCpSat(rawObj);
  let objScale = 1;
  if (parsedQuad) {
    objScale = parsedQuad.scale;
    lines.push(...emitLinearizedCpSatObjectiveLines(senseFn, parsedQuad, "    "));
  } else {
    const scaled = scaleLinearExprToInt(rawObj);
    objScale = scaled.scale;
    lines.push(`    model.${senseFn}(${scaled.expr})`);
  }
  lines.push("");
  lines.push("    # 4. Execute CP-SAT Exact Branch-and-Cut Solver");
  lines.push("    solver = cp_model.CpSolver()");
  lines.push("    solver.parameters.max_time_in_seconds = 10.0");
  lines.push("    status = solver.Solve(model)");
  lines.push("    elapsed_ms = (time.perf_counter() - t0) * 1000.0");
  lines.push("    status_name = solver.StatusName(status)");
  lines.push(`    obj_val = solver.ObjectiveValue() / ${objScale.toFixed(1)} if status in (cp_model.OPTIMAL, cp_model.FEASIBLE) else None`);
  lines.push(`    all_vars = [${variables.map((v) => `("${v.name}", ${v.name})`).join(", ")}]`);
  lines.push("    selected = [name for name, v in all_vars if status in (cp_model.OPTIMAL, cp_model.FEASIBLE) and solver.Value(v) > 0]");
  lines.push("    print(f'Google OR-Tools CP-SAT Status : {status_name} ({elapsed_ms:.2f} ms)')");
  lines.push("    if obj_val is not None:");
  lines.push("        print(f'Exact Classical Objective     : {obj_val:.4f}')");
  lines.push("    print(f'Active Decisions ({len(selected)})       : {selected}')");
  lines.push("");
  lines.push("if __name__ == '__main__':");
  lines.push("    solve_classical_baseline()");
  return lines.join("\n");
}

/** Build an honest head-to-head (or single-solver) comparison verdict using QUBO Energy consistently. */
export function computeSolverComparison(args: {
  quantum: SolverComparisonSide;
  classical: SolverComparisonSide;
  totalCons: number;
  penaltyLambda: number;
  objectiveSense: string | null | undefined;
  objectiveExpr?: string | null;
}): SolverComparisonData {
  const { quantum, classical, totalCons, penaltyLambda, objectiveSense, objectiveExpr } = args;

  const qRan = quantum.status !== "NOT_RUN";
  const cRan = classical.status !== "NOT_RUN";
  const qFeasible = Boolean(qRan && quantum.feasible);
  const cFeasible = Boolean(cRan && classical.feasible);
  const qObj = quantum.objective_value;
  const qEnergy = quantum.energy;
  const cObj = classical.objective_value;
  const qSelected = quantum.selected_variables || [];
  const cSelected = classical.selected_variables || [];

  const qSet = new Set(qSelected);
  const cSet = new Set(cSelected);
  const unionSize = new Set([...qSelected, ...cSelected]).size;
  const interSize = [...qSet].filter((x) => cSet.has(x)).length;
  const overlapPct = unionSize > 0 ? Math.round((interSize / unionSize) * 1000) / 10 : 100;

  const isTrivialUnconstrained =
    totalCons === 0 &&
    qSelected.length === 0 &&
    cSelected.length === 0 &&
    (qObj === null || Math.abs(qObj) < 1e-6) &&
    (cObj === null || Math.abs(cObj) < 1e-6);

  let winner: "TIE" | "QUANTUM" | "CLASSICAL" | "NONE" = "NONE";
  let verdictBadge = "Infeasible Constraint Bounds Detected";
  let gapPct: number | null = null;
  let summaryText = "";

  const qEnergyStr = typeof qEnergy === "number" ? qEnergy.toFixed(2) : "—";

  const normalizedObjExpr = (objectiveExpr || "").trim();
  const isZeroObjective =
    objectiveExpr !== undefined &&
    ["", "0", "0.0", "(0)", "(0.0)", "-0", "-0.0"].includes(normalizedObjExpr);

  if (isTrivialUnconstrained) {
    winner = "NONE";
    verdictBadge = "Unconstrained Trivial Zero State — Constraints Missing";
    summaryText =
      "No constraints were compiled into this model (0/0 constraints). Minimizing an unconstrained objective trivially sets every decision variable to 0. Re-submit the problem in Copilot or add constraints in the Model tab.";
  } else if (isZeroObjective) {
    winner = "NONE";
    verdictBadge = "Objective Expression Missing (Constant 0)";
    summaryText =
      "The compiled mathematical model has a constant 0 objective expression, so any feasible variable assignment scores 0.0000. Inspect the Model tab or select Compile from Solve to re-extract the objective function.";
  } else if (qRan && !cRan) {
    if (qFeasible) {
      winner = "QUANTUM";
      verdictBadge = "D-Wave QUBO Feasible Solution Found";
      summaryText = `D-Wave Quantum Annealing (λ = ${penaltyLambda}) converged to a feasible ground state (Objective = ${qObj !== null ? qObj.toFixed(4) : "—"}, Energy = ${qEnergyStr}, ${quantum.constraints_satisfied}/${totalCons} constraints satisfied). Select "Run Google OR-Tools" or "Run Parallel" from Solve to verify against the classical baseline.`;
    } else {
      winner = "NONE";
      verdictBadge = "D-Wave QUBO Constraint Violation";
      summaryText = `D-Wave Quantum Annealing (Energy = ${qEnergyStr} at λ = ${penaltyLambda}) did not satisfy all hard constraints. Increase λ in the Code Editor or select "Compile" from the Solve menu.`;
    }
  } else if (cRan && !qRan) {
    if (cFeasible) {
      winner = "CLASSICAL";
      verdictBadge = "Google OR-Tools Optimal Solution Found";
      summaryText = `Google OR-Tools CP-SAT converged to status ${classical.status} (Objective = ${cObj !== null ? cObj.toFixed(4) : "—"}, ${classical.constraints_satisfied}/${totalCons} constraints satisfied). Select "Run D-Wave" or "Run Parallel" from Solve to benchmark against Quantum QUBO.`;
    } else {
      winner = "NONE";
      verdictBadge = "Infeasible Constraint Bounds Detected";
      summaryText = `Google OR-Tools CP-SAT returned ${classical.status}. The current constraint bounds cannot be simultaneously satisfied by the binary variables. Select "Compile" from the Solve menu or relax bounds in the Model tab.`;
    }
  } else if (qFeasible && cFeasible && qObj !== null && cObj !== null) {
    const diff = qObj - cObj;
    gapPct =
      Math.abs(cObj) > 1e-9
        ? Math.round((Math.abs(diff) / Math.abs(cObj)) * 10000) / 100
        : Math.abs(diff) < 1e-5
        ? 0
        : 100;
    if (Math.abs(diff) < 1e-5) {
      winner = "TIE";
      verdictBadge = "0.00% Optimality Gap — Global Optimum Verified";
      summaryText = `Both D-Wave Quantum Annealing (QUBO, λ = ${penaltyLambda}) and Google OR-Tools CP-SAT converged to the exact global optimum (Objective = ${qObj.toFixed(4)}, ${totalCons}/${totalCons} constraints satisfied).`;
    } else {
      const senseUpper = (objectiveSense || "Minimize").toUpperCase();
      const qBetter = senseUpper === "MAXIMIZE" ? diff > 0 : diff < 0;
      winner = qBetter ? "QUANTUM" : "CLASSICAL";
      verdictBadge = qBetter
        ? `Quantum Annealing Outperformed (${gapPct}% advantage)`
        : `Classical OR-Tools Optimal (${gapPct}% QUBO gap)`;
      summaryText = qBetter
        ? `D-Wave QUBO Annealing found a better feasible objective (${qObj.toFixed(4)}) than OR-Tools (${cObj.toFixed(4)}).`
        : `Google OR-Tools CP-SAT proved the exact global optimum (Objective = ${cObj.toFixed(4)}), while D-Wave QUBO converged to Objective = ${qObj.toFixed(4)} (gap = ${gapPct}% at λ = ${penaltyLambda}).`;
    }
  } else if (cFeasible && !qFeasible) {
    winner = "CLASSICAL";
    verdictBadge = "Classical OR-Tools Feasible (Increase QUBO Penalty λ)";
    summaryText = `Google OR-Tools CP-SAT found a feasible optimum (Objective = ${cObj !== null ? cObj.toFixed(4) : "—"}), whereas D-Wave QUBO returned elevated Hamiltonian energy (Energy = ${qEnergyStr}) at λ = ${penaltyLambda}. Increase λ in the Code Editor and select "Run Parallel" from the Solve menu.`;
  } else if (qFeasible && !cFeasible) {
    winner = "QUANTUM";
    verdictBadge = "Quantum QUBO Feasible";
    summaryText = `D-Wave QUBO Annealing satisfied all constraints (Objective = ${qObj !== null ? qObj.toFixed(4) : "—"}, Energy = ${qEnergyStr}), while OR-Tools returned ${classical.status}.`;
  } else {
    winner = "NONE";
    verdictBadge = "Infeasible Constraint Bounds Detected";
    summaryText = `Both D-Wave QUBO (Energy = ${qEnergyStr}) and Google OR-Tools CP-SAT (Status = ${classical.status}) report that the current constraint bounds cannot be simultaneously satisfied by the binary variables. Select "Compile" from the Solve menu to normalize constraint capacity weights or relax bounds in the Model tab.`;
  }

  return {
    winner,
    verdict_badge: verdictBadge,
    optimality_gap_pct: gapPct,
    decision_overlap_pct: overlapPct,
    exact_decision_match: overlapPct === 100 && qFeasible && cFeasible,
    summary: summaryText,
    quantum,
    classical,
  };
}

/**
 * 3-Color Semantic Status Standard (Option A — Strict Optimal Green):
 * - "optimal" (Green): Proven global optimum ONLY (OPTIMAL / 0.00% gap)
 * - "warning" (Amber/Yellow): Feasible (non-zero gap / heuristic) OR Non-Optimal / Suboptimal
 * - "error"   (Red/Rose): Error, Execution Failed, Model Invalid, Infeasible, Timeout
 * - "neutral" (Zinc): Pending / Not run
 */
export type SolutionStatusTone = "optimal" | "warning" | "error" | "neutral";

const ERROR_STATUS_RE = /ERROR|FAIL|INVALID|INFEASIBLE|TIMEOUT|ABORT|CRASH/i;

export function classifySolverSide(
  side: SolverComparisonSide | null | undefined,
  role: "quantum" | "classical",
  comp?: SolverComparisonData | null
): { tone: SolutionStatusTone; label: string } {
  if (!side || !side.status || side.status === "NOT_RUN") {
    return { tone: "neutral", label: "NOT RUN" };
  }
  const rawStatus = String(side.status).trim().toUpperCase();
  if (rawStatus.includes("INFEASIBLE")) {
    // Mathematical infeasibility is a legitimate solver verdict (warning), not an infrastructure crash
    return { tone: "warning", label: "INFEASIBLE" };
  }
  if (ERROR_STATUS_RE.test(rawStatus)) {
    const label = rawStatus.includes("EXECUTION_FAILED")
      ? "EXECUTION FAILED"
      : rawStatus.includes("TIMEOUT")
      ? "TIMEOUT"
      : "ERROR";
    return { tone: "error", label };
  }

  if (role === "classical") {
    if (rawStatus === "OPTIMAL" && side.feasible !== false) {
      return { tone: "optimal", label: "OPTIMAL" };
    }
    if (side.feasible === true || rawStatus === "FEASIBLE") {
      return { tone: "warning", label: "FEASIBLE" };
    }
    return { tone: "warning", label: "NON-OPTIMAL" };
  }

  // Quantum / Simulated Annealing side
  if (side.feasible === true) {
    const classicalOptimal =
      comp?.classical?.status?.toUpperCase() === "OPTIMAL" && comp?.classical?.feasible === true;
    const gapZero =
      comp?.optimality_gap_pct !== null &&
      comp?.optimality_gap_pct !== undefined &&
      Math.abs(comp.optimality_gap_pct) <= 0.01;
    if (rawStatus === "OPTIMAL" || (classicalOptimal && gapZero)) {
      return { tone: "optimal", label: "OPTIMAL" };
    }
    return { tone: "warning", label: "FEASIBLE" };
  }

  return { tone: "warning", label: "NON-OPTIMAL" };
}

export function classifyOverallExecution(
  exec: {
    feasible?: boolean | null;
    energy?: number | null;
    objectiveValue?: number | null;
    solution?: Record<string, number>;
    selectedVariables?: string[];
    selected_variables?: string[];
    numReads?: number | null;
    num_reads?: number | null;
    solverComparison?: SolverComparisonData | null;
    solver_comparison?: SolverComparisonData | null;
  } | null | undefined
): { tone: SolutionStatusTone; label: string } {
  if (!exec) return { tone: "neutral", label: "Pending" };
  const comp = exec.solverComparison ?? exec.solver_comparison ?? null;
  const numReads = exec.numReads ?? exec.num_reads ?? null;
  const sel = exec.selectedVariables ?? exec.selected_variables ?? [];
  const sol = exec.solution ?? {};
  const hasReal =
    (typeof numReads === "number" && numReads > 0) ||
    comp != null ||
    sel.length > 0 ||
    Object.keys(sol).length > 0;
  if (!hasReal) return { tone: "neutral", label: "Pending" };

  if (comp) {
    const qClass = classifySolverSide(comp.quantum, "quantum", comp);
    const cClass = classifySolverSide(comp.classical, "classical", comp);
    const qRan = qClass.tone !== "neutral";
    const cRan = cClass.tone !== "neutral";

    // Infeasible model verdict (amber warning, not red execution crash)
    if (
      (qRan || cRan) &&
      (qClass.label === "INFEASIBLE" || cClass.label === "INFEASIBLE") &&
      qClass.tone !== "error" &&
      cClass.tone !== "error"
    ) {
      return { tone: "warning", label: "Infeasible constraint bounds detected" };
    }

    // Hard error if every solver that ran errored/failed
    if ((qRan || cRan) && (!qRan || qClass.tone === "error") && (!cRan || cClass.tone === "error")) {
      const errLabel =
        qClass.label === "EXECUTION FAILED" || cClass.label === "EXECUTION FAILED"
          ? "Execution failed"
          : "Solver error";
      return { tone: "error", label: errLabel };
    }

    // Strict Optimal Green:
    // - Both ran: Green only if BOTH reached optimal (0.00% gap)
    // - Only classical ran: Green if classical is OPTIMAL
    // - Only quantum ran: Green only if quantum is explicitly OPTIMAL
    if (qRan && cRan) {
      if (qClass.tone === "optimal" && cClass.tone === "optimal") {
        return { tone: "optimal", label: "Optimal solution verified" };
      }
      if (qClass.tone === "error" || cClass.tone === "error") {
        return { tone: "error", label: "Partial execution error" };
      }
      if (comp.quantum.feasible || comp.classical.feasible) {
        return { tone: "warning", label: "Feasible solution (non-optimal QUBO gap)" };
      }
      return { tone: "warning", label: "Non-optimal or boundary violation" };
    }

    const single = qRan ? qClass : cClass;
    if (single.tone === "optimal") return { tone: "optimal", label: "Optimal solution found" };
    if (single.tone === "error") return { tone: "error", label: single.label === "EXECUTION FAILED" ? "Execution failed" : "Solver error" };
    return {
      tone: "warning",
      label: single.label === "FEASIBLE" ? "Feasible solution (unverified optimality)" : "Non-optimal or boundary violation",
    };
  }

  return exec.feasible
    ? { tone: "warning", label: "Feasible solution" }
    : { tone: "warning", label: "Non-optimal or boundary violation" };
}

export function statusToneBadgeClass(tone: SolutionStatusTone, isDark: boolean = true): string {
  if (tone === "optimal") {
    return isDark
      ? "bg-emerald-500/12 text-emerald-300 border-emerald-500/30"
      : "bg-emerald-50 text-emerald-800 border-emerald-200";
  }
  if (tone === "warning") {
    return isDark
      ? "bg-amber-500/12 text-amber-300 border-amber-500/30"
      : "bg-amber-50 text-amber-800 border-amber-200";
  }
  if (tone === "error") {
    return isDark
      ? "bg-rose-500/12 text-rose-300 border-rose-500/30"
      : "bg-rose-50 text-rose-800 border-rose-200";
  }
  return isDark
    ? "bg-white/[0.04] text-zinc-400 border-white/[0.1]"
    : "bg-slate-100 text-slate-600 border-slate-200";
}

export function statusToneTextClass(tone: SolutionStatusTone, isDark: boolean = true): string {
  if (tone === "optimal") return isDark ? "text-emerald-400" : "text-emerald-700";
  if (tone === "warning") return isDark ? "text-amber-400" : "text-amber-700";
  if (tone === "error") return isDark ? "text-rose-400" : "text-rose-700";
  return isDark ? "text-zinc-500" : "text-slate-600";
}

/** Safely evaluate a linear or quadratic algebraic expression against a variable assignment map. */
export function evaluateAlgebraicExpression(
  expr: string,
  solution: Record<string, number>
): number | null {
  if (!expr || !expr.trim()) return null;
  const s = expr.trim();
  const terms: Array<{ sign: number; body: string }> = [];
  let depth = 0;
  let cur = "";
  let curSign = 1;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") {
      depth++;
      cur += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (depth === 0 && (ch === "+" || ch === "-")) {
      const trimmed = cur.trim();
      if (trimmed) {
        terms.push({ sign: curSign, body: trimmed });
        cur = "";
        curSign = ch === "-" ? -1 : 1;
      } else if (ch === "-") {
        curSign *= -1;
      }
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) {
    terms.push({ sign: curSign, body: cur.trim() });
  }
  if (terms.length === 0) return null;

  let total = 0;
  for (const t of terms) {
    let sign = t.sign;
    let body = t.body.trim();
    let changed = true;
    while (changed) {
      changed = false;
      if (body.startsWith("+")) {
        body = body.slice(1).trim();
        changed = true;
      } else if (body.startsWith("-")) {
        sign *= -1;
        body = body.slice(1).trim();
        changed = true;
      } else if (body.startsWith("(") && body.endsWith(")")) {
        let d = 0;
        let wrapsAll = true;
        for (let i = 0; i < body.length - 1; i++) {
          if (body[i] === "(") d++;
          else if (body[i] === ")") d--;
          if (d === 0) {
            wrapsAll = false;
            break;
          }
        }
        if (wrapsAll) {
          body = body.slice(1, -1).trim();
          changed = true;
        }
      }
    }

    const factors = body.split("*").map((f) => f.trim()).filter(Boolean);
    if (factors.length === 0) return null;

    let termVal = sign;
    for (let f of factors) {
      while (f.startsWith("(") && f.endsWith(")")) {
        f = f.slice(1, -1).trim();
      }
      if (/^[+-]?\d+(?:\.\d+)?$/.test(f)) {
        termVal *= parseFloat(f);
      } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(f)) {
        const val = solution[f];
        termVal *= typeof val === "number" && Number.isFinite(val) ? val : 0;
      } else if (/^-[A-Za-z_][A-Za-z0-9_]*$/.test(f)) {
        const val = solution[f.slice(1)];
        termVal *= -(typeof val === "number" && Number.isFinite(val) ? val : 0);
      } else {
        return null;
      }
    }
    total += termVal;
  }

  return Math.round(total * 10000) / 10000;
}

/**
 * Evaluate every constraint against an executed solution map so the Feasibility & Presolve tab
 * shows live Evaluated LHS, Slack, and Satisfied/Violated status immediately after solver execution.
 */
export function evaluateConstraintsForSolution(
  constraints: OptimizationConstraint[],
  existingFeasibility: FeasibilityCheckResult[],
  solution: Record<string, number>
): { results: FeasibilityCheckResult[]; satisfiedCount: number } {
  const existingByName = new Map<string, FeasibilityCheckResult>();
  for (const f of existingFeasibility || []) {
    existingByName.set(f.name, f);
  }

  const baseList: FeasibilityCheckResult[] =
    constraints && constraints.length > 0
      ? constraints.map((c) => {
          const prev = existingByName.get(c.name);
          return {
            name: c.name,
            lhsFormula: c.leftExpr || prev?.lhsFormula || "",
            op: c.op,
            rhs: c.rightVal ?? prev?.rhs ?? null,
            computedLhs: null,
            satisfied: null,
            slack: null,
            slackBits: prev?.slackBits ?? null,
          };
        })
      : (existingFeasibility || []).map((f) => ({ ...f }));

  let satisfiedCount = 0;
  const results = baseList.map((row) => {
    const lhs = evaluateAlgebraicExpression(row.lhsFormula, solution);
    if (lhs === null || row.rhs === null) {
      return row;
    }
    const rhs = row.rhs;
    let satisfied = false;
    let slack = 0;
    if (row.op === "<=") {
      satisfied = lhs <= rhs + 1e-4;
      slack = Math.round((rhs - lhs) * 10000) / 10000;
    } else if (row.op === ">=") {
      satisfied = lhs >= rhs - 1e-4;
      slack = Math.round((lhs - rhs) * 10000) / 10000;
    } else {
      satisfied = Math.abs(lhs - rhs) <= 1e-4;
      slack = Math.round(Math.abs(lhs - rhs) * 10000) / 10000;
    }
    if (satisfied) satisfiedCount++;
    return {
      ...row,
      computedLhs: lhs,
      satisfied,
      slack,
    };
  });

  return { results, satisfiedCount };
}

/**
 * Pure deterministic client-side QUBO -> Ising SpinOperator NVIDIA CUDA-Q (QAOA) code generator.
 * Used when a saved workspace has a compiled `qMatrix` but predates backend `cudaq_code` generation.
 */
export function buildFallbackCudaqCode(
  qMatrix: QMatrixData | null | undefined,
  variables: OptimizationVariable[],
  penaltyLambda?: number
): string {
  if (!qMatrix || !qMatrix.entries || qMatrix.entries.length === 0) return "";
  const names =
    qMatrix.variables && qMatrix.variables.length > 0
      ? qMatrix.variables.map((v) => v.name)
      : variables.map((v) => v.name);
  const nQubits = names.length;
  if (nQubits === 0) return "";

  // Combine symmetric pairs into upper-triangular QUBO entries
  const upper = new Map<string, number>();
  for (const e of qMatrix.entries) {
    if (!Number.isFinite(e.value) || Math.abs(e.value) < 1e-12) continue;
    const i = Math.min(e.i, e.j);
    const j = Math.max(e.i, e.j);
    const key = `${i}:${j}`;
    upper.set(key, (upper.get(key) ?? 0) + e.value);
  }

  // Exact QUBO -> Ising conversion via x_i = (1 - Z_i) / 2
  const hMap = new Map<number, number>();
  const jMap = new Map<string, number>();
  let isingOffset = typeof qMatrix.offset === "number" && Number.isFinite(qMatrix.offset) ? qMatrix.offset : 0;

  for (const [key, q] of upper.entries()) {
    if (Math.abs(q) < 1e-12) continue;
    const [iStr, jStr] = key.split(":");
    const i = parseInt(iStr, 10);
    const j = parseInt(jStr, 10);
    if (i === j) {
      isingOffset += q * 0.5;
      hMap.set(i, (hMap.get(i) ?? 0) - q * 0.5);
    } else {
      isingOffset += q * 0.25;
      hMap.set(i, (hMap.get(i) ?? 0) - q * 0.25);
      hMap.set(j, (hMap.get(j) ?? 0) - q * 0.25);
      jMap.set(key, (jMap.get(key) ?? 0) + q * 0.25);
    }
  }

  const hEntries = Array.from(hMap.entries())
    .filter(([, v]) => Math.abs(v) > 1e-10)
    .sort((a, b) => a[0] - b[0]);
  const jEntries = Array.from(jMap.entries())
    .filter(([, v]) => Math.abs(v) > 1e-10)
    .map(([k, v]) => {
      const [u, w] = k.split(":").map((x) => parseInt(x, 10));
      return { u, v: w, c: v };
    })
    .sort((a, b) => (a.u !== b.u ? a.u - b.u : a.v - b.v));

  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const targetNote =
    nQubits <= 20
      ? "Runnable on CPU (qpp-cpu) or NVIDIA GPU (nvidia)"
      : nQubits <= 30
      ? "Requires NVIDIA GPU statevector (nvidia) or tensornet"
      : "Exceeds single-GPU statevector memory — target tensornet / HPC / physical gate QPU";
  const lam = qMatrix.penaltyWeight ?? penaltyLambda;
  const lamNote = lam != null ? ` (QUBO penalty λ = ${lam})` : "";

  return [
    `# ── NVIDIA CUDA-Q Gate-Based QAOA Solver${lamNote} ──`,
    `# Qubits: ${nQubits}  |  Linear Z terms: ${hEntries.length}  |  ZZ couplings: ${jEntries.length}`,
    `# Hardware fit: ${targetNote}`,
    `# Install on Linux / NVIDIA GPU: pip install cudaq scipy numpy`,
    `import time`,
    `import numpy as np`,
    `from scipy.optimize import minimize`,
    `import cudaq`,
    `from cudaq import spin`,
    ``,
    `variable_map = [${names.map((n) => `'${n}'`).join(", ")}]`,
    `n_qubits = ${nQubits}`,
    `n_layers = 2`,
    `shots_count = 2000`,
    ``,
    `# Exact Ising Hamiltonian from QUBO via x_i = (1 - Z_i) / 2`,
    `ising_offset = ${round6(isingOffset)}`,
    `h_indices = [${hEntries.map(([i]) => i).join(", ")}]`,
    `h_coeffs = [${hEntries.map(([, c]) => round6(c)).join(", ")}]`,
    `j_u = [${jEntries.map((e) => e.u).join(", ")}]`,
    `j_v = [${jEntries.map((e) => e.v).join(", ")}]`,
    `j_coeffs = [${jEntries.map((e) => round6(e.c)).join(", ")}]`,
    ``,
    `def select_target():`,
    `    if cudaq.num_available_gpus() > 0:`,
    `        cudaq.set_target('nvidia')`,
    `        return 'nvidia'`,
    `    cudaq.set_target('qpp-cpu')`,
    `    return 'qpp-cpu'`,
    ``,
    `def build_hamiltonian():`,
    `    H = ising_offset * spin.i(0)`,
    `    for i, c in zip(h_indices, h_coeffs):`,
    `        H += c * spin.z(i)`,
    `    for u, v, c in zip(j_u, j_v, j_coeffs):`,
    `        H += c * spin.z(u) * spin.z(v)`,
    `    return H`,
    ``,
    `def eval_bitstring_energy(bitstring: str) -> float:`,
    `    z = [1.0 - 2.0 * int(b) for b in bitstring]`,
    `    e = ising_offset`,
    `    for i, c in zip(h_indices, h_coeffs):`,
    `        e += c * z[i]`,
    `    for u, v, c in zip(j_u, j_v, j_coeffs):`,
    `        e += c * z[u] * z[v]`,
    `    return e`,
    ``,
    `@cudaq.kernel`,
    `def qaoa_circuit(qubit_count: int, layer_count: int, thetas: list[float], h_idx: list[int], h_val: list[float], ju: list[int], jv: list[int], j_val: list[float]):`,
    `    q = cudaq.qvector(qubit_count)`,
    `    h(q)`,
    `    for layer in range(layer_count):`,
    `        gamma = thetas[layer]`,
    `        beta = thetas[layer_count + layer]`,
    `        for k in range(len(h_idx)):`,
    `            rz(2.0 * gamma * h_val[k], q[h_idx[k]])`,
    `        for k in range(len(ju)):`,
    `            x.ctrl(q[ju[k]], q[jv[k]])`,
    `            rz(2.0 * gamma * j_val[k], q[jv[k]])`,
    `            x.ctrl(q[ju[k]], q[jv[k]])`,
    `        for i in range(qubit_count):`,
    `            rx(2.0 * beta, q[i])`,
    ``,
    `def solve_cudaq_qaoa():`,
    `    t0 = time.perf_counter()`,
    `    target = select_target()`,
    `    if target == 'qpp-cpu' and n_qubits > 20:`,
    `        print(f'[CUDA-Q] Warning: {n_qubits} qubits exceeds CPU statevector limit (20). Run on an NVIDIA GPU target.')`,
    `    H = build_hamiltonian()`,
    `    init_params = [0.25] * (2 * n_layers)`,
    `    cost = lambda p: cudaq.observe(qaoa_circuit, H, n_qubits, n_layers, list(p), h_indices, h_coeffs, j_u, j_v, j_coeffs).expectation()`,
    `    opt = minimize(cost, init_params, method='COBYLA', options={'maxiter': 80})`,
    `    counts = cudaq.sample(qaoa_circuit, n_qubits, n_layers, list(opt.x), h_indices, h_coeffs, j_u, j_v, j_coeffs, shots_count=shots_count)`,
    `    best_bs = min(counts, key=eval_bitstring_energy)`,
    `    best_energy = eval_bitstring_energy(best_bs)`,
    `    elapsed_ms = (time.perf_counter() - t0) * 1000.0`,
    `    selected = [variable_map[i] for i, b in enumerate(best_bs) if b == '1']`,
    `    print(f'NVIDIA CUDA-Q Target : {target} ({elapsed_ms:.1f} ms)')`,
    `    print(f'QAOA Best Energy     : {best_energy:.4f}')`,
    `    print(f'Selected Variables   : {selected}')`,
    ``,
    `if __name__ == '__main__':`,
    `    solve_cudaq_qaoa()`,
  ].join("\n");
}
