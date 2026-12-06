"use client";

import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Cpu,
  Layers,
  GitCompare,
  Play,
  Grid3X3,
  Share2,
  BarChart3,
  Network,
  FileDown,
} from "lucide-react";
import {
  MathematicalModel,
  OptimizationVariable,
  FeasibilityCheckResult,
  SolverExecution,
} from "./types";
import { openExecutiveBriefPdf } from "./exportExecutiveBrief";

export interface VisualPlanViewProps {
  isDark: boolean;
  problemTitle: string;
  problemText?: string;
  mathModel: MathematicalModel;
  variables: OptimizationVariable[];
  feasibilityResults: FeasibilityCheckResult[];
  execution?: SolverExecution | null;
  penaltyLambda?: number;
  onReSolve: () => void;
  isSolving: boolean;
}

type SolverViewMode = "quantum" | "classical" | "diff";
type Archetype = "assignment" | "scheduling" | "graph" | "portfolio";

interface GridCellInfo {
  varName: string;
  row: number;
  col: number;
  coeff: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Parse linear coefficients from mathModel.objectiveExpr (e.g. "9*x_0_0 + 13*x_0_1 - 4*y") */
function parseObjectiveCoefficients(expr: string): Record<string, number> {
  const coeffs: Record<string, number> = {};
  if (!expr) return coeffs;
  // Normalize whitespace and handle leading +/-
  const normalized = expr.replace(/\s+/g, "");
  // Match optional sign, optional numeric coeff + '*', variable name
  const regex = /([+-]?)(\d+(?:\.\d+)?)\*?([A-Za-z_][A-Za-z0-9_\[\],]*)|([+-]?)([A-Za-z_][A-Za-z0-9_\[\],]*)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(normalized)) !== null) {
    if (m[3]) {
      const sign = m[1] === "-" ? -1 : 1;
      const val = parseFloat(m[2]) * sign;
      const name = m[3];
      coeffs[name] = (coeffs[name] ?? 0) + val;
    } else if (m[5]) {
      const sign = m[4] === "-" ? -1 : 1;
      const name = m[5];
      coeffs[name] = (coeffs[name] ?? 0) + sign;
    }
  }
  return coeffs;
}

/** Detect 2D indexed variables like x_0_1, assign_2_3, x[0,1] */
function parse2DVariables(
  variables: OptimizationVariable[],
  coeffs: Record<string, number>
): {
  is2D: boolean;
  rows: number;
  cols: number;
  cells: GridCellInfo[];
  cellMap: Map<string, GridCellInfo>;
} {
  const cells: GridCellInfo[] = [];
  const cellMap = new Map<string, GridCellInfo>();
  let maxRow = -1;
  let maxCol = -1;

  for (const v of variables) {
    const name = v.name;
    // Skip slack variables
    if (/^slack/i.test(name)) continue;
    const m =
      name.match(/^[A-Za-z][A-Za-z0-9]*_(\d+)_(\d+)$/) ||
      name.match(/^[A-Za-z][A-Za-z0-9]*\[(\d+),(\d+)\]$/);
    if (m) {
      const r = parseInt(m[1], 10);
      const c = parseInt(m[2], 10);
      if (r > maxRow) maxRow = r;
      if (c > maxCol) maxCol = c;
      const info: GridCellInfo = {
        varName: name,
        row: r,
        col: c,
        coeff: coeffs[name] !== undefined ? coeffs[name] : null,
      };
      cells.push(info);
      cellMap.set(`${r}_${c}`, info);
    }
  }

  const decisionCount = variables.filter((v) => !/^slack/i.test(v.name)).length;
  const is2D = cells.length >= 4 && cells.length >= decisionCount * 0.7 && maxRow >= 1 && maxCol >= 1;
  return {
    is2D,
    rows: maxRow + 1,
    cols: maxCol + 1,
    cells,
    cellMap,
  };
}

