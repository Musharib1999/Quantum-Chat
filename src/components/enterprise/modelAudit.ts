import type {
  MathematicalModel,
  OptimizationConstraint,
  OptimizationVariable,
  ModelAuditFlag,
} from "./types";

export interface AuditLine {
  kind: "objective" | "variables" | "constraint";
  text: string;
  structuralText?: string;
  raw?: string;
  count?: number;
  custom?: boolean;
  warning?: boolean;
}

export interface DataFidelityCheck {
  id: string;
  label: string;
  matched: number;
  total: number;
  status: "match" | "mismatch" | "partial";
  mismatches: string[];
}

export interface DataFidelityReport {
  checks: DataFidelityCheck[];
  allMatched: boolean;
  mismatchCount: number;
}

export interface ComputedModelAudit {
  promptText: string;
  lines: AuditLine[];
  flags: ModelAuditFlag[];
  fidelity: DataFidelityReport | null;
  confirmedAt: number | null;
  promptHash: string;
  modelHash: string;
}

export interface ParsedLinearTerm {
  coeff: number;
  varName: string;
}

export interface ParsedQuadraticTerm {
  coeff: number;
  varA: string;
  varB: string;
}

export interface ParsedObjectiveParts {
  linear: ParsedLinearTerm[];
  quadratic: ParsedQuadraticTerm[];
  unparsedCount: number;
}

export interface ResolvedLabels {
  rowNoun: string;
  colNoun: string;
  rowLabels: string[];
  colLabels: string[];
  itemNoun: string;
  itemLabels: string[];
  unitPrefix: string;
  unitSuffix: string;
}

/** Fast deterministic FNV-1a 32-bit hex hash (pure, synchronous, no Node/WebCrypto dependency). */
function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function hashPrompt(promptText: string): string {
  return fnv1aHex((promptText || "").trim().replace(/\s+/g, " "));
}

export function hashModel(
  model: MathematicalModel,
  variables: OptimizationVariable[]
): string {
  const payload = JSON.stringify({
    sense: model?.objectiveSense ?? null,
    obj: (model?.objectiveExpr || "").trim().replace(/\s+/g, " "),
    constraints: (model?.constraints || []).map((c) => ({
      name: (c.name || "").trim(),
      left: (c.leftExpr || "").trim().replace(/\s+/g, " "),
      op: c.op,
      right: c.rightVal ?? null,
    })),
    vars: (variables || []).map((v) => ({
      n: v.name,
      t: v.varType,
      lb: v.lowerBound ?? null,
      ub: v.upperBound ?? null,
    })),
  });
  return fnv1aHex(payload);
}

/** Split an algebraic sum into signed raw term strings without breaking scientific notation. */
function splitSignedTerms(expr: string): string[] {
  const normalized = (expr || "").replace(/\s+/g, "");
  if (!normalized) return [];
  const rawTerms: string[] = [];
  let buf = "";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    const prev = i > 0 ? normalized[i - 1] : "";
    if ((ch === "+" || ch === "-") && i > 0 && prev !== "e" && prev !== "E" && prev !== "*") {
      if (buf) rawTerms.push(buf);
      buf = ch;
    } else {
      buf += ch;
    }
  }
  if (buf) rawTerms.push(buf);
  return rawTerms;
}

/**
 * Parse a linear expression like `12*x_0_0 + 7*x_0_1 - 3*x_2 + x_3` into terms.
 * Returns null if the expression contains quadratic terms (`var*var`, `^`, `**`) or
 * cannot be safely decomposed as a pure linear sum.
 */
export function parseLinearTerms(expr: string): ParsedLinearTerm[] | null {
  const cleaned = (expr || "").trim();
  if (!cleaned) return null;
  if (cleaned.includes("^") || cleaned.includes("**") || cleaned.includes("(") || cleaned.includes(")")) {
    return null;
  }

  const rawTerms = splitSignedTerms(cleaned);
  if (rawTerms.length === 0) return null;

  const terms: ParsedLinearTerm[] = [];
  for (const raw of rawTerms) {
    const parts = raw.split("*");
    if (parts.length > 2) return null;

    if (parts.length === 2) {
      const [a, b] = parts;
      const aNum = Number(a);
      const bNum = Number(b);
      const aIsNum = a !== "" && Number.isFinite(aNum);
      const bIsNum = b !== "" && Number.isFinite(bNum);
      if (aIsNum && !bIsNum && /^[A-Za-z_][A-Za-z0-9_]*$/.test(b)) {
        terms.push({ coeff: aNum, varName: b });
      } else if (bIsNum && !aIsNum && /^[+-]?[A-Za-z_][A-Za-z0-9_]*$/.test(a)) {
        const sign = a.startsWith("-") ? -1 : 1;
        terms.push({ coeff: sign * bNum, varName: a.replace(/^[+-]/, "") });
      } else {
        return null;
      }
    } else {
      const m = raw.match(/^([+-]?)(\d+(?:\.\d+)?)?([A-Za-z_][A-Za-z0-9_]*)$/);
      if (!m) return null;
      const sign = m[1] === "-" ? -1 : 1;
      const mag = m[2] ? parseFloat(m[2]) : 1;
      terms.push({ coeff: sign * mag, varName: m[3] });
    }
  }

  return terms.length > 0 ? terms : null;
}

/**
 * Parse a polynomial objective (up to degree 2) into linear and quadratic terms.
 * Handles forms like `36*crew_0_0 + 18*crew_0_0*crew_2_0 + crew_1_1*crew_3_1 - 5*x_0`.
 */
export function parseObjectiveParts(expr: string): ParsedObjectiveParts {
  const linear: ParsedLinearTerm[] = [];
  const quadratic: ParsedQuadraticTerm[] = [];
  let unparsedCount = 0;

  const cleaned = (expr || "").trim();
  if (!cleaned) return { linear, quadratic, unparsedCount };

  const rawTerms = splitSignedTerms(cleaned);
  for (const raw of rawTerms) {
    const cleanRaw = raw.replace(/[()]/g, "");
    const parts = cleanRaw.split("*").filter(Boolean);
    if (parts.length === 0) continue;

    let coeff = 1;
    const vars: string[] = [];
    let valid = true;

    for (let idx = 0; idx < parts.length; idx++) {
      const p = parts[idx];
      const numVal = Number(p);
      if (p !== "" && Number.isFinite(numVal)) {
        coeff *= numVal;
        continue;
      }
      const m = p.match(/^([+-]?)(\d+(?:\.\d+)?)?([A-Za-z_][A-Za-z0-9_]*)$/);
      if (m) {
        if (m[1] === "-") coeff *= -1;
        if (m[2]) coeff *= parseFloat(m[2]);
        vars.push(m[3]);
      } else {
        valid = false;
        break;
      }
    }

    if (!valid || vars.length === 0 || vars.length > 2) {
      // Ignore pure constants (e.g. "+ 0.0") without flagging unparsed
      if (valid && vars.length === 0) continue;
      unparsedCount++;
      continue;
    }

    if (vars.length === 1) {
      linear.push({ coeff, varName: vars[0] });
    } else {
      quadratic.push({ coeff, varA: vars[0], varB: vars[1] });
    }
  }

  return { linear, quadratic, unparsedCount };
}