/** Singularize and Title-Case a domain entity noun (e.g. "crews" -> "Crew", "factories" -> "Factory") */
function formatEntityNoun(raw: string): string {
  let w = raw.trim().replace(/[^A-Za-z0-9\s-]/g, "");
  if (!w) return "";
  // Keep last word if preceded by generic adjective like "production plants" -> "Plant", "power generators" -> "Generator"
  const parts = w.split(/\s+/).filter(Boolean);
  w = parts[parts.length - 1];
  const lower = w.toLowerCase();
  if (lower.endsWith("ies") && lower.length > 4) w = w.slice(0, -3) + "y";
  else if (lower.endsWith("ches") || lower.endsWith("shes") || lower.endsWith("xes") || lower.endsWith("ses")) w = w.slice(0, -2);
  else if (lower.endsWith("s") && !lower.endsWith("ss") && lower.length > 3) w = w.slice(0, -1);
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

/** Infer exact domain row/column labels AND per-node names directly from problemText, problemTitle, constraints, and dimensions */
function inferAxisLabels(
  problemText: string,
  problemTitle: string,
  constraints: MathematicalModel["constraints"],
  rows: number,
  cols: number
): { rowLabel: string; colLabel: string; rowNames: string[]; colNames: string[] } {
  const text = (problemText || "").trim();
  let rowLabel = "Row";
  let colLabel = "Col";
  let rowNames: string[] = [];
  let colNames: string[] = [];

  // A0. Extract Python/JSON string list assignments like `crew_ids = ["CRW-847291", ...]`
  const listAssignMatches = text.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\[([\s\S]*?)\]/g);
  for (const am of listAssignMatches) {
    const varHint = am[1].toLowerCase();
    const quoted = Array.from(am[2].matchAll(/["']([^"'\n]{1,36})["']/g)).map((q) => q[1].trim());
    if (quoted.length === rows || quoted.length === cols) {
      const looksLikeCol = /(col|flight|shift|site|mode|slot|plant|job|route|board|bin|truck|target|dest)/i.test(varHint);
      const looksLikeRow = /(row|crew|eng|staff|nurse|tech|order|task|activ|machine|driver|desk|cell|line|src)/i.test(varHint);
      if (looksLikeRow && quoted.length === rows && rowNames.length === 0) {
        rowNames = quoted;
      } else if (looksLikeCol && quoted.length === cols && colNames.length === 0) {
        colNames = quoted;
      } else if (quoted.length === rows && rowNames.length === 0) {
        rowNames = quoted;
      } else if (quoted.length === cols && colNames.length === 0) {
        colNames = quoted;
      }
    }
  }

  // A1. Extract bullet/line arrow or colon mappings like `- F0 → FLT-829461` or `C0 -> CRW-847291`
  const arrowGroups = new Map<string, Array<{ idx: number; label: string }>>();
  for (const line of text.split(/\n/)) {
    const m = line.match(/^\s*[-•*]?\s*([A-Za-z_]{0,16})(\d+)\s*(?:→|->|=>|=)\s*([A-Za-z0-9][A-Za-z0-9\s&/_-]{0,36}?)\s*$/);
    if (m) {
      const prefix = (m[1] || "").toLowerCase();
      const idx = parseInt(m[2], 10);
      const label = m[3].trim();
      if (!arrowGroups.has(prefix)) arrowGroups.set(prefix, []);
      arrowGroups.get(prefix)!.push({ idx, label });
    }
  }
  for (const [prefix, entries] of arrowGroups.entries()) {
    const ordered = entries.sort((a, b) => a.idx - b.idx).map((e) => e.label);
    const looksLikeCol = /^(f|flt|flight|s|shift|m|mode|p|plant|col|j|job|r|route)/i.test(prefix);
    const looksLikeRow = /^(c|crw|crew|e|eng|t|task|a|act|row|o|ord|d|drv)/i.test(prefix);
    if (looksLikeCol && ordered.length === cols && colNames.length === 0) {
      colNames = ordered;
    } else if (looksLikeRow && ordered.length === rows && rowNames.length === 0) {
      rowNames = ordered;
    } else if (ordered.length === rows && rowNames.length === 0) {
      rowNames = ordered;
    } else if (ordered.length === cols && colNames.length === 0) {
      colNames = ordered;
    }
  }

  // A. Extract explicit indexed enum names like "(0=Normal, 1=Fast, 2=Crash)"
  const enumParenMatches = text.matchAll(/\(([^()]*\b0\s*=\s*[^()]+)\)/g);
  for (const em of enumParenMatches) {
    const pairs = Array.from(em[1].matchAll(/(\d+)\s*=\s*([A-Za-z][A-Za-z0-9\s&/-]{0,24}?)(?=,|$)/g));
    if (pairs.length >= 2) {
      const ordered = pairs
        .map((p) => ({ idx: parseInt(p[1], 10), label: p[2].trim() }))
        .sort((a, b) => a.idx - b.idx)
        .map((p) => p.label);
      if (ordered.length === cols && colNames.length === 0) colNames = ordered;
      else if (ordered.length === rows && rowNames.length === 0) rowNames = ordered;
    }
  }

  // B. Extract semicolon-separated named records like "Site Clearing & Excavation: Normal(...); Deep Foundation & Piling: Normal(...)"
  if (text.includes(";")) {
    for (const line of text.split(/\n/)) {
      const segments = line.split(";").map((s) => s.trim()).filter(Boolean);
      if (segments.length === rows || segments.length === cols) {
        const extracted: string[] = [];
        for (let idx = 0; idx < segments.length; idx++) {
          let seg = segments[idx];
          // For the first segment, strip leading bullet/header before the second-to-last colon if present
          // e.g. "- Activity modes (duration, cost): Site Clearing & Excavation: Normal(14d, $42k)"
          const colonParts = seg.split(":");
          let namePart = "";
          if (idx === 0 && colonParts.length >= 3) {
            namePart = colonParts[colonParts.length - 2].trim();
          } else if (colonParts.length >= 2) {
            namePart = colonParts[0].replace(/^[-•*]\s*/, "").trim();
          }
          // Skip generic "crew 0", "engineer 0" labels (those are handled cleanly by rowLabel + index)
          if (namePart && namePart.length >= 2 && namePart.length <= 42 && !/^[a-z]+\s+\d+$/i.test(namePart)) {
            extracted.push(namePart);
          }
        }
        if (extracted.length === rows && rowNames.length === 0) rowNames = extracted;
        else if (extracted.length === cols && colNames.length === 0) colNames = extracted;
      }
    }
  }

  // C. Extract parenthetical comma-separated lists matching rows or cols (e.g. "(Concrete, Structural Steel, Electrical, Plumbing, HVAC, Drywall)")
  const listParenMatches = text.matchAll(/\(([A-Za-z][^()]{4,220})\)/g);
  for (const lm of listParenMatches) {
    if (lm[1].includes("=")) continue;
    const items = lm[1].split(",").map((s) => s.trim()).filter((s) => s.length >= 2 && s.length <= 32 && !/\d/.test(s));
    if (items.length === rows && rowNames.length === 0) rowNames = items;
    else if (items.length === cols && colNames.length === 0) colNames = items;
  }

  // 1. Explicit "(rows X, columns Y)" annotation in the problem prompt
  const rowsColsMatch = text.match(/rows?\s+([A-Za-z][A-Za-z\s-]{1,28}?)\s*,\s*columns?\s+([A-Za-z][A-Za-z\s-]{1,28}?)(?:[).,;:]|$)/i);
  if (rowsColsMatch) {
    const rName = formatEntityNoun(rowsColsMatch[1]);
    const cName = formatEntityNoun(rowsColsMatch[2]);
    if (rName && cName) {
      rowLabel = rName;
      colLabel = cName;
    }
  }

  // 2. Match explicit count-to-entity pairs in problemTitle + problemText (e.g. "(8 activities, 3 modes)", "3 production plants ... 8 orders")
  if (rowLabel === "Row" || colLabel === "Col") {
    const combined = `${problemTitle} ${text}`;
    const countEntities: Array<{ count: number; noun: string }> = [];
    const countRegex = /\b(\d+)\s+(?:candidate\s+|production\s+|power\s+|backup\s+|electrical\s+|available\s+|sequential\s+|critical-path\s+|trade\s+|construction\s+|floor\s+|shift\s+)?([A-Za-z][A-Za-z-]{2,20})\b/gi;
    const ignoreNouns = new Set(["to", "for", "and", "or", "in", "on", "of", "at", "by", "mw", "kg", "gb", "ms", "usd", "days", "total", "each", "every", "one", "per", "max", "min", "cap", "cost", "costs", "fixed", "hours", "units"]);
    let cm: RegExpExecArray | null;
    while ((cm = countRegex.exec(combined)) !== null) {
      const num = parseInt(cm[1], 10);
      const noun = formatEntityNoun(cm[2]);
      if (noun && !ignoreNouns.has(noun.toLowerCase())) {
        countEntities.push({ count: num, noun });
      }
    }
    if (rows !== cols && countEntities.length >= 2) {
      const rowMatch = countEntities.find((e) => e.count === rows);
      const colMatch = countEntities.find((e) => e.count === cols && e.noun !== rowMatch?.noun);
      if (rowMatch && colMatch) {
        rowLabel = rowMatch.noun;
        colLabel = colMatch.noun;
      }
    }
  }

  // 3. Explicit "Assign/Schedule/Allocate/Route N <X> to/across M <Y>"
  if (rowLabel === "Row" || colLabel === "Col") {
    const verbMatch = text.match(
      /\b(?:assign|schedule|allocate|pair|match|map|dispatch|route)\s+(?:each\s+of\s+)?\d*\s*([A-Za-z][A-Za-z-]{2,20})\s+(?:to|across|into|onto|with)\s+\d*\s*([A-Za-z][A-Za-z-]{2,20})\b/i
    );
    if (verbMatch) {
      const rName = formatEntityNoun(verbMatch[1]);
      const cName = formatEntityNoun(verbMatch[2]);
      if (rName && cName && rName !== cName) {
        rowLabel = rName;
        colLabel = cName;
      }
    }
  }

  // 4. Broad domain keyword dictionary fallback across title + prompt + constraints
  if (rowLabel === "Row" || colLabel === "Col") {
    const haystack = `${problemTitle} ${text} ${constraints.map((c) => `${c.name} ${c.description || ""}`).join(" ")}`.toLowerCase();
    const pairs: Array<[string, string, string, string]> = [
      ["activit", "mode", "Activity", "Mode"],
      ["crew", "flight", "Crew", "Flight"],
      ["crew", "shift", "Crew", "Shift"],
      ["crew", "package", "Crew", "Package"],
      ["engineer", "shift", "Engineer", "Shift"],
      ["nurse", "shift", "Nurse", "Shift"],
      ["staff", "shift", "Staff", "Shift"],
      ["worker", "shift", "Worker", "Shift"],
      ["technician", "site", "Tech", "Site"],
      ["desk", "portfolio", "Desk", "Portfolio"],
      ["generator", "period", "Generator", "Period"],
      ["order", "plant", "Order", "Plant"],
      ["customer", "warehouse", "Customer", "Warehouse"],
      ["shipment", "truck", "Shipment", "Truck"],
      ["parcel", "bin", "Parcel", "Bin"],
      ["item", "bin", "Item", "Bin"],
      ["driver", "route", "Driver", "Route"],
      ["machine", "job", "Machine", "Job"],
      ["cell", "order", "Cell", "Order"],
      ["line", "board", "Line", "Board"],
      ["task", "slot", "Task", "Slot"],
      ["task", "server", "Task", "Server"],
      ["patient", "bed", "Patient", "Bed"],
      ["zone", "site", "Zone", "Site"],
    ];
    for (const [k1, k2, l1, l2] of pairs) {
      if (haystack.includes(k1) && haystack.includes(k2)) {
        rowLabel = l1;
        colLabel = l2;
        break;
      }
    }
    if (rowLabel === "Row" && (haystack.includes("city") || haystack.includes("tsp") || haystack.includes("tour"))) {
      rowLabel = "From";
      colLabel = "To";
    }
  }

  // Fill final per-node display names
  const finalRowNames =
    rowNames.length === rows
      ? rowNames
      : Array.from({ length: rows }, (_, i) => `${rowLabel} ${i}`);
  const finalColNames =
    colNames.length === cols
      ? colNames
      : Array.from({ length: cols }, (_, i) => `${colLabel} ${i}`);

  return { rowLabel, colLabel, rowNames: finalRowNames, colNames: finalColNames };
}

/** Detect problem archetype */
function detectArchetype(
  problemTitle: string,
  is2D: boolean,
  rows: number,
  cols: number,
  constraints: MathematicalModel["constraints"]
): Archetype {
  const text = `${problemTitle} ${constraints.map((c) => c.name).join(" ")}`.toLowerCase();
  if (/(max-?cut|vertex\s*cover|graph|tsp|traveling\s*sales|tour|routing|clique|coloring)/i.test(text)) {
    return "graph";
  }
  if (is2D) {
    if (/(shift|schedule|roster|headcount|staff)/i.test(text) || rows !== cols) {
      return "scheduling";
    }
    return "assignment";
  }
  return "portfolio";
}

/** Extract column target capacities from constraints (useful for Shift Scheduling headcount bars) */
function inferColumnTargets(cols: number, constraints: MathematicalModel["constraints"]): Array<number | null> {
  const targets: Array<number | null> = Array(cols).fill(null);
  for (const c of constraints) {
    const nameL = c.name.toLowerCase();
    const m = nameL.match(/(?:shift|col|flight|site|slot|headcount|demand|cap|column)[_\s-]*(\d+)/);
    if (m && c.rightVal !== null) {
      const idx = parseInt(m[1], 10);
      if (idx >= 0 && idx < cols) {
        targets[idx] = c.rightVal;
      }
    }
  }
  return targets;
}