function formatNum(n: number): string {
  if (Number.isInteger(n)) return n.toLocaleString();
  const fixed = Number(n.toFixed(4));
  return fixed.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function formatWithUnits(n: number, labels: ResolvedLabels): string {
  const numStr = formatNum(n);
  if (!labels.unitPrefix && !labels.unitSuffix) return numStr;
  return `${labels.unitPrefix}${numStr}${labels.unitSuffix}`;
}

function opToWords(op: OptimizationConstraint["op"]): string {
  if (op === "<=") return "at most";
  if (op === ">=") return "at least";
  return "exactly";
}

function pluralize(noun: string, count: number): string {
  if (count === 1) return noun;
  if (noun.endsWith("s")) return noun;
  if (noun.endsWith("y") && !/[aeiou]y$/i.test(noun)) return noun.slice(0, -1) + "ies";
  return noun + "s";
}

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function cleanConstraintLabel(name: string): string | null {
  const trimmed = (name || "").trim();
  if (!trimmed) return null;
  if (/^(constraint|c|con|eq|ineq)[_\s-]?\d+$/i.test(trimmed)) return null;
  return trimmed.replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

interface Indexed2D {
  prefix: string;
  i: number;
  j: number;
}

function parse2DVar(name: string): Indexed2D | null {
  const m = name.match(/^([A-Za-z][A-Za-z0-9]*)_(\d+)_(\d+)$/);
  if (!m) return null;
  return { prefix: m[1], i: parseInt(m[2], 10), j: parseInt(m[3], 10) };
}

function parse1DVar(name: string): { prefix: string; idx: number } | null {
  const m = name.match(/^([A-Za-z][A-Za-z0-9]*)_(\d+)$/);
  if (!m) return null;
  return { prefix: m[1], idx: parseInt(m[2], 10) };
}

function get2DDims(variables: OptimizationVariable[]): {
  prefix: string;
  rowCount: number;
  colCount: number;
} | null {
  if (!variables || variables.length === 0) return null;
  const parsed = variables.map((v) => parse2DVar(v.name));
  if (!parsed.every((p) => p !== null)) return null;
  const prefixes = new Set(parsed.map((p) => p!.prefix));
  if (prefixes.size !== 1) return null;
  const rows = new Set(parsed.map((p) => p!.i));
  const cols = new Set(parsed.map((p) => p!.j));
  return {
    prefix: Array.from(prefixes)[0],
    rowCount: rows.size,
    colCount: cols.size,
  };
}

/**
 * Resolve domain entity labels and axis nouns deterministically from:
 *   1) compiled spec (`variable_registry.labels`) & `variables[].description`
 *   2) parenthesized entity lists & axis nouns in the user's prompt
 *   3) generic fallback (`row` / `column` / `decision`) — never invents names.
 */
export function resolveLabels(
  promptText: string,
  variables: OptimizationVariable[],
  spec?: Record<string, any> | null
): ResolvedLabels {
  const prompt = (promptText || "").trim();
  const dims2D = get2DDims(variables);
  const rowCount = dims2D?.rowCount ?? 0;
  const colCount = dims2D?.colCount ?? 0;

  let rowNoun = "row";
  let colNoun = "column";
  let itemNoun = "decision";
  let rowLabels: string[] = [];
  let colLabels: string[] = [];
  let itemLabels: string[] = [];

  // 1. Infer row noun from variable prefix when descriptive (e.g. crew_i_j -> crew)
  const genericPrefixes = new Set(["x", "y", "z", "v", "var", "u", "w", "b", "sel", "assign"]);
  if (dims2D && !genericPrefixes.has(dims2D.prefix.toLowerCase())) {
    rowNoun = dims2D.prefix.toLowerCase().replace(/s$/, "");
  }

  // 2. Pull labels from spec.variable_registry if present
  const registry: any[] = Array.isArray(spec?.variable_registry) ? spec!.variable_registry : [];
  for (const reg of registry) {
    if (Array.isArray(reg?.labels) && reg.labels.length > 0) {
      const strLabels = reg.labels.map((x: any) => String(x).trim()).filter(Boolean);
      if (dims2D && strLabels.length === rowCount && rowLabels.length === 0) {
        rowLabels = strLabels;
      } else if (!dims2D && strLabels.length === variables.length && itemLabels.length === 0) {
        itemLabels = strLabels;
      }
    }
    if (Array.isArray(reg?.row_labels) && reg.row_labels.length === rowCount) {
      rowLabels = reg.row_labels.map((x: any) => String(x).trim()).filter(Boolean);
    }
    if (Array.isArray(reg?.col_labels) && reg.col_labels.length === colCount) {
      colLabels = reg.col_labels.map((x: any) => String(x).trim()).filter(Boolean);
    }
  }

  // 3. Pull labels from variables[].description (populated by enterprise_payload._registry_label)
  if (dims2D && rowLabels.length === 0) {
    const byRow = new Map<number, string>();
    for (const v of variables) {
      const p = parse2DVar(v.name);
      if (p && v.description && !byRow.has(p.i)) {
        const cleaned = v.description.replace(/\s*\[.*\]\s*$/, "").trim();
        if (cleaned) byRow.set(p.i, cleaned);
      }
    }
    if (byRow.size === rowCount) {
      rowLabels = Array.from({ length: rowCount }, (_, i) => byRow.get(i) || `${capitalize(rowNoun)} ${i}`);
    }
  }

  // 4. Parse parenthesized entity lists from prompt matching rowCount / colCount / varCount
  if (prompt) {
    const parenRegex = /\(([^()]{4,240})\)/g;
    let pm: RegExpExecArray | null;
    while ((pm = parenRegex.exec(prompt)) !== null) {
      const inside = pm[1];
      // Skip penalty pairs like "(Concrete + Electrical: +18)" or unit tags like "($k)"
      if (inside.includes(":") || inside.includes("+") || inside.includes("=") || !inside.includes(",")) {
        continue;
      }
      const items = inside
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s.length <= 40 && !/^\d+(\.\d+)?$/.test(s));
      if (items.length < 2) continue;

      if (dims2D && items.length === rowCount && rowLabels.length === 0) {
        rowLabels = items;
      } else if (dims2D && items.length === colCount && colLabels.length === 0) {
        colLabels = items;
      } else if (!dims2D && items.length === variables.length && itemLabels.length === 0) {
        itemLabels = items;
      }
    }

    // 5. Infer row/col nouns from prompt phrasing (e.g. "assign 6 trade crews ... to 4 floor shift windows")
    const knownNouns = [
      "crew",
      "worker",
      "employee",
      "nurse",
      "shift",
      "task",
      "job",
      "flight",
      "machine",
      "generator",
      "period",
      "slot",
      "window",
      "site",
      "warehouse",
      "facility",
      "truck",
      "vehicle",
      "route",
      "server",
      "project",
      "bid",
      "asset",
      "item",
      "bin",
      "container",
      "gate",
      "station",
    ];

    const findEarliestNoun = (phrase: string, exclude?: string): string | null => {
      let bestNoun: string | null = null;
      let bestPos = Infinity;
      for (const n of knownNouns) {
        if (exclude && n === exclude) continue;
        const m = phrase.match(new RegExp(`\\b${n}s?\\b`, "i"));
        if (m && m.index !== undefined && m.index < bestPos) {
          bestPos = m.index;
          bestNoun = n;
        }
      }
      return bestNoun;
    };

    if (dims2D) {
      if (rowNoun === "row") {
        const rowMatch = prompt.match(
          new RegExp(`\\b(?:assign|schedule|roster|allocate|dispatch|match)\\s+${rowCount}\\s+([A-Za-z][A-Za-z\\s-]{1,35})`, "i")
        );
        if (rowMatch) {
          const found = findEarliestNoun(rowMatch[1].toLowerCase());
          if (found) rowNoun = found;
        }
      }

      // Look for "to <colCount> ... <noun>" or "across <colCount> ... <noun>"
      const colMatch = prompt.match(
        new RegExp(`\\b(?:to|across|into|over)\\s+${colCount}\\s+([A-Za-z][A-Za-z\\s-]{1,35})`, "i")
      );
      if (colMatch) {
        const found = findEarliestNoun(colMatch[1].toLowerCase(), rowNoun !== "row" ? rowNoun : undefined);
        if (found) colNoun = found;
      }
    }
  }

  // Generate clean numbered column labels if we resolved a colNoun (e.g. "Shift 1..4")
  if (dims2D && colLabels.length === 0 && colNoun !== "column") {
    colLabels = Array.from({ length: colCount }, (_, j) => `${capitalize(colNoun)} ${j + 1}`);
  }
  if (dims2D && rowLabels.length === 0 && rowNoun !== "row") {
    rowLabels = Array.from({ length: rowCount }, (_, i) => `${capitalize(rowNoun)} ${i}`);
  }

  // 6. Currency / scale unit hints (e.g. "($k)", "($M)", "$")
  let unitPrefix = "";
  let unitSuffix = "";
  if (/\(\s*\$k\s*\)|\$k\b/i.test(prompt)) {
    unitPrefix = "$";
    unitSuffix = "k";
  } else if (/\(\s*\$m\s*\)|\$m\b/i.test(prompt)) {
    unitPrefix = "$";
    unitSuffix = "M";
  } else if (/\$\s*\d/.test(prompt)) {
    unitPrefix = "$";
  }

  return {
    rowNoun,
    colNoun,
    rowLabels,
    colLabels,
    itemNoun,
    itemLabels,
    unitPrefix,
    unitSuffix,
  };
}

function rowName(i: number, labels: ResolvedLabels): string {
  return labels.rowLabels[i] || `${capitalize(labels.rowNoun)} ${i}`;
}

function colName(j: number, labels: ResolvedLabels): string {
  return labels.colLabels[j] || `${capitalize(labels.colNoun)} ${j + 1}`;
}

function describeObjective(
  model: MathematicalModel,
  variables: OptimizationVariable[],
  labels: ResolvedLabels
): AuditLine[] {
  const sense = model?.objectiveSense;
  const expr = (model?.objectiveExpr || "").trim();
  if (!sense || !expr) {
    return [
      {
        kind: "objective",
        text: "Objective not extracted — verify before solving",
        warning: true,
      },
    ];
  }

  const parts = parseObjectiveParts(expr);
  const totalParsed = parts.linear.length + parts.quadratic.length;

  // Pure linear objective
  if (parts.quadratic.length === 0 && parts.linear.length > 0 && parts.unparsedCount === 0) {
    const coeffs = parts.linear.map((t) => t.coeff);
    const allOnes = coeffs.every((c) => Math.abs(c - 1) < 1e-9);
    const allNegOnes = coeffs.every((c) => Math.abs(c + 1) < 1e-9);
    const structural = `${sense} linear objective (${parts.linear.length} terms)`;

    if (allOnes) {
      return [
        {
          kind: "objective",
          text: `${sense} total count of selected ${pluralize(labels.itemNoun, 2)} (${parts.linear.length} terms)`,
          structuralText: structural,
          raw: expr,
        },
      ];
    }
    if (allNegOnes) {
      const flipped = sense === "Minimize" ? "Maximize" : "Minimize";
      return [
        {
          kind: "objective",
          text: `${flipped} total count of selected ${pluralize(labels.itemNoun, 2)} (${parts.linear.length} terms, negated form)`,
          structuralText: structural,
          raw: expr,
        },
      ];
    }
    const minC = Math.min(...coeffs);
    const maxC = Math.max(...coeffs);
    const rangeStr =
      Math.abs(minC - maxC) < 1e-9
        ? formatWithUnits(minC, labels)
        : `${formatWithUnits(minC, labels)} to ${formatWithUnits(maxC, labels)}`;
    const noun = sense === "Minimize" ? "cost" : "value";
    const dims2D = get2DDims(variables);
    const scopeStr = dims2D
      ? `${parts.linear.length} ${labels.rowNoun}×${labels.colNoun} terms`
      : `${parts.linear.length} terms`;

    return [
      {
        kind: "objective",
        text: `${sense} total ${noun} across ${scopeStr} (${rangeStr})`,
        structuralText: structural,
        raw: expr,
      },
    ];
  }

  // Quadratic objective (linear + pairwise terms)
  if (parts.quadratic.length > 0 && parts.unparsedCount === 0) {
    const out: AuditLine[] = [];
    const structuralHeader = `${sense} quadratic objective (${totalParsed} terms: ${parts.linear.length} linear + ${parts.quadratic.length} quadratic)`;

    if (parts.linear.length > 0) {
      const linCoeffs = parts.linear.map((t) => t.coeff);
      const minL = Math.min(...linCoeffs);
      const maxL = Math.max(...linCoeffs);
      const rangeStr =
        Math.abs(minL - maxL) < 1e-9
          ? formatWithUnits(minL, labels)
          : `${formatWithUnits(minL, labels)} to ${formatWithUnits(maxL, labels)}`;
      const noun = sense === "Minimize" ? "base cost" : "base value";
      const dims2D = get2DDims(variables);
      const scopeStr = dims2D
        ? `${parts.linear.length} ${labels.rowNoun}×${labels.colNoun} terms`
        : `${parts.linear.length} linear terms`;

      out.push({
        kind: "objective",
        text: `${sense} ${noun} across ${scopeStr} (${rangeStr})`,
        structuralText: structuralHeader,
        raw: expr,
      });
    }

    // Group 2D same-column pairwise penalties (e.g. same-shift trade-stacking penalties)
    const sameColPairs = new Map<string, { i: number; j: number; coeff: number; cols: Set<number> }>();
    let allSameCol2D = true;
    for (const qt of parts.quadratic) {
      const pA = parse2DVar(qt.varA);
      const pB = parse2DVar(qt.varB);
      if (pA && pB && pA.prefix === pB.prefix && pA.j === pB.j && pA.i !== pB.i) {
        const lo = Math.min(pA.i, pB.i);
        const hi = Math.max(pA.i, pB.i);
        const key = `${lo}:${hi}`;
        const existing = sameColPairs.get(key);
        if (existing) {
          existing.cols.add(pA.j);
        } else {
          sameColPairs.set(key, { i: lo, j: hi, coeff: qt.coeff, cols: new Set([pA.j]) });
        }
      } else {
        allSameCol2D = false;
        break;
      }
    }

    if (allSameCol2D && sameColPairs.size > 0) {
      const pairs = Array.from(sameColPairs.values());
      const preview = pairs
        .slice(0, 6)
        .map((p) => {
          const sign = p.coeff >= 0 ? "+" : "";
          return `${rowName(p.i, labels)} + ${rowName(p.j, labels)} (${sign}${formatNum(p.coeff)})`;
        })
        .join(", ");
      const extra = pairs.length > 6 ? `, +${pairs.length - 6} more` : "";
      const verb = parts.linear.length > 0 ? "Plus" : sense;
      out.push({
        kind: "objective",
        text: `${verb} ${pairs.length} same-${labels.colNoun} pairwise ${
          sense === "Minimize" ? "penalties" : "synergies"
        } (${parts.quadratic.length} terms): ${preview}${extra}`,
        structuralText: `${parts.quadratic.length} quadratic interaction terms`,
      });
    } else {
      const qCoeffs = parts.quadratic.map((t) => t.coeff);
      const minQ = Math.min(...qCoeffs);
      const maxQ = Math.max(...qCoeffs);
      const qRange =
        Math.abs(minQ - maxQ) < 1e-9
          ? formatNum(minQ)
          : `${formatNum(minQ)} to ${formatNum(maxQ)}`;
      const verb = parts.linear.length > 0 ? "Plus" : sense;
      out.push({
        kind: "objective",
        text: `${verb} ${parts.quadratic.length} pairwise interaction terms (weights ${qRange})`,
        structuralText: `${parts.quadratic.length} quadratic terms`,
      });
    }

    return out;
  }

  // Fallback for complex / unparseable expressions
  const approxTerms = expr.split(/[+-]/).filter((s) => s.trim().length > 0).length;
  const hasQuad = /[A-Za-z0-9_]\s*\*\s*[A-Za-z_]/.test(expr) || /\^2|\*\*2/.test(expr);
  return [
    {
      kind: "objective",
      text: `${sense} ${hasQuad ? "quadratic" : "custom"} objective (${approxTerms} terms)`,
      raw: expr,
    },
  ];
}

function describeVariables(
  variables: OptimizationVariable[],
  labels: ResolvedLabels
): AuditLine[] {
  if (!variables || variables.length === 0) {
    return [
      {
        kind: "variables",
        text: "No decision variables extracted",
        warning: true,
      },
    ];
  }

  const byType = new Map<string, OptimizationVariable[]>();
  for (const v of variables) {
    const key = v.varType || "BINARY";
    const list = byType.get(key) || [];
    list.push(v);
    byType.set(key, list);
  }

  const lines: AuditLine[] = [];
  for (const [varType, list] of byType.entries()) {
    const typeLabel =
      varType === "BINARY"
        ? "yes/no decisions"
        : varType === "INTEGER"
        ? "integer decisions"
        : "continuous variables";

    const parsed2D = list.map((v) => parse2DVar(v.name));
    if (parsed2D.every((p) => p !== null)) {
      const prefixes = new Set(parsed2D.map((p) => p!.prefix));
      const rows = new Set(parsed2D.map((p) => p!.i));
      const cols = new Set(parsed2D.map((p) => p!.j));
      if (prefixes.size === 1) {
        const prefix = Array.from(prefixes)[0];
        const structural = `${list.length} ${typeLabel} ${prefix}_i_j (${rows.size} × ${cols.size} matrix)`;
        const hasSemanticNames =
          labels.rowNoun !== "row" || labels.colNoun !== "column" || labels.rowLabels.length > 0;

        let semanticText = structural;
        if (hasSemanticNames) {
          const rowListPreview =
            labels.rowLabels.length > 0 && labels.rowLabels.length <= 8 && !/^Crew \d+$/.test(labels.rowLabels[0])
              ? ` (${labels.rowLabels.join(", ")})`
              : "";
          semanticText = `${list.length} ${typeLabel}: ${rows.size} ${pluralize(
            labels.rowNoun,
            rows.size
          )}${rowListPreview} × ${cols.size} ${pluralize(labels.colNoun, cols.size)}`;
        }

        lines.push({
          kind: "variables",
          text: semanticText,
          structuralText: structural,
          count: list.length,
        });
        continue;
      }
    }

    const parsed1D = list.map((v) => parse1DVar(v.name));
    if (parsed1D.every((p) => p !== null)) {
      const prefixes = new Set(parsed1D.map((p) => p!.prefix));
      if (prefixes.size === 1) {
        const prefix = Array.from(prefixes)[0];
        const indices = parsed1D.map((p) => p!.idx).sort((a, b) => a - b);
        const range =
          indices.length > 1
            ? `${prefix}_${indices[0]} … ${prefix}_${indices[indices.length - 1]}`
            : `${prefix}_${indices[0]}`;
        const structural = `${list.length} ${typeLabel} (${range})`;
        const semanticText =
          labels.itemLabels.length > 0 && labels.itemLabels.length <= 8
            ? `${list.length} ${typeLabel} (${labels.itemLabels.join(", ")})`
            : structural;
        lines.push({
          kind: "variables",
          text: semanticText,
          structuralText: structural,
          count: list.length,
        });
        continue;
      }
    }

    const sample = list
      .slice(0, 4)
      .map((v) => v.name)
      .join(", ");
    const suffix = list.length > 4 ? `, +${list.length - 4} more` : "";
    lines.push({
      kind: "variables",
      text: `${list.length} ${typeLabel} (${sample}${suffix})`,
      count: list.length,
    });
  }

  return lines;
}

interface ClassifiedConstraint {
  familyKey: string;
  axis?: "row2d" | "col2d";
  axisIndex?: number;
  text: string;
  structuralText: string;
  raw: string;
  custom: boolean;
  rightVal: number | null;
  op: OptimizationConstraint["op"];
  familyTemplate?: (items: ClassifiedConstraint[], labels: ResolvedLabels) => {
    text: string;
    structuralText: string;
  };
}

function classifyConstraint(
  c: OptimizationConstraint,
  labels: ResolvedLabels
): ClassifiedConstraint {
  const raw = `${c.leftExpr || "?"} ${c.op} ${c.rightVal ?? "?"}`;
  const terms = parseLinearTerms(c.leftExpr);
  const rhs = c.rightVal;

  if (!terms || terms.length === 0 || rhs === null || !Number.isFinite(rhs)) {
    const label = cleanConstraintLabel(c.name);
    const t = label ? `${label}: ${raw}` : raw;
    return {
      familyKey: `custom:${c.id}`,
      text: t,
      structuralText: t,
      raw,
      custom: true,
      rightVal: rhs,
      op: c.op,
    };
  }

  const allUnit = terms.every((t) => Math.abs(t.coeff - 1) < 1e-9);

  // Single-variable bound: x == 0 (forbidden), x == 1 (fixed)
  if (terms.length === 1 && allUnit) {
    const v = terms[0].varName;
    const p2d = parse2DVar(v);
    const readableVar = p2d ? `${rowName(p2d.i, labels)} → ${colName(p2d.j, labels)} (${v})` : v;
    if (c.op === "==" && rhs === 0) {
      return {
        familyKey: `forbid:${c.id}`,
        text: `Forbidden: ${readableVar} cannot be assigned`,
        structuralText: `Forbidden: ${v} must be 0`,
        raw,
        custom: false,
        rightVal: rhs,
        op: c.op,
      };
    }
    if (c.op === "==" && rhs === 1) {
      return {
        familyKey: `fix:${c.id}`,
        text: `Fixed: ${readableVar} must be assigned`,
        structuralText: `Fixed: ${v} must be 1`,
        raw,
        custom: false,
        rightVal: rhs,
        op: c.op,
      };
    }
  }

  // Implication / precedence: x_a - x_b <= 0
  if (
    terms.length === 2 &&
    c.op === "<=" &&
    rhs === 0 &&
    ((Math.abs(terms[0].coeff - 1) < 1e-9 && Math.abs(terms[1].coeff + 1) < 1e-9) ||
      (Math.abs(terms[0].coeff + 1) < 1e-9 && Math.abs(terms[1].coeff - 1) < 1e-9))
  ) {
    const pos = terms[0].coeff > 0 ? terms[0].varName : terms[1].varName;
    const neg = terms[0].coeff < 0 ? terms[0].varName : terms[1].varName;
    const t = `Dependency: selecting ${pos} requires ${neg}`;
    return {
      familyKey: `impl:${c.id}`,
      text: t,
      structuralText: t,
      raw,
      custom: false,
      rightVal: rhs,
      op: c.op,
    };
  }

  // 2D assignment row / column patterns (group ALL rows or ALL columns of same op together!)
  if (allUnit && terms.length >= 2) {
    const p2d = terms.map((t) => parse2DVar(t.varName));
    if (p2d.every((p) => p !== null)) {
      const prefixes = new Set(p2d.map((p) => p!.prefix));
      const rows = new Set(p2d.map((p) => p!.i));
      const cols = new Set(p2d.map((p) => p!.j));
      if (prefixes.size === 1) {
        const prefix = Array.from(prefixes)[0];
        const opWord = opToWords(c.op);

        if (rows.size === 1 && cols.size === terms.length) {
          const rowIdx = Array.from(rows)[0];
          return {
            familyKey: `row2d:${prefix}:${c.op}:${cols.size}`,
            axis: "row2d",
            axisIndex: rowIdx,
            text: `${rowName(rowIdx, labels)} is assigned ${opWord} ${formatNum(rhs)} ${pluralize(labels.colNoun, rhs)}`,
            structuralText: `Row ${rowIdx} selects ${opWord} ${formatNum(rhs)} of ${cols.size} columns`,
            raw,
            custom: false,
            rightVal: rhs,
            op: c.op,
            familyTemplate: (items, lbls) => {
              const sorted = [...items].sort((a, b) => (a.axisIndex ?? 0) - (b.axisIndex ?? 0));
              const distinctRhs = new Set(sorted.map((x) => x.rightVal));
              if (distinctRhs.size === 1) {
                const val = sorted[0].rightVal ?? 0;
                return {
                  text: `Each ${lbls.rowNoun} (${sorted.length} total) is assigned ${opWord} ${formatNum(val)} ${pluralize(lbls.colNoun, val)}`,
                  structuralText: `Each row (${sorted.length} total) is assigned ${opWord} ${formatNum(val)} ${pluralize("column", val)}`,
                };
              }
              const perRow = sorted
                .map((x) => `${rowName(x.axisIndex ?? 0, lbls)} ${c.op === "==" ? "=" : c.op} ${formatNum(x.rightVal ?? 0)}`)
                .join(", ");
              return {
                text: `${capitalize(lbls.rowNoun)} allocations (${opWord}): ${perRow}`,
                structuralText: `Row totals (${c.op}): ${sorted.map((x) => `r${x.axisIndex}=${x.rightVal}`).join(", ")}`,
              };
            },
          };
        }

        if (cols.size === 1 && rows.size === terms.length) {
          const colIdx = Array.from(cols)[0];
          return {
            familyKey: `col2d:${prefix}:${c.op}:${rows.size}`,
            axis: "col2d",
            axisIndex: colIdx,
            text: `${colName(colIdx, labels)} receives ${opWord} ${formatNum(rhs)} ${pluralize(labels.rowNoun, rhs)}`,
            structuralText: `Column ${colIdx} receives ${opWord} ${formatNum(rhs)} of ${rows.size} rows`,
            raw,
            custom: false,
            rightVal: rhs,
            op: c.op,
            familyTemplate: (items, lbls) => {
              const sorted = [...items].sort((a, b) => (a.axisIndex ?? 0) - (b.axisIndex ?? 0));
              const distinctRhs = new Set(sorted.map((x) => x.rightVal));
              if (distinctRhs.size === 1) {
                const val = sorted[0].rightVal ?? 0;
                return {
                  text: `Each ${lbls.colNoun} (${sorted.length} total) receives ${opWord} ${formatNum(val)} ${pluralize(lbls.rowNoun, val)}`,
                  structuralText: `Each column (${sorted.length} total) receives ${opWord} ${formatNum(val)} ${pluralize("row", val)}`,
                };
              }
              const perCol = sorted
                .map((x) => `${colName(x.axisIndex ?? 0, lbls)} ${c.op === "==" ? "=" : c.op} ${formatNum(x.rightVal ?? 0)}`)
                .join(", ");
              const header =
                lbls.colNoun === "shift"
                  ? `Shift staffing (${opWord})`
                  : `${capitalize(lbls.colNoun)} targets (${opWord})`;
              return {
                text: `${header}: ${perCol}`,
                structuralText: `Column totals (${c.op}): ${sorted.map((x) => `c${x.axisIndex}=${x.rightVal}`).join(", ")}`,
              };
            },
          };
        }
      }
    }
  }

  // Pairwise mutual exclusion: x_a + x_b <= 1
  if (allUnit && terms.length === 2 && c.op === "<=" && rhs === 1) {
    const t = `Mutually exclusive: at most 1 of (${terms[0].varName}, ${terms[1].varName})`;
    return {
      familyKey: `mutex:${c.id}`,
      text: t,
      structuralText: t,
      raw,
      custom: false,
      rightVal: rhs,
      op: c.op,
    };
  }

  // Unit cardinality: sum of M vars op K
  if (allUnit && terms.length >= 2) {
    const opWord = opToWords(c.op);
    const label = cleanConstraintLabel(c.name);
    const prefix = label ? `${label}: ` : "";
    const t = `${prefix}${capitalize(opWord)} ${formatNum(rhs)} of ${terms.length} decisions selected`;
    return {
      familyKey: `card:${c.op}:${rhs}:${terms.length}:${label ? "named" : "anon"}`,
      text: t,
      structuralText: t,
      raw,
      custom: false,
      rightVal: rhs,
      op: c.op,
      familyTemplate: (items) => {
        const txt = `${capitalize(opWord)} ${formatNum(rhs)} of ${terms.length} decisions selected (${items.length} groups)`;
        return { text: txt, structuralText: txt };
      },
    };
  }

  // Weighted linear capacity / budget / demand (all positive coefficients)
  const allPositive = terms.every((t) => t.coeff > 0);
  if (allPositive) {
    const opWord = opToWords(c.op);
    const label = cleanConstraintLabel(c.name);
    const subject =
      label ||
      (c.op === "<=" ? "Weighted usage" : c.op === ">=" ? "Weighted coverage" : "Weighted total");
    const baseName = (label || subject)
      .replace(/\b\d+\b/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    const t = `${subject} across ${terms.length} decisions must be ${opWord} ${formatNum(rhs)}`;
    return {
      familyKey: `weighted:${baseName}:${c.op}:${terms.length}`,
      text: t,
      structuralText: t,
      raw,
      custom: false,
      rightVal: rhs,
      op: c.op,
      familyTemplate: (items) => {
        const rhsVals = items
          .map((x) => x.rightVal)
          .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
        const minRhs = rhsVals.length > 0 ? Math.min(...rhsVals) : 0;
        const maxRhs = rhsVals.length > 0 ? Math.max(...rhsVals) : 0;
        const boundStr =
          Math.abs(minRhs - maxRhs) < 1e-9
            ? formatNum(minRhs)
            : `${formatNum(minRhs)}–${formatNum(maxRhs)}`;
        const cleanBase = (label || subject)
          .replace(/\b\d+\b/g, "")
          .replace(/\s+/g, " ")
          .trim();
        const txt = `${cleanBase || subject} (${items.length} rules): each must be ${opWord} ${boundStr}`;
        return { text: txt, structuralText: txt };
      },
    };
  }

  // Fallback: mixed-sign linear constraint
  const label = cleanConstraintLabel(c.name);
  const t = label ? `${label}: ${raw}` : raw;
  return {
    familyKey: `custom:${c.id}`,
    text: t,
    structuralText: t,
    raw,
    custom: true,
    rightVal: rhs,
    op: c.op,
  };
}

/**
 * Deterministically translate a compiled MathematicalModel + variables into plain-English audit lines,
 * using resolved entity labels when available and never dropping a single constraint.
 */
export function describeModel(
  model: MathematicalModel,
  variables: OptimizationVariable[],
  spec?: Record<string, any> | null,
  promptText = ""
): AuditLine[] {
  const labels = resolveLabels(promptText, variables, spec);
  const lines: AuditLine[] = [];

  lines.push(...describeObjective(model, variables, labels));
  lines.push(...describeVariables(variables, labels));

  const constraints = model?.constraints || [];
  if (constraints.length === 0) {
    lines.push({
      kind: "constraint",
      text: "No constraints defined (unconstrained problem)",
      count: 0,
      warning: true,
    });
    return lines;
  }

  const classified = constraints.map((c) => classifyConstraint(c, labels));

  const groups = new Map<string, ClassifiedConstraint[]>();
  const order: string[] = [];
  for (const item of classified) {
    if (!groups.has(item.familyKey)) {
      groups.set(item.familyKey, []);
      order.push(item.familyKey);
    }
    groups.get(item.familyKey)!.push(item);
  }

  for (const key of order) {
    const items = groups.get(key)!;
    if (items.length === 1 || items[0].custom || !items[0].familyTemplate) {
      for (const item of items) {
        lines.push({
          kind: "constraint",
          text: item.text,
          structuralText: item.structuralText,
          raw: item.raw,
          count: 1,
          custom: item.custom,
        });
      }
    } else {
      const rendered = items[0].familyTemplate(items, labels);
      lines.push({
        kind: "constraint",
        text: rendered.text,
        structuralText: rendered.structuralText,
        raw: items[0].raw,
        count: items.length,
        custom: false,
      });
    }
  }

  return lines;
}

/**
 * Deterministic Data-Fidelity Check:
 * Parses structured data supplied in the user prompt (cost matrices, pairwise conflict penalties,
 * staffing/demand vectors) and verifies every entry cell-by-cell against the compiled model.
 * Only reports checks that were actually parseable from the prompt (never fakes a pass).
 */
export function computeDataFidelity(
  promptText: string,
  model: MathematicalModel,
  variables: OptimizationVariable[],
  spec?: Record<string, any> | null
): DataFidelityReport | null {
  const prompt = (promptText || "").trim();
  const dims2D = get2DDims(variables);
  if (!prompt || !dims2D) return null;

  const labels = resolveLabels(prompt, variables, spec);
  const parts = parseObjectiveParts(model?.objectiveExpr || "");
  const checks: DataFidelityCheck[] = [];

  // Build compiled lookup maps
  const linCoeffMap = new Map<string, number>();
  for (const t of parts.linear) {
    linCoeffMap.set(t.varName, (linCoeffMap.get(t.varName) ?? 0) + t.coeff);
  }

  // Quadratic lookup by sorted row pair -> list of (col, coeff)
  const quadPairMap = new Map<string, Map<number, number>>();
  for (const qt of parts.quadratic) {
    const pA = parse2DVar(qt.varA);
    const pB = parse2DVar(qt.varB);
    if (pA && pB && pA.prefix === dims2D.prefix && pB.prefix === dims2D.prefix && pA.j === pB.j && pA.i !== pB.i) {
      const lo = Math.min(pA.i, pB.i);
      const hi = Math.max(pA.i, pB.i);
      const key = `${lo}:${hi}`;
      if (!quadPairMap.has(key)) quadPairMap.set(key, new Map());
      const colMap = quadPairMap.get(key)!;
      colMap.set(pA.j, (colMap.get(pA.j) ?? 0) + qt.coeff);
    }
  }

  // ── 1. Cost / Value Matrix Check ──
  // Matches: "Crew 0: [36, 40, 27, 40]; Crew 1: [33, 42, 16, 39]" or "Worker 0: [...]"
  const rowMatrixEntries = new Map<number, number[]>();
  const rowListRegex = /(?:[A-Za-z][A-Za-z\s]{0,20}?)\s+(\d+)\s*:\s*\[\s*([^\]]+)\s*\]/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowListRegex.exec(prompt)) !== null) {
    const idx = parseInt(rm[1], 10);
    const nums = rm[2]
      .split(",")
      .map((s) => parseFloat(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (nums.length === dims2D.colCount && idx >= 0 && idx < dims2D.rowCount) {
      rowMatrixEntries.set(idx, nums);
    }
  }

  if (rowMatrixEntries.size === dims2D.rowCount) {
    let matched = 0;
    const total = dims2D.rowCount * dims2D.colCount;
    const mismatches: string[] = [];

    for (let i = 0; i < dims2D.rowCount; i++) {
      const expectedRow = rowMatrixEntries.get(i)!;
      for (let j = 0; j < dims2D.colCount; j++) {
        const expected = expectedRow[j];
        const vName = `${dims2D.prefix}_${i}_${j}`;
        const actual = linCoeffMap.get(vName);
        if (
          actual !== undefined &&
          (Math.abs(actual - expected) <= 1e-4 || Math.abs(actual + expected) <= 1e-4)
        ) {
          matched++;
        } else {
          mismatches.push(
            `${rowName(i, labels)} → ${colName(j, labels)}: prompt says ${formatNum(expected)}, model has ${
              actual !== undefined ? formatNum(actual) : "missing"
            }`
          );
        }
      }
    }

    checks.push({
      id: "cost_matrix",
      label: "costs",
      matched,
      total,
      status: matched === total ? "match" : "mismatch",
      mismatches,
    });
  }

  // ── 2. Pairwise Stacking / Conflict Penalties Check ──
  // Matches: "(Concrete + Electrical: +18)", "(Structural Steel + Drywall: +22)"
  if (labels.rowLabels.length === dims2D.rowCount) {
    const labelToIdx = new Map<string, number>();
    labels.rowLabels.forEach((lbl, idx) => labelToIdx.set(lbl.toLowerCase(), idx));

    const pairRegex = /\(\s*([^()+:]+?)\s*\+\s*([^()+:]+?)\s*:\s*([+-]?\d+(?:\.\d+)?)\s*\)/g;
    const parsedPairs: Array<{ i: number; j: number; expected: number; labelA: string; labelB: string }> = [];
    let pm: RegExpExecArray | null;
    while ((pm = pairRegex.exec(prompt)) !== null) {
      const aName = pm[1].trim();
      const bName = pm[2].trim();
      const expected = parseFloat(pm[3]);
      const idxA = labelToIdx.get(aName.toLowerCase());
      const idxB = labelToIdx.get(bName.toLowerCase());
      if (idxA !== undefined && idxB !== undefined && idxA !== idxB && Number.isFinite(expected)) {
        parsedPairs.push({ i: Math.min(idxA, idxB), j: Math.max(idxA, idxB), expected, labelA: aName, labelB: bName });
      }
    }

    if (parsedPairs.length > 0) {
      let matched = 0;
      const mismatches: string[] = [];

      for (const pair of parsedPairs) {
        const key = `${pair.i}:${pair.j}`;
        const colMap = quadPairMap.get(key);
        if (!colMap || colMap.size === 0) {
          mismatches.push(
            `${pair.labelA} + ${pair.labelB}: prompt says ${pair.expected >= 0 ? "+" : ""}${formatNum(
              pair.expected
            )}, missing in compiled objective`
          );
          continue;
        }

        const colVals = Array.from(colMap.values());
        const allColsMatch =
          colMap.size === dims2D.colCount &&
          colVals.every(
            (v) =>
              Math.abs(v - pair.expected) <= 1e-4 ||
              Math.abs(v - pair.expected * 2) <= 1e-4 ||
              Math.abs(v + pair.expected) <= 1e-4
          );

        if (allColsMatch) {
          matched++;
        } else {
          const sampleVal = colVals[0];
          mismatches.push(
            `${pair.labelA} + ${pair.labelB}: prompt says ${pair.expected >= 0 ? "+" : ""}${formatNum(
              pair.expected
            )}, model has ${formatNum(sampleVal)} across ${colMap.size}/${dims2D.colCount} ${pluralize(
              labels.colNoun,
              2
            )}`
          );
        }
      }

      checks.push({
        id: "pairwise_penalties",
        label: "penalties",
        matched,
        total: parsedPairs.length,
        status: matched === parsedPairs.length ? "match" : "mismatch",
        mismatches,
      });
    }
  }

  // ── 3. Column Staffing / Demand Vector Check ──
  // Matches: "staffing matches [2, 2, 1, 1]" or "demands [2, 2, 1, 1]"
  const vecMatch = prompt.match(
    /\b(?:staffing|demand|demands|headcount|capacity|capacities|targets?)\s+(?:matches|is|are|of|=|:)?\s*\[\s*([^\]]+)\s*\]/i
  );
  if (vecMatch) {
    const expectedVec = vecMatch[1]
      .split(",")
      .map((s) => parseFloat(s.trim()))
      .filter((n) => Number.isFinite(n));

    if (expectedVec.length === dims2D.colCount) {
      // Collect col2d constraints by colIndex
      const colRhsMap = new Map<number, number>();
      for (const c of model?.constraints || []) {
        const cl = classifyConstraint(c, labels);
        if (cl.axis === "col2d" && cl.axisIndex !== undefined && typeof cl.rightVal === "number") {
          colRhsMap.set(cl.axisIndex, cl.rightVal);
        }
      }

      if (colRhsMap.size > 0) {
        let matched = 0;
        const mismatches: string[] = [];
        for (let j = 0; j < expectedVec.length; j++) {
          const actual = colRhsMap.get(j);
          if (actual !== undefined && Math.abs(actual - expectedVec[j]) <= 1e-4) {
            matched++;
          } else {
            mismatches.push(
              `${colName(j, labels)} staffing: prompt says ${formatNum(expectedVec[j])}, model has ${
                actual !== undefined ? formatNum(actual) : "missing"
              }`
            );
          }
        }
        checks.push({
          id: "staffing_vector",
          label: labels.colNoun === "shift" ? "staffing" : `${labels.colNoun} targets`,
          matched,
          total: expectedVec.length,
          status: matched === expectedVec.length ? "match" : "mismatch",
          mismatches,
        });
      }
    }
  }

  if (checks.length === 0) return null;

  const mismatchCount = checks.reduce((acc, c) => acc + c.mismatches.length, 0);
  return {
    checks,
    allMatched: mismatchCount === 0,
    mismatchCount,
  };
}

/** Collect all numeric values present anywhere in the model, variables, or spec. */
function collectModelNumbers(
  model: MathematicalModel,
  variables: OptimizationVariable[],
  spec?: Record<string, any> | null
): Set<number> {
  const nums = new Set<number>();
  const addNum = (n: number) => {
    if (Number.isFinite(n)) {
      nums.add(n);
      nums.add(Math.abs(n));
    }
  };
  const extractFromStr = (s: string) => {
    if (!s) return;
    const stripped = s.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, " ");
    const matches = stripped.match(/\d+(?:\.\d+)?/g);
    if (matches) {
      for (const m of matches) addNum(parseFloat(m));
    }
  };

  extractFromStr(model?.objectiveExpr || "");
  for (const c of model?.constraints || []) {
    if (typeof c.rightVal === "number") addNum(c.rightVal);
    extractFromStr(c.leftExpr || "");
  }

  addNum(variables?.length || 0);
  addNum(model?.constraints?.length || 0);
  const rows = new Set<number>();
  const cols = new Set<number>();
  for (const v of variables || []) {
    if (typeof v.lowerBound === "number") addNum(v.lowerBound);
    if (typeof v.upperBound === "number") addNum(v.upperBound);
    const p2d = parse2DVar(v.name);
    if (p2d) {
      rows.add(p2d.i);
      cols.add(p2d.j);
    }
  }
  if (rows.size > 0) addNum(rows.size);
  if (cols.size > 0) addNum(cols.size);

  const walkSpec = (val: any, depth = 0) => {
    if (depth > 6 || val == null) return;
    if (typeof val === "number") {
      addNum(val);
    } else if (Array.isArray(val)) {
      addNum(val.length);
      for (const item of val) walkSpec(item, depth + 1);
    } else if (typeof val === "object") {
      for (const v of Object.values(val)) walkSpec(v, depth + 1);
    }
  };
  if (spec) walkSpec(spec);

  return nums;
}