export function VisualPlanView({
  isDark,
  problemTitle,
  problemText = "",
  mathModel,
  variables,
  feasibilityResults,
  execution,
  penaltyLambda,
  onReSolve,
  isSolving,
}: VisualPlanViewProps) {
  const hasClassical = Boolean(execution?.solverComparison?.classical);
  const [viewMode, setViewMode] = useState<SolverViewMode>("quantum");
  const [twoDSubView, setTwoDSubView] = useState<"grid" | "bipartite">("grid");
  const [oneDSubView, setOneDSubView] = useState<"board" | "scatter">("board");
  const [hovered1DName, setHovered1DName] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<{
    key: string;
    rowTitle: string;
    colTitle: string;
    varName: string;
    coeff: number | null;
    kindLabel: string;
    stroke: string;
  } | null>(null);

  const effectiveViewMode: SolverViewMode =
    !hasClassical && viewMode !== "quantum" ? "quantum" : viewMode;

  const coeffs = useMemo(
    () => parseObjectiveCoefficients(mathModel?.objectiveExpr || ""),
    [mathModel?.objectiveExpr]
  );

  const gridInfo = useMemo(
    () => parse2DVariables(variables, coeffs),
    [variables, coeffs]
  );

  const archetype = useMemo(
    () => detectArchetype(problemTitle, gridInfo.is2D, gridInfo.rows, gridInfo.cols, mathModel?.constraints || []),
    [problemTitle, gridInfo.is2D, gridInfo.rows, gridInfo.cols, mathModel?.constraints]
  );

  const axisLabels = useMemo(
    () => inferAxisLabels(problemText, problemTitle, mathModel?.constraints || [], gridInfo.rows, gridInfo.cols),
    [problemText, problemTitle, mathModel?.constraints, gridInfo.rows, gridInfo.cols]
  );

  const colTargets = useMemo(
    () => inferColumnTargets(gridInfo.cols, mathModel?.constraints || []),
    [gridInfo.cols, mathModel?.constraints]
  );

  const quantumSelected = useMemo(() => {
    const list =
      execution?.solverComparison?.quantum?.selected_variables ??
      execution?.selectedVariables ??
      [];
    return new Set(list);
  }, [execution]);

  const classicalSelected = useMemo(() => {
    const list = execution?.solverComparison?.classical?.selected_variables ?? [];
    return new Set(list);
  }, [execution]);

  const activeSelected = effectiveViewMode === "classical" ? classicalSelected : quantumSelected;

  // Infer 1D entity noun for Portfolio / Resource Allocation cards (e.g. "(12 feeders)" -> "Feeder 0")
  const itemEntityNoun = useMemo(() => {
    const combined = `${problemTitle} ${problemText}`;
    const m = combined.match(/\b\d+\s+(?:candidate\s+|production\s+|construction\s+)?([A-Za-z][A-Za-z-]{2,20})\b/i);
    if (m) {
      const noun = formatEntityNoun(m[1]);
      if (noun && !["To", "For", "Out", "Pick", "Select", "Total", "Max", "Min"].includes(noun)) {
        return noun;
      }
    }
    return "";
  }, [problemTitle, problemText]);

  const rawActiveObj =
    effectiveViewMode === "classical"
      ? execution?.solverComparison?.classical?.objective_value ?? null
      : execution?.solverComparison?.quantum?.objective_value ?? execution?.objectiveValue ?? null;

  // For Maximize problems, QUBO minimization sometimes reports the negated value (e.g. -355 when sum of selected coeffs is +355)
  const activeObj = useMemo(() => {
    if (rawActiveObj === null) return null;
    if (mathModel?.objectiveSense === "Maximize" && rawActiveObj < 0) {
      let selectedCoeffSum = 0;
      let hasPositive = false;
      activeSelected.forEach((vName) => {
        const c = coeffs[vName];
        if (c !== undefined) {
          selectedCoeffSum += c;
          if (c > 0) hasPositive = true;
        }
      });
      if (hasPositive && Math.abs(Math.abs(rawActiveObj) - Math.abs(selectedCoeffSum)) < 1e-3) {
        return Math.abs(rawActiveObj);
      }
    }
    return rawActiveObj;
  }, [rawActiveObj, mathModel?.objectiveSense, activeSelected, coeffs]);

  const activeFeasible =
    effectiveViewMode === "classical"
      ? execution?.solverComparison?.classical?.feasible ?? null
      : execution?.solverComparison?.quantum?.feasible ?? execution?.feasible ?? null;

  const archetypeLabel: Record<Archetype, string> = {
    assignment: `Bipartite Assignment (${gridInfo.rows}×${gridInfo.cols})`,
    scheduling: `Shift Roster & Staffing (${gridInfo.rows}×${gridInfo.cols})`,
    graph: gridInfo.is2D ? `Routing / Graph Network (${gridInfo.rows} nodes)` : "Graph Partition / Selection",
    portfolio: "Resource & Portfolio Allocation",
  };

  // Pre-solve empty state
  if (!execution) {
    return (
      <div
        className={`rounded-xl border p-8 flex flex-col items-center justify-center text-center space-y-4 ${
          isDark
            ? "bg-[#0C0D11] border-white/[0.1] text-zinc-200"
            : "bg-white border-slate-200 text-slate-800 shadow-xs"
        }`}
      >
        <div
          className={`w-12 h-12 rounded-2xl border flex items-center justify-center ${
            isDark
              ? "bg-sky-500/10 border-sky-400/30 text-sky-400"
              : "bg-indigo-50 border-indigo-200 text-indigo-600"
          }`}
        >
          <Layers className="w-6 h-6" />
        </div>
        <div className="space-y-1.5 max-w-md">
          <div className="text-sm font-semibold">
            Visual Plan Ready · {archetypeLabel[archetype]}
          </div>
          <p className={`text-xs leading-relaxed ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
            Run the Quantum (D-Wave) and Classical (OR-Tools) solvers to populate the interactive{" "}
            {archetype === "assignment"
              ? "bipartite assignment matrix and matching flow diagram"
              : archetype === "scheduling"
              ? "shift roster matrix and headcount utilization bars"
              : archetype === "graph"
              ? "node-edge graph visualization"
              : "allocation breakdown and budget utilization gauges"}
            .
          </p>
        </div>
        <button
          type="button"
          onClick={onReSolve}
          disabled={isSolving}
          className={`inline-flex items-center space-x-2 px-4 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer active:scale-95 ${
            isDark
              ? "bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-400/40"
              : "bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
          } ${isSolving ? "opacity-60 cursor-not-allowed" : ""}`}
        >
          <Play className="w-3.5 h-3.5" />
          <span>{isSolving ? "Solving..." : "Run Solvers & Render Visual Plan"}</span>
        </button>
      </div>
    );
  }

  // Compute row minimums for 2D grid highlighting
  const rowMinCost: number[] = [];
  if (gridInfo.is2D) {
    for (let r = 0; r < gridInfo.rows; r++) {
      let minVal = Infinity;
      for (let c = 0; c < gridInfo.cols; c++) {
        const cell = gridInfo.cellMap.get(`${r}_${c}`);
        if (cell && cell.coeff !== null && cell.coeff < minVal) {
          minVal = cell.coeff;
        }
      }
      rowMinCost.push(minVal);
    }
  }

  // Row and column counts for active solver
  const rowCounts: number[] = [];
  const colCounts: number[] = Array(gridInfo.cols).fill(0);
  if (gridInfo.is2D) {
    for (let r = 0; r < gridInfo.rows; r++) {
      let rc = 0;
      for (let c = 0; c < gridInfo.cols; c++) {
        const cell = gridInfo.cellMap.get(`${r}_${c}`);
        if (cell && activeSelected.has(cell.varName)) {
          rc++;
          colCounts[c]++;
        }
      }
      rowCounts.push(rc);
    }
  }

  // Portfolio / 1D decision items
  const decisionItems = variables
    .filter((v) => !/^slack/i.test(v.name))
    .map((v) => {
      const qSel = quantumSelected.has(v.name);
      const cSel = classicalSelected.has(v.name);
      const val =
        effectiveViewMode === "classical"
          ? cSel ? 1 : 0
          : execution.solution?.[v.name] ?? (qSel ? 1 : 0);
      const coeff = coeffs[v.name] ?? null;
      return {
        name: v.name,
        description: v.description || "",
        coeff,
        val,
        qSel,
        cSel,
        contribution: coeff !== null ? coeff * val : null,
      };
    });

  const maxAbsCoeff = Math.max(
    1,
    ...decisionItems.map((d) => Math.abs(d.coeff ?? 0))
  );

  // SVG Bipartite Flow Diagram for 2D Assignment / Scheduling
  const renderBipartiteSvg = () => {
    const rowH = 42;
    const padY = 28;
    const maxRowChars = Math.max(8, ...axisLabels.rowNames.map((n) => n.length));
    const maxColChars = Math.max(8, ...axisLabels.colNames.map((n) => n.length));
    const leftBoxW = Math.min(200, Math.max(104, maxRowChars * 6.8 + 20));
    const rightBoxW = Math.min(180, Math.max(100, maxColChars * 6.8 + 20));
    const leftX = 12 + leftBoxW;
    const gapW = 290;
    const rightX = leftX + gapW;
    const svgW = rightX + rightBoxW + 12;
    const svgH = Math.max(gridInfo.rows, gridInfo.cols) * rowH + padY * 2;
    const leftStep = (svgH - padY * 2) / Math.max(1, gridInfo.rows);
    const rightStep = (svgH - padY * 2) / Math.max(1, gridInfo.cols);
    const truncateLabel = (s: string, maxChars: number) =>
      s.length > maxChars ? `${s.slice(0, maxChars - 1)}…` : s;

    const edges: Array<{
      r: number;
      c: number;
      varName: string;
      coeff: number | null;
      kind: "both" | "quantum" | "classical";
    }> = [];

    for (let r = 0; r < gridInfo.rows; r++) {
      for (let c = 0; c < gridInfo.cols; c++) {
        const cell = gridInfo.cellMap.get(`${r}_${c}`);
        if (!cell) continue;
        const inQ = quantumSelected.has(cell.varName);
        const inC = classicalSelected.has(cell.varName);
        if (effectiveViewMode === "diff") {
          if (inQ && inC) edges.push({ r, c, varName: cell.varName, coeff: cell.coeff, kind: "both" });
          else if (inQ) edges.push({ r, c, varName: cell.varName, coeff: cell.coeff, kind: "quantum" });
          else if (inC) edges.push({ r, c, varName: cell.varName, coeff: cell.coeff, kind: "classical" });
        } else if (effectiveViewMode === "quantum" && inQ) {
          edges.push({ r, c, varName: cell.varName, coeff: cell.coeff, kind: "quantum" });
        } else if (effectiveViewMode === "classical" && inC) {
          edges.push({ r, c, varName: cell.varName, coeff: cell.coeff, kind: "classical" });
        }
      }
    }

    return (
      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="w-full max-w-2xl mx-auto h-auto select-none"
        >
        {/* Edges (with collision-free cost pill placement; hides redundant identical pills on QAP problems) */}
          {(() => {
            const distinctCoeffs = new Set(
              edges.filter((e) => e.coeff !== null).map((e) => e.coeff)
            );
            const showEdgePills = edges.length <= 1 || distinctCoeffs.size > 1;
            const placedPills: Array<{ x: number; y: number }> = [];
            const candidateTs = [0.22, 0.78, 0.34, 0.66, 0.45, 0.55, 0.16, 0.84, 0.28, 0.72, 0.5];
            return edges.map((e, idx) => {
              const y1 = padY + e.r * leftStep + leftStep / 2;
              const y2 = padY + e.c * rightStep + rightStep / 2;
              const cx1 = leftX + 115;
              const cx2 = rightX - 115;
              const stroke =
                e.kind === "both"
                  ? isDark ? "#34d399" : "#059669"
                  : e.kind === "quantum"
                  ? isDark ? "#38bdf8" : "#0284c7"
                  : isDark ? "#a78bfa" : "#7c3aed";
              const dash = e.kind === "both" ? undefined : effectiveViewMode === "diff" ? "6 4" : undefined;
              const x0 = leftX + 12;
              const x3 = rightX - 12;

              const evalBezier = (tVal: number) => {
                const mt = 1 - tVal;
                return {
                  x: mt * mt * mt * x0 + 3 * mt * mt * tVal * cx1 + 3 * mt * tVal * tVal * cx2 + tVal * tVal * tVal * x3,
                  y: mt * mt * mt * y1 + 3 * mt * mt * tVal * y1 + 3 * mt * tVal * tVal * y2 + tVal * tVal * tVal * y2,
                };
              };

              // Pick the first t along the Bezier curve that does not collide with any previously placed pill
              const startOffset = idx % candidateTs.length;
              let bestPt = evalBezier(candidateTs[startOffset]);
              for (let k = 0; k < candidateTs.length; k++) {
                const pt = evalBezier(candidateTs[(startOffset + k) % candidateTs.length]);
                const collides = placedPills.some(
                  (p) => Math.abs(p.x - pt.x) < 42 && Math.abs(p.y - pt.y) < 22
                );
                if (!collides) {
                  bestPt = pt;
                  break;
                }
              }
              placedPills.push(bestPt);
              const midX = bestPt.x;
              const midY = bestPt.y;

              const edgeKey = `${e.r}-${e.c}-${e.kind}-${idx}`;
              const isHovered = hoveredEdge?.key === edgeKey;
              const isDimmed = hoveredEdge !== null && !isHovered;
              const rowTitle = axisLabels.rowNames[e.r] || `${axisLabels.rowLabel} ${e.r}`;
              const colTitle = axisLabels.colNames[e.c] || `${axisLabels.colLabel} ${e.c}`;
              const kindLabel =
                e.kind === "both"
                  ? "Both Match"
                  : e.kind === "quantum"
                  ? "Quantum (D-Wave)"
                  : "Classical (OR-Tools)";
              return (
                <g
                  key={edgeKey}
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    setHoveredEdge({
                      key: edgeKey,
                      rowTitle,
                      colTitle,
                      varName: e.varName,
                      coeff: e.coeff,
                      kindLabel,
                      stroke,
                    })
                  }
                  onMouseLeave={() => setHoveredEdge((prev) => (prev?.key === edgeKey ? null : prev))}
                >
                  {/* Invisible wider hit-target for effortless instant hover */}
                  <path
                    d={`M ${leftX + 12} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${rightX - 12} ${y2}`}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={14}
                  />
                  <path
                    d={`M ${leftX + 12} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${rightX - 12} ${y2}`}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isHovered ? 3.5 : e.kind === "both" ? 2.5 : 2}
                    strokeDasharray={dash}
                    strokeOpacity={isDimmed ? 0.22 : 0.95}
                    style={{ transition: "stroke-opacity 120ms ease, stroke-width 120ms ease" }}
                  />
                  {showEdgePills && e.coeff !== null && (
                    <g transform={`translate(${midX}, ${midY})`}>
                      <rect
                        x={-18}
                        y={-9}
                        width={36}
                        height={18}
                        rx={5}
                        fill={isDark ? "#0C0D11" : "#FFFFFF"}
                        stroke={stroke}
                        strokeWidth={isHovered ? 1.6 : 1}
                      />
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize="10"
                        fontFamily="monospace"
                        fill={stroke}
                        fontWeight="600"
                      >
                        {e.coeff}
                      </text>
                    </g>
                  )}
                </g>
              );
            });
          })()}

          {/* Left nodes (Rows) */}
          {Array.from({ length: gridInfo.rows }).map((_, r) => {
            const y = padY + r * leftStep + leftStep / 2;
            const rc = rowCounts[r] ?? 0;
            const ok = rc === 1;
            const fullName = axisLabels.rowNames[r] || `${axisLabels.rowLabel} ${r}`;
            const displayName = truncateLabel(fullName, 26);
            return (
              <g key={`row-${r}`}>
                <title>{fullName}</title>
                <rect
                  x={12}
                  y={y - 13}
                  width={leftBoxW}
                  height={26}
                  rx={7}
                  fill={isDark ? "#13151C" : "#F8FAFC"}
                  stroke={
                    ok
                      ? isDark ? "rgba(56,189,248,0.45)" : "#93C5FD"
                      : isDark ? "rgba(248,113,113,0.65)" : "#FCA5A5"
                  }
                  strokeWidth={1.2}
                />
                <text
                  x={12 + leftBoxW / 2}
                  y={y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize="10.5"
                  fontFamily="monospace"
                  fill={isDark ? "#E4E4E7" : "#1E293B"}
                  fontWeight="600"
                >
                  {displayName}
                </text>
                <circle cx={leftX + 12} cy={y} r={4} fill={isDark ? "#38bdf8" : "#0284c7"} />
              </g>
            );
          })}

          {/* Right nodes (Cols) */}
          {Array.from({ length: gridInfo.cols }).map((_, c) => {
            const y = padY + c * rightStep + rightStep / 2;
            const cc = colCounts[c] ?? 0;
            const target = colTargets[c] ?? (archetype === "assignment" ? 1 : null);
            const ok = target === null ? cc > 0 : cc === target;
            const fullName = axisLabels.colNames[c] || `${axisLabels.colLabel} ${c}`;
            const displayName = truncateLabel(fullName, 22);
            return (
              <g key={`col-${c}`}>
                <title>{fullName}</title>
                <circle cx={rightX - 12} cy={y} r={4} fill={isDark ? "#a78bfa" : "#7c3aed"} />
                <rect
                  x={rightX}
                  y={y - 13}
                  width={rightBoxW}
                  height={26}
                  rx={7}
                  fill={isDark ? "#13151C" : "#F8FAFC"}
                  stroke={
                    ok
                      ? isDark ? "rgba(167,139,250,0.45)" : "#C4B5FD"
                      : isDark ? "rgba(248,113,113,0.65)" : "#FCA5A5"
                  }
                  strokeWidth={1.2}
                />
                <text
                  x={rightX + rightBoxW / 2}
                  y={y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize="10.5"
                  fontFamily="monospace"
                  fill={isDark ? "#E4E4E7" : "#1E293B"}
                  fontWeight="600"
                >
                  {displayName}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="mt-2 min-h-[28px] flex items-center justify-center">
          {hoveredEdge ? (
            <div
              className={`inline-flex flex-wrap items-center justify-center gap-2 px-3 py-1 rounded-lg border text-[11px] font-mono ${
                isDark
                  ? "bg-white/[0.05] border-white/[0.15] text-zinc-100"
                  : "bg-slate-50 border-slate-300 text-slate-800 shadow-xs"
              }`}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: hoveredEdge.stroke }}
              />
              <span className="font-semibold">{hoveredEdge.rowTitle}</span>
              <span className={isDark ? "text-zinc-500" : "text-slate-400"}>→</span>
              <span className="font-semibold">{hoveredEdge.colTitle}</span>
              {hoveredEdge.coeff !== null && (
                <>
                  <span className={isDark ? "text-zinc-600" : "text-slate-300"}>·</span>
                  <span>
                    Weight: <strong style={{ color: hoveredEdge.stroke }}>{hoveredEdge.coeff}</strong>
                  </span>
                </>
              )}
              <span className={isDark ? "text-zinc-500" : "text-slate-400"}>
                ({hoveredEdge.varName})
              </span>
              <span className={isDark ? "text-zinc-600" : "text-slate-300"}>·</span>
              <span style={{ color: hoveredEdge.stroke }} className="font-medium">
                {hoveredEdge.kindLabel}
              </span>
            </div>
          ) : (
            <p className={`text-center text-[10.5px] ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
              Pill numbers show each assignment&apos;s objective cost/weight (sum of active pills = total objective). Hover any thread for instant details.
            </p>
          )}
        </div>
      </div>
    );
  };

  // Interactive SVG Node-Edge Graph for Graph / Routing / Max-Cut problems
  const renderGraphSvg = () => {
    const nodeCount = gridInfo.is2D ? gridInfo.rows : Math.min(Math.max(decisionItems.length, 3), 16);
    const size = 340;
    const cx = size / 2;
    const cy = size / 2;
    const radius = 122;

    const nodes = Array.from({ length: nodeCount }).map((_, idx) => {
      const angle = (2 * Math.PI * idx) / nodeCount - Math.PI / 2;
      return {
        idx,
        label: gridInfo.is2D ? `${axisLabels.rowLabel} ${idx}` : decisionItems[idx]?.name || `N${idx}`,
        x: cx + radius * Math.cos(angle),
        y: cy + radius * Math.sin(angle),
        selected: gridInfo.is2D ? true : activeSelected.has(decisionItems[idx]?.name || ""),
      };
    });

    const edges: Array<{ from: number; to: number; label: string; highlight: boolean }> = [];
    if (gridInfo.is2D) {
      for (const cell of gridInfo.cells) {
        if (cell.row !== cell.col && activeSelected.has(cell.varName)) {
          edges.push({
            from: cell.row,
            to: cell.col,
            label: cell.coeff !== null ? `${cell.coeff}` : "",
            highlight: true,
          });
        }
      }
    } else {
      // Connect adjacent/cross nodes in partition view
      for (let i = 0; i < nodeCount; i++) {
        const next = (i + 1) % nodeCount;
        const cut = nodes[i].selected !== nodes[next].selected;
        edges.push({ from: i, to: next, label: "", highlight: cut });
      }
    }

    return (
      <div className="w-full flex flex-col items-center">
        <svg viewBox={`0 0 ${size} ${size}`} className="w-full max-w-sm h-auto select-none">
          {edges.map((e, idx) => {
            const a = nodes[e.from];
            const b = nodes[e.to];
            if (!a || !b) return null;
            return (
              <g key={idx}>
                <line
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={
                    e.highlight
                      ? isDark ? "#38bdf8" : "#4f46e5"
                      : isDark ? "rgba(255,255,255,0.12)" : "#CBD5E1"
                  }
                  strokeWidth={e.highlight ? 2.4 : 1.2}
                  strokeDasharray={e.highlight ? undefined : "4 3"}
                />
                {e.label && (
                  <text
                    x={(a.x + b.x) / 2}
                    y={(a.y + b.y) / 2 - 4}
                    textAnchor="middle"
                    fontSize="10"
                    fontFamily="monospace"
                    fill={isDark ? "#38bdf8" : "#4f46e5"}
                  >
                    {e.label}
                  </text>
                )}
              </g>
            );
          })}
          {nodes.map((n) => (
            <g key={n.idx}>
              <circle
                cx={n.x}
                cy={n.y}
                r={18}
                fill={
                  n.selected
                    ? isDark ? "rgba(56,189,248,0.2)" : "#EEF2FF"
                    : isDark ? "#13151C" : "#F8FAFC"
                }
                stroke={
                  n.selected
                    ? isDark ? "#38bdf8" : "#4f46e5"
                    : isDark ? "rgba(255,255,255,0.22)" : "#94A3B8"
                }
                strokeWidth={1.8}
              />
              <text
                x={n.x}
                y={n.y}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize="9.5"
                fontFamily="monospace"
                fontWeight="600"
                fill={isDark ? "#F4F4F5" : "#0F172A"}
              >
                {n.label.slice(0, 6)}
              </text>
            </g>
          ))}
        </svg>
        <p className={`text-[11px] mt-1 ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
          {gridInfo.is2D
            ? "Highlighted edges represent active solver-selected transitions."
            : "Highlighted nodes = selected partition / active set; solid lines = cut edges."}
        </p>
      </div>
    );
  };

  return (
    <div className="space-y-4 font-mono text-xs">
      {/* ── FRAMELESS SINGLE-ROW TOOLBAR (No redundant headline box) ── */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className={`inline-flex items-center p-0.5 rounded-lg border ${
            isDark ? "bg-black/40 border-white/[0.1]" : "bg-slate-100 border-slate-200"
          }`}
        >
            <button
              type="button"
              onClick={() => setViewMode("quantum")}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center space-x-1.5 transition-all cursor-pointer ${
                effectiveViewMode === "quantum"
                  ? isDark
                    ? "bg-sky-500/20 text-sky-300 border border-sky-400/40"
                    : "bg-white text-sky-700 shadow-xs border border-sky-200"
                  : isDark
                  ? "text-zinc-400 hover:text-zinc-200"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>Quantum (D-Wave)</span>
            </button>

            {hasClassical && (
              <>
                <button
                  type="button"
                  onClick={() => setViewMode("classical")}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center space-x-1.5 transition-all cursor-pointer ${
                    effectiveViewMode === "classical"
                      ? isDark
                        ? "bg-violet-500/20 text-violet-300 border border-violet-400/40"
                        : "bg-white text-indigo-700 shadow-xs border border-indigo-200"
                      : isDark
                      ? "text-zinc-400 hover:text-zinc-200"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Cpu className="w-3 h-3" />
                  <span>Classical (OR-Tools)</span>
                </button>

                <button
                  type="button"
                  onClick={() => setViewMode("diff")}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center space-x-1.5 transition-all cursor-pointer ${
                    effectiveViewMode === "diff"
                      ? isDark
                        ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                        : "bg-white text-emerald-700 shadow-xs border border-emerald-200"
                      : isDark
                      ? "text-zinc-400 hover:text-zinc-200"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <GitCompare className="w-3 h-3" />
                  <span>Compare Diff</span>
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              const selectedRows: Array<{
                label: string;
                detail?: string;
                cost?: number | null;
                value?: number | null;
                roi?: number | null;
              }> = [];
              if (gridInfo.is2D) {
                for (let r = 0; r < gridInfo.rows; r++) {
                  for (let c = 0; c < gridInfo.cols; c++) {
                    const cell = gridInfo.cellMap.get(`${r}_${c}`);
                    if (cell && activeSelected.has(cell.varName)) {
                      selectedRows.push({
                        label: `${axisLabels.rowNames[r]} → ${axisLabels.colNames[c]}`,
                        detail: cell.varName,
                        value: cell.coeff,
                      });
                    }
                  }
                }
              } else {
                const primaryCap = (mathModel?.constraints || []).find(
                  (c) => c.op === "<=" && c.rightVal !== null && c.rightVal > 0
                );
                const capCoeffs = primaryCap ? parseObjectiveCoefficients(primaryCap.leftExpr) : {};
                decisionItems.forEach((item, idx) => {
                  const sel = effectiveViewMode === "classical" ? item.cSel : item.qSel;
                  if (!sel) return;
                  const isGenericVar = /^[a-z]+_?\d+$/i.test(item.name);
                  const displayLabel = isGenericVar && itemEntityNoun ? `${itemEntityNoun} ${idx}` : item.name;
                  const cost = capCoeffs[item.name] ?? null;
                  const val = item.coeff !== null ? Math.abs(item.coeff) : null;
                  selectedRows.push({
                    label: displayLabel,
                    detail: item.name,
                    cost,
                    value: val,
                    roi: cost && cost > 0 && val !== null ? val / cost : null,
                  });
                });
              }
              openExecutiveBriefPdf({
                problemTitle,
                problemText,
                mathModel,
                variables,
                feasibilityResults,
                execution,
                penaltyLambda,
                selectedRows,
                excludedCount: Math.max(0, decisionItems.length - selectedRows.length),
                archetypeLabel: archetypeLabel[archetype],
                displayObjective: activeObj,
              });
            }}
            className={`inline-flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-all cursor-pointer active:scale-95 ${
              isDark
                ? "bg-white/[0.06] hover:bg-white/[0.12] border-white/[0.16] text-zinc-100"
                : "bg-slate-900 hover:bg-slate-800 border-slate-900 text-white shadow-xs"
            }`}
            title="Open print-ready Executive Decision Brief (Save as PDF)"
          >
            <FileDown className="w-3.5 h-3.5" />
            <span>Export Brief (PDF)</span>
          </button>
      </div>

      {/* ── COMPACT 1-LINE STATUS RIBBON (Keeps visual diagram above the fold) ── */}
      <div
        className={`rounded-xl border px-3.5 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[11px] ${
          isDark ? "bg-[#0C0D11] border-white/[0.08]" : "bg-slate-50/80 border-slate-200"
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center space-x-1.5">
            <span className={`uppercase text-[10px] tracking-wider ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
              {mathModel?.objectiveSense || "Objective"}:
            </span>
            <strong className={`text-xs ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
              {activeObj !== null ? activeObj.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "—"}
            </strong>
          </span>

          <span className={isDark ? "text-white/[0.12]" : "text-slate-300"}>|</span>

          <span className="inline-flex items-center space-x-1">
            {activeFeasible ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span className="font-semibold text-emerald-400">Feasible</span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                <span className="font-semibold text-amber-400">Violated</span>
              </>
            )}
          </span>

          <span className={isDark ? "text-white/[0.12]" : "text-slate-300"}>|</span>

          <span className={isDark ? "text-zinc-400" : "text-slate-600"}>
            <strong className={isDark ? "text-zinc-100" : "text-slate-900"}>{activeSelected.size}</strong>
            <span> / {decisionItems.length} selected</span>
          </span>
        </div>

        <span className={`font-semibold ${isDark ? "text-sky-300" : "text-indigo-700"}`}>
          {hasClassical &&
          execution.solverComparison?.decision_overlap_pct !== null &&
          execution.solverComparison?.decision_overlap_pct !== undefined
            ? `${execution.solverComparison.decision_overlap_pct.toFixed(0)}% Match`
            : "D-Wave SA"}
        </span>
      </div>

      {/* ── MAIN VISUALIZER BODY ── */}
      {gridInfo.is2D && archetype !== "graph" ? (
        <div
          className={`rounded-xl border p-4 space-y-4 ${
            isDark ? "bg-[#0C0D11] border-white/[0.1]" : "bg-white border-slate-200 shadow-xs"
          }`}
        >
          {/* Sub-view toggle: Matrix Grid vs Bipartite Flow */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center space-x-3 text-[11px]">
              {effectiveViewMode === "diff" ? (
                <>
                  <span className="inline-flex items-center space-x-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-400" />
                    <span className={isDark ? "text-zinc-300" : "text-slate-700"}>Both Match</span>
                  </span>
                  <span className="inline-flex items-center space-x-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-sky-400" />
                    <span className={isDark ? "text-zinc-300" : "text-slate-700"}>Quantum Only</span>
                  </span>
                  <span className="inline-flex items-center space-x-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-violet-400" />
                    <span className={isDark ? "text-zinc-300" : "text-slate-700"}>Classical Only</span>
                  </span>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center space-x-1.5">
                    <span
                      className={`w-2.5 h-2.5 rounded-sm ${
                        effectiveViewMode === "classical" ? "bg-violet-400" : "bg-sky-400"
                      }`}
                    />
                    <span className={isDark ? "text-zinc-300" : "text-slate-700"}>Selected Assignment</span>
                  </span>
                  <span className="inline-flex items-center space-x-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm border border-emerald-400/60 bg-emerald-500/10" />
                    <span className={isDark ? "text-zinc-400" : "text-slate-500"}>Row Min Cost</span>
                  </span>
                </>
              )}
            </div>

            <div
              className={`inline-flex p-0.5 rounded-lg border ${
                isDark ? "bg-black/40 border-white/[0.1]" : "bg-slate-100 border-slate-200"
              }`}
            >
              <button
                type="button"
                onClick={() => setTwoDSubView("grid")}
                className={`px-2 py-1 rounded text-[11px] flex items-center space-x-1 cursor-pointer ${
                  twoDSubView === "grid"
                    ? isDark ? "bg-white/[0.12] text-white" : "bg-white text-slate-900 shadow-xs"
                    : isDark ? "text-zinc-400" : "text-slate-600"
                }`}
              >
                <Grid3X3 className="w-3 h-3" />
                <span>Matrix Grid</span>
              </button>
              <button
                type="button"
                onClick={() => setTwoDSubView("bipartite")}
                className={`px-2 py-1 rounded text-[11px] flex items-center space-x-1 cursor-pointer ${
                  twoDSubView === "bipartite"
                    ? isDark ? "bg-white/[0.12] text-white" : "bg-white text-slate-900 shadow-xs"
                    : isDark ? "text-zinc-400" : "text-slate-600"
                }`}
              >
                <Share2 className="w-3 h-3" />
                <span>Bipartite Flow</span>
              </button>
            </div>
          </div>

          {twoDSubView === "bipartite" ? (
            renderBipartiteSvg()
          ) : (
            <div className="w-full overflow-x-auto">
              <table className="w-full border-collapse text-center">
                <thead>
                  <tr>
                    <th
                      className={`p-2 text-left text-[10px] uppercase tracking-wider border-b ${
                        isDark ? "border-white/[0.08] text-zinc-500" : "border-slate-200 text-slate-500"
                      }`}
                    >
                      {axisLabels.rowLabel} \ {axisLabels.colLabel}
                    </th>
                    {Array.from({ length: gridInfo.cols }).map((_, c) => (
                      <th
                        key={c}
                        className={`p-2 text-[11px] font-semibold border-b ${
                          isDark ? "border-white/[0.08] text-zinc-300" : "border-slate-200 text-slate-700"
                        }`}
                      >
                        {axisLabels.colNames[c] || `${axisLabels.colLabel} ${c}`}
                      </th>
                    ))}
                    <th
                      className={`p-2 text-[10px] uppercase tracking-wider border-b ${
                        isDark ? "border-white/[0.08] text-zinc-500" : "border-slate-200 text-slate-500"
                      }`}
                    >
                      Row Sum
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: gridInfo.rows }).map((_, r) => {
                    const rc = rowCounts[r] ?? 0;
                    const rowOk = rc === 1;
                    return (
                      <tr
                        key={r}
                        className={`border-b ${isDark ? "border-white/[0.05]" : "border-slate-100"}`}
                      >
                        <td
                          className={`p-2 text-left font-semibold whitespace-nowrap ${
                            isDark ? "text-zinc-200" : "text-slate-800"
                          }`}
                        >
                          {axisLabels.rowNames[r] || `${axisLabels.rowLabel} ${r}`}
                        </td>
                        {Array.from({ length: gridInfo.cols }).map((_, c) => {
                          const cell = gridInfo.cellMap.get(`${r}_${c}`);
                          const inQ = cell ? quantumSelected.has(cell.varName) : false;
                          const inC = cell ? classicalSelected.has(cell.varName) : false;
                          const isRowMin =
                            cell && cell.coeff !== null && cell.coeff === rowMinCost[r];

                          let cellClass = isDark
                            ? "bg-white/[0.015] text-zinc-400 border-white/[0.05]"
                            : "bg-slate-50/50 text-slate-500 border-slate-200/70";
                          let badgeText = "";

                          if (effectiveViewMode === "diff") {
                            if (inQ && inC) {
                              cellClass = isDark
                                ? "bg-emerald-500/20 text-emerald-200 border-emerald-400/50 font-bold"
                                : "bg-emerald-50 text-emerald-800 border-emerald-400 font-bold";
                              badgeText = "Q+C";
                            } else if (inQ) {
                              cellClass = isDark
                                ? "bg-sky-500/20 text-sky-200 border-sky-400/60 font-bold"
                                : "bg-sky-50 text-sky-800 border-sky-400 font-bold";
                              badgeText = "Q";
                            } else if (inC) {
                              cellClass = isDark
                                ? "bg-violet-500/20 text-violet-200 border-violet-400/60 font-bold"
                                : "bg-violet-50 text-violet-800 border-violet-400 font-bold";
                              badgeText = "C";
                            }
                          } else {
                            const selected = effectiveViewMode === "classical" ? inC : inQ;
                            if (selected) {
                              cellClass =
                                effectiveViewMode === "classical"
                                  ? isDark
                                    ? "bg-violet-500/25 text-violet-100 border-violet-400/60 font-bold shadow-[inset_0_0_12px_rgba(167,139,250,0.2)]"
                                    : "bg-indigo-100 text-indigo-900 border-indigo-400 font-bold"
                                  : isDark
                                  ? "bg-sky-500/25 text-sky-100 border-sky-400/60 font-bold shadow-[inset_0_0_12px_rgba(56,189,248,0.2)]"
                                  : "bg-sky-100 text-sky-900 border-sky-400 font-bold";
                              badgeText = "✓";
                            } else if (isRowMin) {
                              cellClass = isDark
                                ? "bg-emerald-500/[0.06] text-emerald-300/80 border-emerald-500/25"
                                : "bg-emerald-50/60 text-emerald-700 border-emerald-200";
                            }
                          }

                          return (
                            <td key={c} className="p-1">
                              <div
                                title={
                                  cell
                                    ? `${cell.varName}${cell.coeff !== null ? ` · cost=${cell.coeff}` : ""}`
                                    : undefined
                                }
                                className={`rounded-lg border px-2 py-2 min-w-[52px] transition-all flex flex-col items-center justify-center ${cellClass}`}
                              >
                                <span className="text-xs leading-none">
                                  {cell?.coeff !== null && cell?.coeff !== undefined ? cell.coeff : "·"}
                                </span>
                                {badgeText && (
                                  <span className="text-[9px] mt-1 leading-none opacity-90">
                                    {badgeText}
                                  </span>
                                )}
                              </div>
                            </td>
                          );
                        })}
                        <td className="p-2">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                              rowOk
                                ? isDark
                                  ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30"
                                  : "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : isDark
                                ? "bg-rose-500/15 text-rose-300 border-rose-500/40"
                                : "bg-rose-50 text-rose-700 border-rose-200"
                            }`}
                          >
                            {rc}/1 {rowOk ? "✓" : "✗"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                  {/* Column Headcount / Capacity Audit Row */}
                  <tr>
                    <td
                      className={`p-2 text-left text-[10px] uppercase tracking-wider font-semibold ${
                        isDark ? "text-zinc-500" : "text-slate-500"
                      }`}
                    >
                      {archetype === "scheduling" ? "Headcount" : "Col Sum"}
                    </td>
                    {colCounts.map((cc, c) => {
                      const target = colTargets[c] ?? (archetype === "assignment" ? 1 : null);
                      const ok = target === null ? cc > 0 : cc === target;
                      const pct = target && target > 0 ? Math.min(100, Math.round((cc / target) * 100)) : 100;
                      return (
                        <td key={c} className="p-1.5">
                          <div className="flex flex-col items-center space-y-1">
                            <span
                              className={`text-[10px] font-semibold ${
                                ok
                                  ? isDark ? "text-emerald-300" : "text-emerald-700"
                                  : isDark ? "text-rose-300" : "text-rose-700"
                              }`}
                            >
                              {cc}
                              {target !== null ? `/${target}` : ""} {ok ? "✓" : "✗"}
                            </span>
                            {target !== null && (
                              <div
                                className={`w-10 h-1.5 rounded-full overflow-hidden ${
                                  isDark ? "bg-white/[0.08]" : "bg-slate-200"
                                }`}
                              >
                                <div
                                  style={{ width: `${pct}%` }}
                                  className={`h-full rounded-full ${
                                    ok ? "bg-emerald-400" : "bg-rose-400"
                                  }`}
                                />
                              </div>
                            )}
                          </div>
                        </td>
                      );
                    })}
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : archetype === "graph" ? (
        <div
          className={`rounded-xl border p-4 ${
            isDark ? "bg-[#0C0D11] border-white/[0.1]" : "bg-white border-slate-200 shadow-xs"
          }`}
        >
          {renderGraphSvg()}
        </div>
      ) : (
        /* ── REVAMPED 1D EXECUTIVE VISUALIZER: PACKING BAR + EFFICIENCY SCATTER + TWO-COLUMN DECISION BOARD ── */
        (() => {
          const primaryCap = (mathModel?.constraints || []).find(
            (c) => c.op === "<=" && c.rightVal !== null && c.rightVal > 0
          );
          const capCoeffs = primaryCap ? parseObjectiveCoefficients(primaryCap.leftExpr) : {};
          const capLimit = primaryCap?.rightVal ?? null;

          const palette = [
            "#38bdf8", "#818cf8", "#34d399", "#fbbf24",
            "#f472b6", "#22d3ee", "#a78bfa", "#fb923c",
            "#4ade80", "#60a5fa", "#c084fc", "#2dd4bf",
          ];

          const enriched = decisionItems.map((item, idx) => {
            const selected = effectiveViewMode === "classical" ? item.cSel : item.qSel;
            const isGenericVar = /^[a-z]+_?\d+$/i.test(item.name);
            const displayLabel = isGenericVar && itemEntityNoun ? `${itemEntityNoun} ${idx}` : item.name;
            const value = item.coeff !== null ? Math.abs(item.coeff) : 0;
            const cost = capCoeffs[item.name] !== undefined ? Math.abs(capCoeffs[item.name]) : null;
            const roi = cost !== null && cost > 0 ? value / cost : null;
            return {
              ...item,
              idx,
              selected,
              displayLabel,
              value,
              cost,
              roi,
              color: palette[idx % palette.length],
            };
          });

          const selectedItems = enriched
            .filter((x) => x.selected)
            .sort((a, b) => (b.roi ?? b.value) - (a.roi ?? a.value));
          const excludedItems = enriched
            .filter((x) => !x.selected)
            .sort((a, b) => (b.roi ?? b.value) - (a.roi ?? a.value));

          const hasCostAxis = enriched.some((x) => x.cost !== null && x.cost > 0);
          const totalSelectedValue = selectedItems.reduce((acc, x) => acc + x.value, 0);
          const totalSelectedCost = selectedItems.reduce((acc, x) => acc + (x.cost ?? 0), 0);
          const packingDenom =
            hasCostAxis && capLimit !== null && capLimit > 0
              ? Math.max(capLimit, totalSelectedCost)
              : Math.max(1, totalSelectedValue);
          const headroom =
            hasCostAxis && capLimit !== null ? Math.max(0, round2(capLimit - totalSelectedCost)) : 0;
          const utilPct =
            hasCostAxis && capLimit !== null && capLimit > 0
              ? Math.round((totalSelectedCost / capLimit) * 100)
              : 100;

          const hoveredObj = hovered1DName
            ? enriched.find((x) => x.name === hovered1DName) || null
            : null;

          // Scatter plot geometry
          const svgW = 540;
          const svgH = 220;
          const padL = 48;
          const padR = 24;
          const padT = 18;
          const padB = 34;
          const plotW = svgW - padL - padR;
          const plotH = svgH - padT - padB;
          const maxCost = Math.max(1, ...enriched.map((x) => x.cost ?? 0)) * 1.12;
          const maxVal = Math.max(1, ...enriched.map((x) => x.value)) * 1.12;

          return (
            <div className="space-y-4">
              {/* ── BLOCK 1: STACKED CAPACITY / BUDGET PACKING BAR ── */}
              <div
                className={`rounded-xl border p-4 space-y-3 ${
                  isDark ? "bg-[#0C0D11] border-white/[0.1]" : "bg-white border-slate-200 shadow-xs"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className={`font-semibold text-xs ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                      {hasCostAxis && capLimit !== null
                        ? `Capacity Packing · ${primaryCap?.name || "Primary Cap"}`
                        : "Selected Portfolio Value Share"}
                    </div>
                    <div className={`text-[10.5px] ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                      {hasCostAxis && capLimit !== null
                        ? `${round2(totalSelectedCost)} / ${capLimit} used (${utilPct}%) · ${headroom} headroom remaining`
                        : `${selectedItems.length} selected items contributing ${round2(totalSelectedValue)} total value`}
                    </div>
                  </div>
                  <div className="flex items-center space-x-2">
                    <span
                      className={`text-[10.5px] px-2 py-0.5 rounded-full border font-semibold ${
                        isDark
                          ? "bg-sky-500/10 border-sky-400/30 text-sky-300"
                          : "bg-indigo-50 border-indigo-200 text-indigo-700"
                      }`}
                    >
                      Total Value: {round2(totalSelectedValue)}
                    </span>
                    {hasCostAxis && (
                      <div
                        className={`inline-flex p-0.5 rounded-lg border ${
                          isDark ? "bg-black/40 border-white/[0.1]" : "bg-slate-100 border-slate-200"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setOneDSubView("board")}
                          className={`px-2 py-0.5 rounded text-[10.5px] cursor-pointer ${
                            oneDSubView === "board"
                              ? isDark ? "bg-white/[0.12] text-white" : "bg-white text-slate-900 shadow-xs"
                              : isDark ? "text-zinc-400" : "text-slate-600"
                          }`}
                        >
                          Decision Board
                        </button>
                        <button
                          type="button"
                          onClick={() => setOneDSubView("scatter")}
                          className={`px-2 py-0.5 rounded text-[10.5px] cursor-pointer ${
                            oneDSubView === "scatter"
                              ? isDark ? "bg-white/[0.12] text-white" : "bg-white text-slate-900 shadow-xs"
                              : isDark ? "text-zinc-400" : "text-slate-600"
                          }`}
                        >
                          Efficiency Scatter
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Proportional Stacked Bar */}
                <div
                  className={`w-full h-9 rounded-lg overflow-hidden flex border ${
                    isDark ? "bg-white/[0.04] border-white/[0.1]" : "bg-slate-100 border-slate-200"
                  }`}
                >
                  {selectedItems.map((item) => {
                    const weight = hasCostAxis ? (item.cost ?? 0) : item.value;
                    const widthPct = Math.max(2.5, (weight / packingDenom) * 100);
                    const isHov = hovered1DName === item.name;
                    return (
                      <div
                        key={`pack-${item.name}`}
                        style={{
                          width: `${widthPct}%`,
                          backgroundColor: item.color,
                          opacity: hovered1DName && !isHov ? 0.45 : 0.92,
                          transition: "opacity 120ms ease",
                        }}
                        onMouseEnter={() => setHovered1DName(item.name)}
                        onMouseLeave={() => setHovered1DName((p) => (p === item.name ? null : p))}
                        className="h-full flex items-center justify-center px-1 border-r border-black/25 cursor-pointer overflow-hidden"
                      >
                        {widthPct >= 7 && (
                          <span className="text-[10px] font-bold text-slate-950 truncate">
                            {item.displayLabel.replace(/^[A-Za-z]+\s+/, "#")}
                          </span>
                        )}
                      </div>
                    );
                  })}
                  {hasCostAxis && capLimit !== null && headroom > 0 && (
                    <div
                      style={{ width: `${(headroom / packingDenom) * 100}%` }}
                      className={`h-full flex items-center justify-center text-[9.5px] ${
                        isDark ? "text-zinc-500" : "text-slate-400"
                      }`}
                    >
                      {headroom > capLimit * 0.08 ? `+${headroom}` : ""}
                    </div>
                  )}
                </div>

                {/* Instant 0ms Hover Inspector */}
                <div className="min-h-[26px] flex items-center justify-center">
                  {hoveredObj ? (
                    <div
                      className={`inline-flex flex-wrap items-center gap-2 px-3 py-1 rounded-lg border text-[11px] ${
                        isDark
                          ? "bg-white/[0.05] border-white/[0.15] text-zinc-100"
                          : "bg-slate-50 border-slate-300 text-slate-800"
                      }`}
                    >
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: hoveredObj.color }} />
                      <span className="font-semibold">{hoveredObj.displayLabel}</span>
                      <span className={isDark ? "text-zinc-500" : "text-slate-400"}>({hoveredObj.name})</span>
                      <span>·</span>
                      <span>
                        Value: <strong className="text-sky-400">{hoveredObj.value}</strong>
                      </span>
                      {hoveredObj.cost !== null && (
                        <>
                          <span>·</span>
                          <span>
                            Cost: <strong>{hoveredObj.cost}</strong>
                          </span>
                        </>
                      )}
                      {hoveredObj.roi !== null && (
                        <>
                          <span>·</span>
                          <span>
                            Efficiency: <strong className="text-emerald-400">{hoveredObj.roi.toFixed(2)}×</strong>
                          </span>
                        </>
                      )}
                      <span>·</span>
                      <span className={hoveredObj.selected ? "text-emerald-400 font-semibold" : "text-zinc-400"}>
                        {hoveredObj.selected ? "Selected ✓" : "Excluded"}
                      </span>
                    </div>
                  ) : (
                    <span className={`text-[10.5px] ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                      Hover any colored block or scatter point for instant Cost, Value &amp; ROI details.
                    </span>
                  )}
                </div>
              </div>

              {/* ── BLOCK 2: VALUE VS. COST EFFICIENCY SCATTER PLOT (1-click toggle) ── */}
              {hasCostAxis && oneDSubView === "scatter" && (
                <div
                  className={`rounded-xl border p-4 space-y-2 ${
                    isDark ? "bg-[#0C0D11] border-white/[0.1]" : "bg-white border-slate-200 shadow-xs"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className={`font-semibold text-xs ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                        Value vs. Resource Cost Efficiency Frontier
                      </div>
                      <div className={`text-[10.5px] ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                        Top-left items deliver highest return per unit of capacity consumed
                      </div>
                    </div>
                    <div className="flex items-center space-x-3 text-[10.5px]">
                      <span className="inline-flex items-center space-x-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-sky-400" />
                        <span className={isDark ? "text-zinc-300" : "text-slate-700"}>Selected</span>
                      </span>
                      <span className="inline-flex items-center space-x-1.5">
                        <span className="w-2.5 h-2.5 rounded-full border-2 border-zinc-500" />
                        <span className={isDark ? "text-zinc-400" : "text-slate-500"}>Excluded</span>
                      </span>
                    </div>
                  </div>

                  <div className="w-full overflow-x-auto">
                    <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full max-w-2xl mx-auto h-auto select-none">
                      {/* Gridlines */}
                      {[0.25, 0.5, 0.75, 1].map((frac) => {
                        const y = padT + plotH * (1 - frac);
                        const x = padL + plotW * frac;
                        return (
                          <g key={frac}>
                            <line
                              x1={padL}
                              y1={y}
                              x2={padL + plotW}
                              y2={y}
                              stroke={isDark ? "rgba(255,255,255,0.06)" : "#E2E8F0"}
                              strokeDasharray="3 3"
                            />
                            <text
                              x={padL - 8}
                              y={y}
                              textAnchor="end"
                              dominantBaseline="central"
                              fontSize="9"
                              fontFamily="monospace"
                              fill={isDark ? "#71717A" : "#64748B"}
                            >
                              {Math.round(maxVal * frac)}
                            </text>
                            <line
                              x1={x}
                              y1={padT}
                              x2={x}
                              y2={padT + plotH}
                              stroke={isDark ? "rgba(255,255,255,0.06)" : "#E2E8F0"}
                              strokeDasharray="3 3"
                            />
                            <text
                              x={x}
                              y={padT + plotH + 14}
                              textAnchor="middle"
                              fontSize="9"
                              fontFamily="monospace"
                              fill={isDark ? "#71717A" : "#64748B"}
                            >
                              {Math.round(maxCost * frac)}
                            </text>
                          </g>
                        );
                      })}

                      {/* Axes */}
                      <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke={isDark ? "rgba(255,255,255,0.2)" : "#94A3B8"} />
                      <line x1={padL} y1={padT + plotH} x2={padL + plotW} y2={padT + plotH} stroke={isDark ? "rgba(255,255,255,0.2)" : "#94A3B8"} />
                      <text x={padL + plotW / 2} y={svgH - 4} textAnchor="middle" fontSize="9.5" fontFamily="monospace" fill={isDark ? "#A1A1AA" : "#475569"}>
                        Resource Cost ({primaryCap?.name || "Cap"}) →
                      </text>
                      <text
                        x={12}
                        y={padT + plotH / 2}
                        textAnchor="middle"
                        fontSize="9.5"
                        fontFamily="monospace"
                        fill={isDark ? "#A1A1AA" : "#475569"}
                        transform={`rotate(-90 12 ${padT + plotH / 2})`}
                      >
                        Value ↑
                      </text>

                      {/* Data points */}
                      {enriched.map((item) => {
                        const cx = padL + ((item.cost ?? 0) / maxCost) * plotW;
                        const cy = padT + plotH - (item.value / maxVal) * plotH;
                        const isHov = hovered1DName === item.name;
                        const fill = item.selected
                          ? effectiveViewMode === "diff"
                            ? item.qSel && item.cSel
                              ? "#34d399"
                              : item.qSel
                              ? "#38bdf8"
                              : "#a78bfa"
                            : item.color
                          : isDark
                          ? "#0C0D11"
                          : "#FFFFFF";
                        const stroke = item.selected
                          ? fill
                          : isDark
                          ? "#71717A"
                          : "#94A3B8";
                        return (
                          <g
                            key={`dot-${item.name}`}
                            className="cursor-pointer"
                            onMouseEnter={() => setHovered1DName(item.name)}
                            onMouseLeave={() => setHovered1DName((p) => (p === item.name ? null : p))}
                          >
                            {item.selected && (
                              <circle cx={cx} cy={cy} r={isHov ? 13 : 9} fill={fill} fillOpacity={0.18} />
                            )}
                            <circle
                              cx={cx}
                              cy={cy}
                              r={isHov ? 7 : item.selected ? 5.5 : 4.5}
                              fill={fill}
                              stroke={stroke}
                              strokeWidth={item.selected ? 1.5 : 1.8}
                            />
                            <text
                              x={cx}
                              y={cy - 9}
                              textAnchor="middle"
                              fontSize="9"
                              fontFamily="monospace"
                              fontWeight={item.selected ? "700" : "500"}
                              fill={item.selected ? (isDark ? "#E4E4E7" : "#0F172A") : isDark ? "#71717A" : "#64748B"}
                            >
                              {item.displayLabel.replace(/^[A-Za-z]+\s+/, "#")}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </div>
              )}

              {/* ── BLOCK 3: TWO-COLUMN EXECUTIVE DECISION BOARD (SELECTED VS. EXCLUDED) ── */}
              {(!hasCostAxis || oneDSubView === "board") && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Left Column: Selected Plan */}
                <div
                  className={`rounded-xl border p-3.5 space-y-2.5 ${
                    isDark
                      ? "bg-[#0C0D11] border-sky-400/25"
                      : "bg-white border-indigo-200 shadow-xs"
                  }`}
                >
                  <div className="flex items-center justify-between pb-1.5 border-b border-white/[0.07]">
                    <span className="inline-flex items-center space-x-1.5 font-semibold text-xs text-sky-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Selected Plan ({selectedItems.length})</span>
                    </span>
                    <span className={`text-[10.5px] font-semibold ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                      Sum: {round2(totalSelectedValue)}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {selectedItems.map((item) => (
                      <div
                        key={`sel-${item.name}`}
                        onMouseEnter={() => setHovered1DName(item.name)}
                        onMouseLeave={() => setHovered1DName((p) => (p === item.name ? null : p))}
                        className={`rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          hovered1DName === item.name
                            ? isDark
                              ? "bg-sky-500/20 border-sky-400/60"
                              : "bg-indigo-100/80 border-indigo-400"
                            : isDark
                            ? "bg-sky-500/[0.07] border-sky-400/25"
                            : "bg-indigo-50/60 border-indigo-200/80"
                        }`}
                      >
                        <div className="flex items-center space-x-2 min-w-0">
                          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                          <span className={`font-semibold truncate ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                            {item.displayLabel}
                          </span>
                          {effectiveViewMode === "diff" && item.qSel !== item.cSel && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-400/40">
                              {item.qSel ? "Q Only" : "C Only"}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center space-x-2 shrink-0 text-[11px]">
                          {item.cost !== null && (
                            <span className={isDark ? "text-zinc-400" : "text-slate-500"}>
                              Cost {item.cost}
                            </span>
                          )}
                          <span className={`font-bold ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                            Val {item.value}
                          </span>
                          {item.roi !== null && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-semibold">
                              {item.roi.toFixed(1)}×
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Right Column: Not Selected */}
                <div
                  className={`rounded-xl border p-3.5 space-y-2.5 ${
                    isDark ? "bg-[#0C0D11] border-white/[0.08]" : "bg-slate-50/70 border-slate-200"
                  }`}
                >
                  <div className="flex items-center justify-between pb-1.5 border-b border-white/[0.07]">
                    <span className={`font-semibold text-xs ${isDark ? "text-zinc-400" : "text-slate-600"}`}>
                      Not Selected ({excludedItems.length})
                    </span>
                    <span className={`text-[10.5px] ${isDark ? "text-zinc-500" : "text-slate-400"}`}>
                      Skipped by solver
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {excludedItems.map((item) => (
                      <div
                        key={`exc-${item.name}`}
                        onMouseEnter={() => setHovered1DName(item.name)}
                        onMouseLeave={() => setHovered1DName((p) => (p === item.name ? null : p))}
                        className={`rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          hovered1DName === item.name
                            ? isDark
                              ? "bg-white/[0.07] border-white/[0.2]"
                              : "bg-slate-200/70 border-slate-300"
                            : isDark
                            ? "bg-white/[0.02] border-white/[0.06] opacity-75"
                            : "bg-white border-slate-200/80 opacity-80"
                        }`}
                      >
                        <div className="flex items-center space-x-2 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${isDark ? "bg-zinc-600" : "bg-slate-300"}`} />
                          <span className={`truncate ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                            {item.displayLabel}
                          </span>
                        </div>
                        <div className="flex items-center space-x-2 shrink-0 text-[11px]">
                          {item.cost !== null && (
                            <span className={isDark ? "text-zinc-500" : "text-slate-500"}>
                              Cost {item.cost}
                            </span>
                          )}
                          <span className={isDark ? "text-zinc-400" : "text-slate-600"}>
                            Val {item.value}
                          </span>
                          {item.roi !== null && (
                            <span className={`text-[10px] ${isDark ? "text-zinc-500" : "text-slate-400"}`}>
                              {item.roi.toFixed(1)}×
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              )}
            </div>
          );
        })()
      )}
    </div>
  );
}