function numberMatchesModel(n: number, modelNums: Set<number>): boolean {
  if (modelNums.has(n)) return true;
  for (const m of modelNums) {
    if (Math.abs(m - n) <= 1e-4 * Math.max(1, Math.abs(n))) return true;
    if (n > 0 && Math.abs(m - n / 100) <= 1e-4) return true;
    if (n > 0 && Math.abs(m - n * 1000) <= 1e-3) return true;
    if (n >= 1000 && Math.abs(m - n / 1000) <= 1e-3) return true;
  }
  return false;
}

/**
 * Conservative prompt-to-model coverage matcher.
 * Incorporates deterministic data-fidelity mismatches first, then checks for dropped numbers,
 * unencoded prohibitions, and operator cues. Always capped at 5 flags, warns first.
 */
export function computeAuditFlags(
  promptText: string,
  model: MathematicalModel,
  variables: OptimizationVariable[],
  spec?: Record<string, any> | null,
  fidelity?: DataFidelityReport | null
): ModelAuditFlag[] {
  const flags: ModelAuditFlag[] = [];
  const prompt = (promptText || "").trim();
  if (!prompt) return flags;

  const constraints = model?.constraints || [];
  const modelNums = collectModelNumbers(model, variables, spec);

  // 0. Concrete cell-by-cell data-fidelity mismatches (highest signal!)
  if (fidelity && fidelity.mismatchCount > 0) {
    for (const chk of fidelity.checks) {
      for (const mm of chk.mismatches.slice(0, 3)) {
        flags.push({
          id: `fidelity_${chk.id}_${flags.length}`,
          severity: "warn",
          kind: "number_mismatch",
          message: mm,
        });
      }
    }
  }

  // 1. Missing objective sense
  if (!model?.objectiveSense || !model?.objectiveExpr?.trim()) {
    flags.push({
      id: "missing_objective",
      severity: "warn",
      kind: "missing_in_model",
      message: "No objective function was extracted — check the Model tab before solving.",
    });
  }

  // 2. Significant numbers in prompt that appear nowhere in the compiled model
  const sanitizedPrompt = prompt
    .replace(/(^|\n)\s*\d+[.)]\s+/g, "$1 ")
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/\b[A-Za-z_][A-Za-z0-9_]*_\d+(?:_\d+)?\b/g, " ")
    .replace(
      /\b(?:worker|task|job|machine|site|node|server|asset|project|generator|gen|period|hour|shift|truck|vehicle|warehouse|facility|item|bin|slot|route|crew|team|plant|unit|tier|stage|phase|step|option|level)\s*#?\d+\b/gi,
      " "
    );

  const rawNumMatches = sanitizedPrompt.match(/\$?\b\d{1,3}(?:,\d{3})*(?:\.\d+)?%?[kKmM]?\b/g) || [];
  const missingNums: string[] = [];
  const seenMissing = new Set<number>();

  for (const tok of rawNumMatches) {
    const cleanTok = tok.replace(/[$,]/g, "");
    let mult = 1;
    let numStr = cleanTok;
    if (cleanTok.endsWith("%")) {
      numStr = cleanTok.slice(0, -1);
    } else if (/[kK]$/.test(cleanTok)) {
      mult = 1000;
      numStr = cleanTok.slice(0, -1);
    } else if (/[mM]$/.test(cleanTok)) {
      mult = 1_000_000;
      numStr = cleanTok.slice(0, -1);
    }
    const val = parseFloat(numStr) * mult;
    if (!Number.isFinite(val)) continue;
    if (val === 0 || val === 1) continue;
    if (seenMissing.has(val)) continue;

    if (!numberMatchesModel(val, modelNums) && !numberMatchesModel(parseFloat(numStr), modelNums)) {
      seenMissing.add(val);
      missingNums.push(tok);
    }
  }

  if (missingNums.length > 0 && missingNums.length <= 3) {
    for (const numTok of missingNums) {
      flags.push({
        id: `missing_num_${numTok}`,
        severity: "warn",
        kind: "number_mismatch",
        message: `Prompt mentions ${numTok}, which does not appear in any objective weight or constraint bound — check if a rule was dropped.`,
      });
    }
  } else if (missingNums.length > 3) {
    flags.push({
      id: "missing_nums_bulk",
      severity: "warn",
      kind: "number_mismatch",
      message: `Several prompt numbers (${missingNums.slice(0, 3).join(", ")}, +${
        missingNums.length - 3
      } more) do not appear in the compiled model — check if data or constraints were omitted.`,
    });
  }

  // 3. Explicit prohibition / exclusion in prompt not visibly enforced
  const hasProhibitionCue =
    /\b(cannot|can't|must not|forbidden|not allowed|prohibited|incompatible|mutually exclusive|cannot both)\b/i.test(
      prompt
    );
  if (hasProhibitionCue) {
    const hasExclusionConstraint = constraints.some((c) => {
      if (c.op === "==" && c.rightVal === 0) return true;
      if (c.op === "<=" && c.rightVal === 1) {
        const terms = parseLinearTerms(c.leftExpr);
        if (terms && terms.length === 2 && terms.every((t) => Math.abs(t.coeff - 1) < 1e-9)) {
          return true;
        }
      }
      return /forbid|exclud|compat|conflict|ban|prohibit|mutex|exclusive|disjoint/i.test(c.name || "");
    });
    if (!hasExclusionConstraint) {
      flags.push({
        id: "prohibition_check",
        severity: "warn",
        kind: "missing_in_model",
        message:
          "Prompt mentions a prohibition or incompatibility — check that the restriction is encoded in the constraints.",
      });
    }
  }

  // 4. Operator cues (info only)
  const hasLeq = constraints.some((c) => c.op === "<=");
  const hasGeq = constraints.some((c) => c.op === ">=");
  if (!hasLeq && /\b(at most|no more than|maximum of|budget of|capacity of)\b/i.test(prompt)) {
    flags.push({
      id: "op_leq_cue",
      severity: "info",
      kind: "missing_in_model",
      message: "Prompt uses an upper-bound phrase (e.g. 'at most' / 'budget'), but the model has no <= constraints.",
    });
  }
  if (!hasGeq && /\b(at least|minimum of|no fewer than)\b/i.test(prompt)) {
    flags.push({
      id: "op_geq_cue",
      severity: "info",
      kind: "missing_in_model",
      message: "Prompt uses a lower-bound phrase (e.g. 'at least'), but the model has no >= constraints.",
    });
  }

  // 5. Custom fallback constraints notice (info only)
  const auditLines = describeModel(model, variables, spec, prompt);
  const customCount = auditLines.filter((l) => l.custom).length;
  if (customCount > 0) {
    flags.push({
      id: "custom_constraints",
      severity: "info",
      kind: "custom_constraint",
      message: `${customCount} custom constraint${customCount === 1 ? "" : "s"} shown in raw math — review expressions directly.`,
    });
  }

  flags.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "warn" ? -1 : 1));
  return flags.slice(0, 5);
}
