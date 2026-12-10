"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import dynamic from "next/dynamic";
import {
  Code,
  Maximize2,
  Minimize2,
  Sliders,
  Check,
  Copy,
  Plus,
  Trash2,
  Cpu,
  Zap,
  Play,
  RotateCw,
  ChevronDown,
  ChevronUp,
  Terminal,
  FileCode,
  Download,
  Search,
  Layers,
  Sparkles,
  AlertCircle,
  Clock,
  ShieldCheck,
  ExternalLink,
  Send,
  Bot,
  User,
  CornerDownLeft,
  MessageSquare,
  Square,
} from "lucide-react";
import { LatexMath } from "../optimization/LatexMath";
import IdeMarkdownRenderer from "../IdeMarkdownRenderer";
import { VisualPlanView } from "./VisualPlanView";
import { HistoryView } from "./HistoryView";
import { ModelAuditCard } from "./ModelAuditCard";
import type { ComputedModelAudit } from "./modelAudit";
import {
  MathematicalModel,
  OptimizationVariable,
  OptimizationConstraint,
  SolverType,
  ExecutionRun,
  FeasibilityCheckResult,
  QMatrixData,
  SolverExecution,
  SolverRouting,
  LibraryReference,
} from "./types";
import {
  exprToLatex,
  termCount,
  buildFallbackOrtoolsCode,
  buildFallbackCudaqCode,
  classifySolverSide,
  classifyOverallExecution,
  statusToneBadgeClass,
  statusToneTextClass,
  evaluateConstraintsForSolution,
} from "./adapters";

// Dynamically import Monaco Editor to avoid SSR hydration mismatch
const MonacoEditor = dynamic(() => import("@monaco-editor/react"), { ssr: false });

export type WorkbenchTab = "model" | "q_matrix" | "solver" | "feasibility" | "deploy" | "code" | "results" | "visual_plan" | "history";

export interface GuruAiMessage {
  id: string;
  sender: "user" | "assistant";
  text: string;
  timestamp: string;
  suggestedCode?: string | null;
}

export interface EnterpriseWorkbenchProps {
  isDark: boolean;
  mathModel: MathematicalModel;
  onUpdateMathModel: React.Dispatch<React.SetStateAction<MathematicalModel>>;
  variables: OptimizationVariable[];
  onUpdateVariables: React.Dispatch<React.SetStateAction<OptimizationVariable[]>>;
  selectedSolver: SolverType;
  onSelectSolver: (solver: SolverType) => void;
  feasibilityResults: FeasibilityCheckResult[];
  penaltyLambda: number;
  onChangePenaltyLambda: (val: number) => void;
  generatedCode: string;
  onChangeCode: (code: string) => void;
  ortoolsCode?: string;
  onChangeOrtoolsCode?: (code: string) => void;
  cudaqCode?: string;
  onChangeCudaqCode?: (code: string) => void;
  executionHistory: ExecutionRun[];
  onRestoreRun: (run: ExecutionRun) => void;
  onReSolve: () => void;
  onStopSolving?: () => void;
  isSolving: boolean;
  isDemo?: boolean;
  libraryReference?: LibraryReference | null;
  terminalRunSeq?: number;
  onOpenDeploy?: () => void;
  projectId?: string;
  problemTitle?: string;
  problemText?: string;

  // Real data integration
  qMatrix?: QMatrixData | null;
  solverRouting?: SolverRouting | null;
  execution?: SolverExecution | null;
  onUpdateExecution?: (updater: (prev: SolverExecution | null) => SolverExecution | null) => void;
  terminalLogs?: string[];
  onUpdateTerminalLogs?: (updater: (prev: string[]) => string[]) => void;
  requestedTab?: { tab: WorkbenchTab; seq: number } | null;
  modelAudit?: ComputedModelAudit | null;
  onConfirmAudit?: () => void;
  onAuditCorrection?: (note: string) => void;
}

const AVAILABLE_SOLVERS: Array<{
  id: SolverType;
  name: string;
  category: string;
  description: string;
  badge: string;
}> = [
  {
    id: "dwave_sa",
    name: "D-Wave Simulated Annealer",
    category: "Classical Sampler",
    description: "Thermal sampling algorithm simulating quantum fluctuations across 1,000 reads.",
    badge: "Fast & robust",
  },
  {
    id: "dwave_advantage",
    name: "D-Wave Advantage 4.1 QPU",
    category: "Pure Quantum Hardware",
    description: "Direct superconducting quantum annealing processor with Pegasus topology.",
    badge: "Physical QPU",
  },
  {
    id: "dwave_cqm",
    name: "D-Wave Hybrid CQM Solver",
    category: "Quantum-Classical Hybrid",
    description: "Constrained Quadratic Model cloud portfolio solver handling mixed discrete bounds.",
    badge: "Hybrid cloud",
  },
  {
    id: "ortools_classical",
    name: "Classical Exact Solver (OR-Tools / CBC)",
    category: "Mathematical Programming",
    description: "Branch-and-cut linear programming engine for deterministic global optima verification.",
    badge: "Deterministic",
  },
  {
    id: "cudaq_qaoa",
    name: "NVIDIA CUDA-Q (QAOA)",
    category: "Gate-Based Quantum (GPU)",
    description: "Pauli-Z Ising SpinOperator compiled for GPU-accelerated QAOA circuits (≤20q CPU, ≤30q NVIDIA GPU).",
    badge: "CUDA-Q",
  },
];

const QMATRIX_DOM_GRID_LIMIT = 32;
const COUPLINGS_PAGE_SIZE = 150;

const QMatrixCanvas = React.memo(function QMatrixCanvas({
  qMatrix,
  matrixMap,
  maxMagnitude,
  selectedCell,
  onSelectCell,
}: {
  qMatrix: QMatrixData;
  matrixMap: Map<string, number>;
  maxMagnitude: number;
  selectedCell: { i: number; j: number; val: number } | null;
  onSelectCell: (cell: { i: number; j: number; val: number }) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const size = Math.max(1, qMatrix.size);
  const canvasPx = Math.min(520, Math.max(280, size * 3));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    canvas.width = Math.round(canvasPx * dpr);
    canvas.height = Math.round(canvasPx * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = "#090A0D";
    ctx.fillRect(0, 0, canvasPx, canvasPx);

    const cellPx = canvasPx / size;
    const drawPx = Math.max(1.25, cellPx);

    // Subtle diagonal guide
    ctx.strokeStyle = "rgba(56, 189, 248, 0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(canvasPx, canvasPx);
    ctx.stroke();

    // Draw all non-zero symmetric entries in O(nnz)
    for (const e of qMatrix.entries) {
      const val = e.value;
      if (val === 0) continue;
      const intensity = Math.min(1, Math.abs(val) / maxMagnitude);
      const alpha = Math.max(0.22, intensity * 0.9);
      ctx.fillStyle = val > 0 ? `rgba(245, 158, 11, ${alpha})` : `rgba(56, 189, 248, ${alpha})`;
      ctx.fillRect(e.j * cellPx, e.i * cellPx, drawPx, drawPx);
      if (e.i !== e.j) {
        ctx.fillRect(e.i * cellPx, e.j * cellPx, drawPx, drawPx);
      }
    }

    // Highlight selected cell
    if (selectedCell && selectedCell.i < size && selectedCell.j < size) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
      ctx.lineWidth = 1.5;
      const box = Math.max(4, cellPx);
      ctx.strokeRect(
        selectedCell.j * cellPx - (box - cellPx) / 2,
        selectedCell.i * cellPx - (box - cellPx) / 2,
        box,
        box
      );
    }
  }, [qMatrix, maxMagnitude, selectedCell, size, canvasPx]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const col = Math.min(size - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * size)));
    const row = Math.min(size - 1, Math.max(0, Math.floor(((e.clientY - rect.top) / rect.height) * size)));
    const val = matrixMap.get(`${row}_${col}`) ?? matrixMap.get(`${col}_${row}`) ?? 0;
    onSelectCell({ i: row, j: col, val });
  };

  return (
    <div className="flex flex-col items-center gap-2 border border-white/[0.06] rounded-lg p-3 bg-[#090A0D]">
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        style={{ width: `${canvasPx}px`, height: `${canvasPx}px`, maxWidth: "100%" }}
        className="cursor-crosshair rounded border border-white/[0.06] aspect-square"
        title="Click any cell to inspect Q[i, j]"
      />
      <p className="text-[10px] font-mono text-zinc-500">
        Canvas heatmap ({size}×{size} · {qMatrix.entries.length.toLocaleString()} non-zero entries) — click any cell to inspect
      </p>
    </div>
  );
});

export function EnterpriseWorkbench({
  isDark,
  mathModel,
  onUpdateMathModel,
  variables,
  onUpdateVariables,
  selectedSolver,
  onSelectSolver,
  feasibilityResults,
  penaltyLambda,
  onChangePenaltyLambda,
  generatedCode,
  onChangeCode,
  ortoolsCode = "",
  onChangeOrtoolsCode,
  cudaqCode = "",
  onChangeCudaqCode,
  executionHistory,
  onRestoreRun,
  onReSolve,
  onStopSolving,
  isSolving,
  isDemo = false,
  libraryReference = null,
  terminalRunSeq = 0,
  onOpenDeploy,
  projectId = "default",
  problemTitle = "Optimization Problem",
  problemText = "",
  qMatrix = null,
  solverRouting = null,
  execution = null,
  onUpdateExecution,
  terminalLogs: externalTerminalLogs,
  onUpdateTerminalLogs,
  requestedTab = null,
  modelAudit = null,
  onConfirmAudit,
  onAuditCorrection,
}: EnterpriseWorkbenchProps) {
  const [activeTab, setActiveTab] = useState<WorkbenchTab>(requestedTab?.tab ?? "code");
  const [showQuboDrawer, setShowQuboDrawer] = useState<boolean>(false);
  const [activeCodeFile, setActiveCodeFile] = useState<"solution.py" | "ortools_baseline.py" | "cudaq_qaoa.py">("solution.py");
  const [resultVarFilter, setResultVarFilter] = useState<"active" | "all">("active");

  // Jump to explicitly requested tab (e.g. "Open Visual Plan" from Copilot card)
  useEffect(() => {
    if (requestedTab?.tab) {
      setActiveTab(requestedTab.tab);
    }
  }, [requestedTab?.seq, requestedTab?.tab]);

  const handleSelectTab = (tab: WorkbenchTab) => {
    setActiveTab(tab);
  };

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Constraint creation modal state
  const [showAddConstraint, setShowAddConstraint] = useState(false);
  const [newConstraintName, setNewConstraintName] = useState("");
  const [newConstraintExpr, setNewConstraintExpr] = useState("");
  const [newConstraintOp, setNewConstraintOp] = useState<"<=" | ">=" | "==">("<=");
  const [newConstraintRhs, setNewConstraintRhs] = useState("0");

  // Terminal state
  const [showTerminal, setShowTerminal] = useState(false);
  const [localTerminalLogs, setLocalTerminalLogs] = useState<string[]>([]);
  const terminalLogs = externalTerminalLogs ?? localTerminalLogs;
  const setTerminalLogs = (updater: (prev: string[]) => string[]) => {
    if (onUpdateTerminalLogs) {
      onUpdateTerminalLogs(updater);
    } else {
      setLocalTerminalLogs(updater);
    }
  };

  // Auto-open Terminal whenever a solver run is triggered from the top Solve menu
  useEffect(() => {
    if (terminalRunSeq > 0) {
      setShowTerminal(true);
    }
  }, [terminalRunSeq]);

  // ── Guru AI Agent State & Handlers ──
  const [guruAiMessages, setGuruAiMessages] = useState<GuruAiMessage[]>([]);
  const [guruAiInput, setGuruAiInput] = useState("");
  const [isGuruAiThinking, setIsGuruAiThinking] = useState(false);
  const guruAbortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const handleStopGuruAi = () => {
    if (guruAbortRef.current) {
      guruAbortRef.current.abort();
      guruAbortRef.current = null;
    }
    setIsGuruAiThinking(false);
  };

  // Guru AI quick prompt templates
  const GURU_QUICK_PROMPTS = useMemo(() => [
    { label: "Quantum vs. OR-Tools", query: "Compare the D-Wave QUBO solution against the Google OR-Tools CP-SAT solution and explain which is better and why." },
    { label: "Why these variables?", query: "Why did the solver pick these specific variables?" },
    { label: "Calibrate penalty λ", query: `Is penalty stiffness λ = ${(typeof penaltyLambda === "number" ? penaltyLambda : 1.0).toFixed(1)} calibrated properly for these constraints?` },
  ], [penaltyLambda]);

  // Restore or initialize conversation on project change
  const guruConvIdRef = useRef<string>("");
  const mintConversationId = () =>
    `conv_${typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "").slice(0, 16) : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`}`;

  useEffect(() => {
    try {
      const convKey = `qg_guru_ai_conv_${projectId}`;
      const existingConv = localStorage.getItem(convKey);
      if (existingConv && /^[A-Za-z0-9_-]{8,64}$/.test(existingConv)) {
        guruConvIdRef.current = existingConv;
      } else {
        const freshConv = mintConversationId();
        guruConvIdRef.current = freshConv;
        localStorage.setItem(convKey, freshConv);
      }

      const storageKey = `qg_guru_ai_messages_${projectId}`;
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setGuruAiMessages(parsed);
          return;
        }
      }
    } catch {}
    setGuruAiMessages([]);
  }, [projectId]);

  // Persist messages to localStorage
  useEffect(() => {
    if (guruAiMessages.length > 0) {
      try {
        localStorage.setItem(`qg_guru_ai_messages_${projectId}`, JSON.stringify(guruAiMessages));
      } catch {}
    }
  }, [guruAiMessages, projectId]);

  // Scroll to bottom of chat when new message arrives
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [guruAiMessages, isGuruAiThinking]);

  const handleClearGuruAi = () => {
    setGuruAiMessages([]);
    const freshConv = mintConversationId();
    guruConvIdRef.current = freshConv;
    try {
      localStorage.removeItem(`qg_guru_ai_messages_${projectId}`);
      localStorage.setItem(`qg_guru_ai_conv_${projectId}`, freshConv);
    } catch {}
  };

  const handleSendGuruAiMessage = async (queryText?: string) => {
    const textToSend = (queryText ?? guruAiInput).trim();
    if (!textToSend || isGuruAiThinking) return;

    const userMsg: GuruAiMessage = {
      id: `user_${Date.now()}`,
      sender: "user",
      text: textToSend,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };

    setGuruAiMessages((prev) => [...prev, userMsg]);
    setGuruAiInput("");
    if (isDemo) {
      setGuruAiMessages((prev) => [
        ...prev,
        {
          id: `demo_${Date.now()}`,
          sender: "assistant",
          text: "Demo accounts are view-only. Guru AI and quantum simulators are disabled in preview mode — contact an administrator to unlock full access.",
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        },
      ]);
      return;
    }

    setIsGuruAiThinking(true);

    if (guruAbortRef.current) {
      guruAbortRef.current.abort();
    }
    const controller = new AbortController();
    guruAbortRef.current = controller;

    try {
      // Build structured contextual summary of the current optimization problem (passed in execution_context, NOT inside user_message)
      const contextSummary = `
Problem Title: "${problemTitle}" (Project ID: ${projectId})
Objective Sense: ${mathModel?.objectiveSense || "Minimize"}
Objective Expression: ${mathModel?.objectiveExpr || "0.0"}
Decision Variables (${variables.length}): ${variables.map((v) => `${v.name} (${v.varType})`).join(", ") || "None"}
Penalty Multiplier (λ): ${penaltyLambda}
Active Constraints (${mathModel?.constraints?.length || 0}):
${(mathModel?.constraints || []).map((c, idx) => `  ${idx + 1}. [${c.name}] ${c.leftExpr} ${c.op} ${c.rightVal ?? 0}`).join("\n") || "  (None)"}
${
  execution
    ? `Latest Solver Execution (dwave_simulator):
  - Energy: ${execution.energy}
  - Objective Value: ${execution.objectiveValue}
  - Feasible: ${execution.feasible}
  - Selected Variables: ${execution.selectedVariables?.join(", ") || "None"}
  - Variable Values: ${JSON.stringify(execution.solution || {})}
${
  execution.solverComparison
    ? `Parallel Quantum vs. Classical (Google OR-Tools CP-SAT) Benchmark:
  - Verdict: ${execution.solverComparison.verdict_badge}
  - Optimality Gap (%): ${execution.solverComparison.optimality_gap_pct}
  - Decision Overlap (%): ${execution.solverComparison.decision_overlap_pct}
  - Quantum (D-Wave QUBO): Objective=${execution.solverComparison.quantum.objective_value}, Feasible=${execution.solverComparison.quantum.feasible}, Constraints=${execution.solverComparison.quantum.constraints_satisfied}/${execution.solverComparison.quantum.constraints_total}, Time=${execution.solverComparison.quantum.solve_time_ms}ms, Selected=${execution.solverComparison.quantum.selected_variables?.join(", ") || "None"}
  - Classical (Google OR-Tools CP-SAT): Status=${execution.solverComparison.classical.status}, Objective=${execution.solverComparison.classical.objective_value}, Feasible=${execution.solverComparison.classical.feasible}, Constraints=${execution.solverComparison.classical.constraints_satisfied}/${execution.solverComparison.classical.constraints_total}, Time=${execution.solverComparison.classical.solve_time_ms}ms, Selected=${execution.solverComparison.classical.selected_variables?.join(", ") || "None"}
  - Benchmark Summary: ${execution.solverComparison.summary}`
    : ""
}`
    : "Latest Solver Execution: Not yet executed."
}
${
  feasibilityResults.length > 0
    ? `Feasibility Audit:
${feasibilityResults.map((f) => `  - [${f.name}] satisfied: ${f.satisfied}, LHS: ${f.computedLhs}, RHS: ${f.rhs}, slack: ${f.slack}`).join("\n")}`
    : ""
}
`.trim();

      if (!guruConvIdRef.current) {
        guruConvIdRef.current = mintConversationId();
      }

      const res = await fetch("/api/ide/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          project_id: projectId,
          conversation_id: guruConvIdRef.current,
          user_message: textToSend,
          active_file: "solution.py",
          file_content: generatedCode,
          target_backend: "dwave_simulator",
          optimization_level: 2,
          model_engine: "groq",
          terminal_output: terminalLogs.slice(-10).join("\n"),
          execution_context: {
            workspace_mode: "enterprise_workbench",
            workspace_summary: contextSummary,
            problem_title: problemTitle,
            project_id: projectId,
            math_model: mathModel,
            penalty_lambda: penaltyLambda,
            variables: variables,
            execution: execution,
            feasibility: feasibilityResults,
          },
        }),
      });

      const data = await res.json();
      const aiText = data.response_text || data.scientific_verdict || "No response received from Guru AI agent.";
      const suggestedCode = data.updated_code || null;

      const aiMsg: GuruAiMessage = {
        id: `ai_${Date.now()}`,
        sender: "assistant",
        text: aiText,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        suggestedCode,
      };

      setGuruAiMessages((prev) => [...prev, aiMsg]);
    } catch (err: any) {
      const isAbort = err?.name === "AbortError" || controller.signal.aborted;
      const errMsg: GuruAiMessage = {
        id: `err_${Date.now()}`,
        sender: "assistant",
        text: isAbort
          ? `_Request terminated by user._`
          : `**Connection Error:** Unable to reach Guru AI engine (${err.message}). Please ensure the backend service is running.`,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };
      setGuruAiMessages((prev) => [...prev, errMsg]);
    } finally {
      if (guruAbortRef.current === controller) {
        guruAbortRef.current = null;
      }
      setIsGuruAiThinking(false);
    }
  };

  // Q Matrix Tab Filter & Search State
  const [qSearch, setQSearch] = useState("");
  const [qFilterKind, setQFilterKind] = useState<"all" | "decision" | "slack">("all");
  const [selectedCell, setSelectedCell] = useState<{ i: number; j: number; val: number } | null>(null);
  const [visibleCouplingCount, setVisibleCouplingCount] = useState(COUPLINGS_PAGE_SIZE);

  useEffect(() => {
    setVisibleCouplingCount(COUPLINGS_PAGE_SIZE);
  }, [qSearch, qFilterKind, qMatrix]);

  // Precomputed lookup map and max magnitude for Q Matrix heatmap
  const { matrixMap, maxMagnitude, sortedEntries } = useMemo(() => {
    const map = new Map<string, number>();
    let maxMag = 0.0001;
    const entries = qMatrix?.entries || [];

    for (const e of entries) {
      map.set(`${e.i}_${e.j}`, e.value);
      const mag = Math.abs(e.value);
      if (mag > maxMag) maxMag = mag;
    }

    const sorted = [...entries].sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

    return { matrixMap: map, maxMagnitude: maxMag, sortedEntries: sorted };
  }, [qMatrix]);

  // Filtered couplings table rows
  const filteredCouplings = useMemo(() => {
    if (!qMatrix) return [];
    const query = qSearch.trim().toLowerCase();
    return sortedEntries.filter((e) => {
      const varA = qMatrix.variables[e.i];
      const varB = qMatrix.variables[e.j];
      if (qFilterKind === "decision" && (varA?.kind !== "decision" || varB?.kind !== "decision")) {
        return false;
      }
      if (qFilterKind === "slack" && varA?.kind !== "slack" && varB?.kind !== "slack") {
        return false;
      }
      if (!query) return true;
      const nameA = varA?.name?.toLowerCase() || "";
      const nameB = varB?.name?.toLowerCase() || "";
      return nameA.includes(query) || nameB.includes(query) || `${e.i}` === query || `${e.j}` === query;
    });
  }, [sortedEntries, qMatrix, qSearch, qFilterKind]);

  // Copy helper
  const handleCopy = (text: string, key: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  // Export Q-matrix as CSV
  const handleExportCsv = () => {
    if (!qMatrix) return;
    const lines = ["row_i,col_j,var_i,var_j,type,coupling_weight"];
    for (const e of qMatrix.entries) {
      const varA = qMatrix.variables[e.i]?.name || `q_${e.i}`;
      const varB = qMatrix.variables[e.j]?.name || `q_${e.j}`;
      const type = e.i === e.j ? "linear_bias" : "quadratic_coupling";
      lines.push(`${e.i},${e.j},${varA},${varB},${type},${e.value}`);
    }
    const csvContent = lines.join("\n");
    handleCopy(csvContent, "csv_copied");
  };

  // Export Q-matrix as JSON download
  const handleDownloadJson = () => {
    if (!qMatrix) return;
    const jsonStr = JSON.stringify(qMatrix, null, 2);
    const blob = new Blob([jsonStr], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `qubo_matrix_${projectId || "model"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleToggleSense = () => {
    onUpdateMathModel((prev) => ({
      ...prev,
      objectiveSense: prev.objectiveSense === "Minimize" ? "Maximize" : "Minimize",
    }));
  };

  const handleAddConstraint = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newConstraintName.trim() || !newConstraintExpr.trim()) return;
    const newConst: OptimizationConstraint = {
      id: `c_${Date.now()}`,
      name: newConstraintName.trim(),
      leftExpr: newConstraintExpr.trim(),
      op: newConstraintOp,
      rightVal: parseFloat(newConstraintRhs) || 0,
    };
    onUpdateMathModel((prev) => ({
      ...prev,
      constraints: [...prev.constraints, newConst],
    }));
    setNewConstraintName("");
    setNewConstraintExpr("");
    setShowAddConstraint(false);
  };

  const handleDeleteConstraint = (id: string) => {
    onUpdateMathModel((prev) => ({
      ...prev,
      constraints: prev.constraints.filter((c) => c.id !== id),
    }));
  };

  // Synthesize deterministic Google OR-Tools CP-SAT script client-side if loading a historical project saved before the OR-Tools update
  const synthesizedOrtoolsCode = useMemo(() => {
    const existing = ortoolsCode || execution?.ortoolsCode || execution?.solverComparison?.classical?.code || "";
    if (existing.trim()) return existing;
    return buildFallbackOrtoolsCode(variables, mathModel);
  }, [ortoolsCode, execution, variables, mathModel]);

  // Synthesize deterministic NVIDIA CUDA-Q (QAOA) script from Q-matrix if backend predates cudaq_code
  const synthesizedCudaqCode = useMemo(() => {
    if (cudaqCode && cudaqCode.trim()) return cudaqCode;
    return buildFallbackCudaqCode(qMatrix, variables, penaltyLambda);
  }, [cudaqCode, qMatrix, variables, penaltyLambda]);

  const activeEditorCode =
    activeCodeFile === "ortools_baseline.py"
      ? synthesizedOrtoolsCode
      : activeCodeFile === "cudaq_qaoa.py"
      ? synthesizedCudaqCode
      : generatedCode;

  // Debounce Monaco onChange into parent project state (250ms) so typing in large scripts stays 60fps
  const [editorDraft, setEditorDraft] = useState<string>(activeEditorCode);
  const editorDraftRef = useRef<string>(activeEditorCode);
  const lastCommittedCodeRef = useRef<string | null>(null);
  const codeContextKeyRef = useRef<string>(`${projectId}::${activeCodeFile}`);
  const codeChangeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCodeEditRef = useRef<{
    file: "solution.py" | "ortools_baseline.py" | "cudaq_qaoa.py";
    value: string;
  } | null>(null);
  const onChangeCodeRef = useRef(onChangeCode);
  const onChangeOrtoolsCodeRef = useRef(onChangeOrtoolsCode);
  const onChangeCudaqCodeRef = useRef(onChangeCudaqCode);
  onChangeCodeRef.current = onChangeCode;
  onChangeOrtoolsCodeRef.current = onChangeOrtoolsCode;
  onChangeCudaqCodeRef.current = onChangeCudaqCode;

  const flushPendingCodeEdit = () => {
    if (codeChangeTimerRef.current) {
      clearTimeout(codeChangeTimerRef.current);
      codeChangeTimerRef.current = null;
    }
    const pending = pendingCodeEditRef.current;
    if (!pending) return;
    pendingCodeEditRef.current = null;
    lastCommittedCodeRef.current = pending.value;
    if (pending.file === "ortools_baseline.py") {
      onChangeOrtoolsCodeRef.current?.(pending.value);
    } else if (pending.file === "cudaq_qaoa.py") {
      onChangeCudaqCodeRef.current?.(pending.value);
    } else {
      onChangeCodeRef.current(pending.value);
    }
  };

  useEffect(() => {
    const nextKey = `${projectId}::${activeCodeFile}`;
    const prevKey = codeContextKeyRef.current;
    if (nextKey !== prevKey) {
      // Flush pending edits only if switching files within the same project
      if (prevKey.startsWith(`${projectId}::`)) {
        flushPendingCodeEdit();
      } else {
        if (codeChangeTimerRef.current) {
          clearTimeout(codeChangeTimerRef.current);
          codeChangeTimerRef.current = null;
        }
        pendingCodeEditRef.current = null;
      }
      codeContextKeyRef.current = nextKey;
      lastCommittedCodeRef.current = null;
      editorDraftRef.current = activeEditorCode;
      setEditorDraft(activeEditorCode);
      return;
    }

    // Ignore echoes of our own debounced commits so we never clobber in-flight keystrokes
    if (activeEditorCode === editorDraftRef.current || activeEditorCode === lastCommittedCodeRef.current) {
      return;
    }
    if (codeChangeTimerRef.current) {
      clearTimeout(codeChangeTimerRef.current);
      codeChangeTimerRef.current = null;
    }
    pendingCodeEditRef.current = null;
    editorDraftRef.current = activeEditorCode;
    setEditorDraft(activeEditorCode);
  }, [activeEditorCode, activeCodeFile, projectId]);

  useEffect(() => {
    return () => {
      flushPendingCodeEdit();
    };
  }, []);

  const handleDebouncedEditorChange = (val: string | undefined) => {
    const next = val || "";
    editorDraftRef.current = next;
    setEditorDraft(next);
    pendingCodeEditRef.current = { file: activeCodeFile, value: next };
    if (codeChangeTimerRef.current) {
      clearTimeout(codeChangeTimerRef.current);
    }
    codeChangeTimerRef.current = setTimeout(() => {
      flushPendingCodeEdit();
    }, 250);
  };

  // Live-update penalty λ inside solution.py whenever the user edits λ
  const handleInlinePenaltyChange = (nextLambda: number) => {
    const safeLambda = Number.isFinite(nextLambda) && nextLambda > 0 ? nextLambda : 1.0;
    onChangePenaltyLambda(safeLambda);
    if (generatedCode?.trim()) {
      const updatedQubo = generatedCode
        .replace(/Q\s*=\s*Q_cost\s*\+\s*[\d.]+\s*\*\s*Q_con/g, `Q = Q_cost + ${safeLambda} * Q_con`)
        .replace(/offset\s*=\s*offset_cost\s*\+\s*[\d.]+\s*\*\s*offset_con/g, `offset = offset_cost + ${safeLambda} * offset_con`)
        .replace(/penalty_lambda\s*=\s*[\d.]+/g, `penalty_lambda = ${safeLambda}`);
      if (updatedQubo !== generatedCode) {
        onChangeCode(updatedQubo);
      }
    }
  };

  // Monaco theme registration
  const handleBeforeMount = (monaco: any) => {
    monaco.editor.defineTheme("quantum-dark", {
      base: "vs-dark",
      inherit: true,
      rules: [
        { token: "comment", foreground: "64748B", fontStyle: "italic" },
        { token: "keyword", foreground: "38BDF8", fontStyle: "bold" },
        { token: "keyword.python", foreground: "38BDF8", fontStyle: "bold" },
        { token: "string", foreground: "34D399" },
        { token: "string.escape", foreground: "F59E0B" },
        { token: "number", foreground: "F472B6" },
        { token: "type", foreground: "A78BFA" },
        { token: "identifier", foreground: "F1F5F9" },
        { token: "delimiter", foreground: "94A3B8" },
        { token: "operator", foreground: "38BDF8" },
      ],
      colors: {
        "editor.background": "#090A0D",
        "editor.foreground": "#F1F5F9",
        "editor.lineHighlightBackground": "#11141A",
        "editor.lineHighlightBorder": "#00000000",
        "editorLineNumber.foreground": "#475569",
        "editorLineNumber.activeForeground": "#38BDF8",
        "editorIndentGuide.background1": "#1E293B",
        "editorIndentGuide.activeBackground1": "#38BDF8",
        "editorCursor.foreground": "#38BDF8",
        "editor.selectionBackground": "#0284C740",
        "editor.inactiveSelectionBackground": "#0284C720",
        "scrollbarSlider.background": "#33415530",
        "scrollbarSlider.hoverBackground": "#47556950",
      },
    });

    monaco.editor.defineTheme("quantum-light", {
      base: "vs",
      inherit: true,
      rules: [
        { token: "comment", foreground: "94A3B8", fontStyle: "italic" },
        { token: "keyword", foreground: "6D28D9", fontStyle: "bold" },
        { token: "keyword.python", foreground: "6D28D9", fontStyle: "bold" },
        { token: "string", foreground: "059669" },
        { token: "number", foreground: "0891B2" },
        { token: "type.identifier", foreground: "2563EB" },
        { token: "identifier", foreground: "1E293B" },
      ],
      colors: {
        "editor.background": "#FFFFFF",
        "editor.foreground": "#1E293B",
        "editorLineNumber.foreground": "#94A3B8",
        "editorLineNumber.activeForeground": "#4F46E5",
        "editor.lineHighlightBackground": "#F1F5F9",
        "editor.lineHighlightBorder": "#E2E8F0",
        "editor.selectionBackground": "#E0E7FF",
        "editorCursor.foreground": "#4F46E5",
      },
    });
  };

  // Live-evaluated feasibility rows (auto-evaluates against execution.solution even for previously solved projects)
  const resolvedFeasibilityResults = useMemo(() => {
    const hasEvaluated = feasibilityResults.some((r) => r.computedLhs !== null);
    if (hasEvaluated) return feasibilityResults;
    const sol = execution?.solution;
    const hasSol = Boolean(sol && Object.keys(sol).length > 0);
    if (!hasSol || !sol) return feasibilityResults;
    return evaluateConstraintsForSolution(
      mathModel?.constraints || [],
      feasibilityResults,
      sol
    ).results;
  }, [feasibilityResults, execution?.solution, mathModel?.constraints]);

  // Feasibility status badge calculation
  const allConstraintsSatisfied =
    resolvedFeasibilityResults.length > 0 &&
    resolvedFeasibilityResults.every((r) => r.satisfied === true);
  const anyConstraintViolated =
    resolvedFeasibilityResults.length > 0 &&
    resolvedFeasibilityResults.some((r) => r.satisfied === false);
  const satisfiedConstraintsCount = resolvedFeasibilityResults.filter(
    (r) => r.satisfied === true
  ).length;

  // Formatted LaTeX for objective & QUBO Hamiltonian
  const renderedObjectiveLatex = useMemo(() => {
    if (!mathModel?.objectiveExpr) return "";
    const senseCmd = (mathModel.objectiveSense || "Minimize").toLowerCase() === "maximize" ? "\\max" : "\\min";
    const nVars = variables.length;
    const domainSub = nVars > 0 ? `\\mathbf{x} \\in \\{0,1\\}^{${nVars}}` : "\\mathbf{x}";
    const latexExpr = exprToLatex(mathModel.objectiveExpr, 5);
    return `${senseCmd}_{${domainSub}} \\;\\; \\mathcal{H}_{\\text{obj}}(\\mathbf{x}) = ${latexExpr}`;
  }, [mathModel?.objectiveExpr, mathModel?.objectiveSense, variables.length]);

  const renderedHamiltonianLatex = useMemo(() => {
    const nCons = mathModel?.constraints?.length || 0;
    if (!mathModel?.objectiveExpr || nCons === 0) return "";
    const lam = Number.isInteger(penaltyLambda) ? String(penaltyLambda) : penaltyLambda.toFixed(1);
    return `\\mathcal{H}_{\\text{QUBO}}(\\mathbf{x}) = \\mathcal{H}_{\\text{obj}}(\\mathbf{x}) + ${lam} \\sum_{k=1}^{${nCons}} P_k(\\mathbf{x})`;
  }, [mathModel?.objectiveExpr, mathModel?.constraints?.length, penaltyLambda]);

  const objectiveTermCount = useMemo(
    () => (mathModel?.objectiveExpr ? termCount(mathModel.objectiveExpr) : 0),
    [mathModel?.objectiveExpr]
  );
  const [showAllConstraints, setShowAllConstraints] = useState(false);

  return (
    <div className="w-full h-full min-w-0 max-w-full flex flex-row min-h-0 overflow-hidden font-mono text-xs">
      {/* ── LEFT PANE: All Tabs (Left 65%) ── */}
      <div
        style={{
          width: "65%",
          minWidth: 0,
          maxWidth: "65%",
          flexBasis: "65%",
          flexGrow: 1,
          flexShrink: 0,
        }}
        className={`h-full flex flex-col min-w-0 border-r overflow-hidden enterprise-bg-layer-1 ${
          isDark ? "border-white/[0.08]" : "border-slate-200"
        }`}
      >
        {/* Tab Navigation Strip */}
        <div
          style={{
            backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
          }}
          className={`w-full min-w-0 h-11 px-2 sm:px-3 border-b flex items-center justify-between text-xs font-mono shrink-0 ${
            isDark ? "border-white/[0.08]" : "border-slate-200"
          }`}
        >
        {/* Workflow Tabs: Model  Code  Solver  Feasibility  Results  Visual  History */}
        <div className="flex items-center gap-3 sm:gap-4 overflow-x-auto no-scrollbar h-full min-w-0 flex-1 px-1">
          {(
            [
              { id: "model", label: "Model" },
              { id: "code", label: "Code" },
              { id: "solver", label: "Solver" },
              { id: "feasibility", label: "Feasibility" },
              { id: "results", label: "Results" },
              { id: "visual_plan", label: "Visual" },
              {
                id: "history",
                label: "History",
                badge: executionHistory.length > 0 ? String(executionHistory.length) : undefined,
              },
            ] as Array<{ id: WorkbenchTab; label: string; badge?: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => handleSelectTab(tab.id)}
              className={`h-full px-1 transition-colors duration-150 flex items-center space-x-1.5 shrink-0 cursor-pointer border-b-2 -mb-px font-sans text-xs ${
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
                    isDark
                      ? "bg-white/[0.06] text-zinc-400"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* ── TAB CONTENT BODY ── */}
      <div
        style={{
          backgroundColor: isDark ? "#0E0F13" : "#FFFFFF",
        }}
        className={`w-full min-w-0 max-w-full flex-1 min-h-0 ${
          activeTab === "code"
            ? "flex flex-col overflow-hidden p-0"
            : "overflow-y-auto overflow-x-hidden px-5 pt-5 pb-6 space-y-5 custom-scrollbar"
        }`}
      >
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {/* TAB 8: VISUAL PLAN (DOMAIN-SPECIFIC SOLUTION VISUALIZER)                        */}
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === "visual_plan" && (
          <VisualPlanView
            isDark={isDark}
            problemTitle={problemTitle}
            problemText={problemText}
            mathModel={mathModel}
            variables={variables}
            feasibilityResults={feasibilityResults}
            execution={execution}
            penaltyLambda={penaltyLambda}
            quboCode={generatedCode}
            ortoolsCode={synthesizedOrtoolsCode}
            onReSolve={onReSolve}
            isSolving={isSolving}
            auditConfirmedAt={modelAudit?.confirmedAt ?? null}
            auditWarnCount={modelAudit ? modelAudit.flags.filter((f) => f.severity === "warn").length : 0}
          />
        )}

        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {/* TAB: EXECUTION & COMPILATION HISTORY                                            */}
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === "history" && (
          <HistoryView
            isDark={isDark}
            executionHistory={executionHistory}
            onRestoreRun={onRestoreRun}
            currentPenaltyLambda={penaltyLambda}
          />
        )}

        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {/* TAB 1: MODEL                                                                     */}
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === "model" && (
          <div className="space-y-6 max-w-4xl">
            {/* Natural-Language Model Audit (hairline status row, expands cleanly) */}
            {modelAudit && modelAudit.lines.length > 0 && onConfirmAudit && (
              <ModelAuditCard
                isDark={isDark}
                promptText={modelAudit.promptText}
                lines={modelAudit.lines}
                flags={modelAudit.flags}
                fidelity={modelAudit.fidelity}
                confirmedAt={modelAudit.confirmedAt}
                isBusy={isSolving}
                onConfirm={onConfirmAudit}
                onRequestCorrection={onAuditCorrection}
                compact
              />
            )}

            {/* Objective & QUBO Hamiltonian */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-baseline gap-2.5">
                  <h3 className={`text-xs font-sans font-medium ${isDark ? "text-zinc-200" : "text-slate-900"}`}>
                    Objective
                  </h3>
                  {objectiveTermCount > 0 && (
                    <span className={`text-[11px] font-mono tabular-nums ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                      {variables.length} binary vars · {objectiveTermCount} terms
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 text-xs">
                  <label className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                    <span className={isDark ? "text-zinc-500" : "text-slate-500"}>QUBO λ</span>
                    <input
                      type="number"
                      min="0.1"
                      step="0.5"
                      value={penaltyLambda}
                      onChange={(e) => handleInlinePenaltyChange(parseFloat(e.target.value) || 1.0)}
                      className={`w-16 px-2 py-0.5 text-xs font-mono tabular-nums rounded-md border outline-none transition-colors ${
                        isDark
                          ? "bg-transparent border-white/[0.10] text-zinc-100 focus:border-white/[0.30]"
                          : "bg-white border-slate-300 text-slate-900 focus:border-slate-500"
                      }`}
                      title="Constraint penalty stiffness multiplier (λ)"
                    />
                  </label>
                  {qMatrix && qMatrix.penaltyWeight !== null && penaltyLambda !== qMatrix.penaltyWeight && (
                    <button
                      type="button"
                      onClick={onReSolve}
                      disabled={isSolving}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-sans font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                        isDark
                          ? "bg-white text-zinc-950 hover:bg-zinc-200"
                          : "bg-slate-900 text-white hover:bg-slate-800"
                      }`}
                      title="Apply modified penalty to recompile QUBO model"
                    >
                      <RotateCw className={`w-3 h-3 ${isSolving ? "animate-spin" : ""}`} />
                      <span>{isSolving ? "Recompiling…" : "Recompile"}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Single quiet focal block for KaTeX Objective & QUBO Hamiltonian */}
              {renderedObjectiveLatex ? (
                <div
                  className={`px-4 py-3.5 rounded-lg border space-y-3 ${
                    isDark
                      ? "bg-white/[0.015] border-white/[0.08]"
                      : "bg-slate-50/60 border-slate-200"
                  }`}
                >
                  <div className="w-full overflow-x-auto custom-scrollbar pb-0.5">
                    <LatexMath
                      math={renderedObjectiveLatex}
                      inline={false}
                      isDark={isDark}
                      className="text-left text-sm"
                    />
                  </div>
                  {renderedHamiltonianLatex && (
                    <div
                      className={`pt-2.5 border-t w-full overflow-x-auto custom-scrollbar ${
                        isDark ? "border-white/[0.06]" : "border-slate-200/80"
                      }`}
                    >
                      <LatexMath
                        math={renderedHamiltonianLatex}
                        inline={false}
                        isDark={isDark}
                        className="text-left text-xs opacity-85"
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div
                  className={`py-8 rounded-lg border border-dashed text-center text-xs font-sans ${
                    isDark ? "border-white/[0.08] text-zinc-500" : "border-slate-200 text-slate-400"
                  }`}
                >
                  No model formulated yet.
                </div>
              )}
            </section>

            {/* Constraints — Unified hairline-divided list (no boxed cards) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-baseline gap-2">
                  <h3 className={`text-xs font-sans font-medium ${isDark ? "text-zinc-200" : "text-slate-900"}`}>
                    Constraints
                  </h3>
                  <span className={`text-[11px] font-mono tabular-nums ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                    {mathModel?.constraints?.length || 0}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddConstraint((prev) => !prev)}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-sans transition-colors cursor-pointer ${
                    isDark
                      ? "text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05]"
                      : "text-slate-600 hover:text-slate-950 hover:bg-slate-100"
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add constraint</span>
                </button>
              </div>

                {mathModel?.constraints?.length === 0 ? (
                  <div
                    className={`py-6 border-t border-b text-center text-xs font-sans ${
                      isDark ? "border-white/[0.08] text-zinc-500" : "border-slate-200 text-slate-400"
                    }`}
                  >
                    No constraints defined.
                  </div>
                ) : (
                  <div
                    className={`border-t border-b divide-y ${
                      isDark
                        ? "border-white/[0.08] divide-white/[0.06]"
                        : "border-slate-200 divide-slate-100"
                    }`}
                  >
                    {(showAllConstraints
                      ? mathModel?.constraints || []
                      : (mathModel?.constraints || []).slice(0, 30)
                    ).map((c) => {
                      const opSymbol = c.op === "<=" ? "≤" : c.op === ">=" ? "≥" : "=";
                      const lhsLatex = c.leftExpr ? exprToLatex(c.leftExpr, 6) : "";
                      return (
                        <div
                          key={c.id}
                          className={`py-2.5 px-2 -mx-2 rounded-md flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs transition-colors duration-100 ${
                            isDark ? "hover:bg-white/[0.025]" : "hover:bg-slate-50/80"
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <span
                              className={`font-mono text-[11px] block truncate ${
                                isDark ? "text-zinc-500" : "text-slate-500"
                              }`}
                            >
                              {c.name}
                            </span>
                            <div className="w-full overflow-x-auto custom-scrollbar">
                              {lhsLatex ? (
                                <LatexMath math={lhsLatex} inline={true} isDark={isDark} className="text-xs" />
                              ) : (
                                <span className={`font-mono text-[11px] ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                                  {c.leftExpr}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0 font-mono">
                            <span className={`text-xs ${isDark ? "text-zinc-500" : "text-slate-400"}`}>
                              {opSymbol}
                            </span>
                            <input
                              type="number"
                              step="0.5"
                              value={c.rightVal ?? ""}
                              onChange={(e) => {
                                const val = e.target.value === "" ? null : parseFloat(e.target.value) || 0;
                                onUpdateMathModel((prev) => ({
                                  ...prev,
                                  constraints: prev.constraints.map((item) =>
                                    item.id === c.id ? { ...item, rightVal: val } : item
                                  ),
                                }));
                              }}
                              className={`w-16 px-2 py-0.5 text-xs font-mono tabular-nums rounded-md border outline-none transition-colors ${
                                isDark
                                  ? "bg-transparent border-white/[0.10] text-zinc-100 focus:border-white/[0.30]"
                                  : "bg-white border-slate-300 text-slate-900 focus:border-slate-500"
                              }`}
                            />
                            <button
                              type="button"
                              onClick={() => handleDeleteConstraint(c.id)}
                              className={`p-1 rounded transition-colors cursor-pointer ${
                                isDark
                                  ? "text-zinc-600 hover:text-rose-400"
                                  : "text-slate-400 hover:text-rose-600"
                              }`}
                              title="Remove constraint"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}

                    {(mathModel?.constraints?.length || 0) > 30 && (
                      <div className="py-2 text-center">
                        <button
                          type="button"
                          onClick={() => setShowAllConstraints((prev) => !prev)}
                          className={`text-xs font-sans transition-colors cursor-pointer ${
                            isDark
                              ? "text-zinc-400 hover:text-zinc-100"
                              : "text-slate-500 hover:text-slate-900"
                          }`}
                        >
                          {showAllConstraints
                            ? "Show fewer constraints"
                            : `Show all ${mathModel?.constraints?.length} constraints`}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Add constraint inline form */}
                {showAddConstraint && (
                  <form
                    onSubmit={handleAddConstraint}
                    className="p-3.5 rounded-xl border border-sky-500/30 bg-sky-500/[0.03] space-y-3 font-mono text-xs"
                  >
                    <div className={`font-semibold ${isDark ? "text-sky-400" : "text-[#2E65BF]"}`}>Add new constraint</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        placeholder="Constraint label (e.g. Budget ceiling)"
                        value={newConstraintName}
                        onChange={(e) => setNewConstraintName(e.target.value)}
                        className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-white/[0.1] bg-white dark:bg-[#0D0F15] text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 outline-none focus:border-[#2E65BF] text-xs"
                      />
                      <input
                        type="text"
                        placeholder="Expression (e.g. 2.0*x_0 + 3.5*x_1)"
                        value={newConstraintExpr}
                        onChange={(e) => setNewConstraintExpr(e.target.value)}
                        className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-white/[0.1] bg-white dark:bg-[#0D0F15] text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 outline-none focus:border-[#2E65BF] text-xs"
                      />
                    </div>
                    <div className="flex items-center space-x-2">
                      <select
                        value={newConstraintOp}
                        onChange={(e) => setNewConstraintOp(e.target.value as any)}
                        className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-white/[0.1] bg-white dark:bg-[#0D0F15] text-slate-900 dark:text-zinc-100 outline-none focus:border-[#2E65BF] text-xs"
                      >
                        <option value="<=">&le; Less than or equal</option>
                        <option value=">=">&ge; Greater than or equal</option>
                        <option value="==">== Exact equality</option>
                      </select>
                      <input
                        type="number"
                        step="0.5"
                        placeholder="RHS Bound"
                        value={newConstraintRhs}
                        onChange={(e) => setNewConstraintRhs(e.target.value)}
                        className="w-28 px-2.5 py-1.5 rounded border border-slate-300 dark:border-white/[0.1] bg-white dark:bg-[#0D0F15] text-slate-900 dark:text-zinc-100 outline-none focus:border-[#2E65BF] text-xs"
                      />
                      <button
                        type="submit"
                        className="px-3 py-1.5 rounded bg-[#0F172A] hover:bg-[#1E293B] dark:bg-zinc-200 dark:hover:bg-white text-white dark:text-zinc-950 font-semibold cursor-pointer transition-colors"
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddConstraint(false)}
                        className="px-2.5 py-1.5 rounded text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>

            <div className="border-t border-slate-200 dark:border-white/[0.08]" />

            {/* Decision Variables Table */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-mono font-semibold text-slate-800 dark:text-zinc-200">
                  Variables ({variables.length})
                </h3>
              </div>

              {variables.length === 0 ? (
                <div
                  style={{
                    backgroundColor: isDark ? "#13141A" : "#F8FAFC",
                  }}
                  className={`p-6 rounded-xl border border-dashed text-center text-xs text-slate-500 dark:text-zinc-500 ${
                    isDark ? "border-white/[0.08]" : "border-slate-300"
                  }`}
                >
                  No variables defined yet.
                </div>
              ) : (
                <div
                  style={{
                    backgroundColor: isDark ? "#13141A" : "#FFFFFF",
                  }}
                  className="w-full min-w-0 max-w-full border border-slate-200 dark:border-white/[0.08] rounded-xl overflow-x-auto custom-scrollbar font-mono text-xs shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-none"
                >
                  <table className="w-full min-w-[460px] text-left border-collapse">
                    <thead
                      style={{
                        backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
                      }}
                      className="text-slate-600 dark:text-zinc-400 border-b border-slate-200 dark:border-white/[0.08] text-[11px]"
                    >
                      <tr>
                        <th className="p-3">Symbol</th>
                        <th className="p-3">Type</th>
                        <th className="p-3">Domain</th>
                        <th className="p-3">Description</th>
                        <th className="p-3 text-right">Solution</th>
                      </tr>
                    </thead>
                    <tbody
                      style={{
                        backgroundColor: isDark ? "#13141A" : "#FFFFFF",
                      }}
                    >
                      {variables.map((v, i) => {
                        const solVal = execution?.solution ? execution.solution[v.name] : undefined;
                        const hasSol = solVal !== undefined;
                        const isSelected = solVal === 1;

                        return (
                          <tr
                            key={v.name}
                            className={`transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.03] ${
                              i !== variables.length - 1 ? "border-b border-slate-100 dark:border-white/[0.04]" : ""
                            }`}
                          >
                            <td className="p-3 font-semibold text-[#1D4ED8] dark:text-sky-400">{v.name}</td>
                            <td className="p-3">
                              <span className="px-1.5 py-0.5 rounded text-[10px] bg-slate-100 dark:bg-white/[0.05] text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-white/[0.06]">
                                {v.varType}
                              </span>
                            </td>
                            <td className="p-3 text-slate-600 dark:text-zinc-400">
                              [{v.lowerBound ?? 0}, {v.upperBound ?? 1}]
                            </td>
                            <td className="p-3 text-slate-700 dark:text-zinc-300 truncate max-w-[200px]">
                              {v.description || "Decision variable"}
                            </td>
                            <td className="p-3 text-right">
                              {hasSol ? (
                                <span
                                  className={`px-2 py-0.5 rounded-md font-bold text-[11px] border ${
                                    isSelected
                                      ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20"
                                      : "bg-slate-100 text-slate-600 border-slate-200 dark:bg-white/[0.04] dark:text-zinc-500 dark:border-white/[0.06]"
                                  }`}
                                >
                                  {isSelected ? "1 (Selected)" : `${solVal} (Rejected)`}
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-md text-[11px] bg-slate-100 text-slate-500 border border-slate-200 dark:bg-white/[0.02] dark:text-zinc-600 dark:border-white/[0.04]">
                                  Unsolved
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Collapsible Advanced QUBO Matrix Drawer (hidden by default for clean executive flow) */}
            {qMatrix && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setShowQuboDrawer((v) => !v)}
                  className={`w-full px-3.5 py-2.5 rounded-xl border flex items-center justify-between text-xs font-mono transition-colors cursor-pointer ${
                    isDark
                      ? "bg-[#0C0D11] hover:bg-white/[0.04] border-white/[0.1] text-zinc-300"
                      : "bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700"
                  }`}
                >
                  <span className="flex items-center space-x-2">
                    <Cpu className={`w-3.5 h-3.5 ${isDark ? "text-sky-400" : "text-indigo-600"}`} />
                    <span className="font-semibold">Advanced · Inspect QUBO Matrix</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full border ${
                      isDark ? "bg-sky-500/10 text-sky-300 border-sky-500/30" : "bg-indigo-50 text-indigo-700 border-indigo-200"
                    }`}>
                      {qMatrix.size}×{qMatrix.size} · {qMatrix.nnz} couplers
                    </span>
                  </span>
                  <span className={`text-[10.5px] ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                    {showQuboDrawer ? "Hide ▲" : "Expand ▼"}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {/* ADVANCED QUBO COUPLING MATRIX & HEATMAP (Rendered inside Model drawer)          */}
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {(activeTab === "q_matrix" || (activeTab === "model" && showQuboDrawer)) && (
          <div className="space-y-5">
            {!qMatrix ? (
              <div
                style={{
                  backgroundColor: isDark ? "#13141A" : "#F8FAFC",
                }}
                className="p-8 sm:p-12 rounded-xl border border-slate-200 dark:border-white/[0.08] flex flex-col items-center justify-center text-center space-y-3 font-mono"
              >
                <div className="w-12 h-12 rounded-full bg-[#EFF6FF] border border-blue-200 text-[#2E65BF] dark:bg-sky-500/10 dark:border-sky-500/20 dark:text-sky-400 flex items-center justify-center">
                  <Cpu className="w-6 h-6" />
                </div>
                <div className="text-sm font-semibold text-slate-900 dark:text-zinc-200">No QUBO matrix compiled yet</div>
              </div>
            ) : (
              <>
                {/* Header Metrics Strip */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-mono font-semibold text-slate-900 dark:text-zinc-200 flex items-center space-x-2">
                      <span>QUBO Matrix</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] border border-blue-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30">
                        {qMatrix.size} × {qMatrix.size}
                      </span>
                    </h3>
                  </div>

                  {/* Export Actions */}
                  <div className="flex items-center space-x-2 shrink-0">
                    <button
                      onClick={handleExportCsv}
                      className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.04] dark:hover:bg-white/[0.08] dark:text-zinc-300 dark:hover:text-white transition-colors cursor-pointer"
                      title="Copy Q Matrix as CSV"
                    >
                      {copiedKey === "csv_copied" ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span className="text-emerald-700 dark:text-emerald-400 font-bold">Copied CSV</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy CSV</span>
                        </>
                      )}
                    </button>
                    <button
                      onClick={handleDownloadJson}
                      className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg border border-blue-200 bg-[#EFF6FF] hover:bg-blue-100/70 text-[#1D4ED8] dark:border-sky-500/30 dark:bg-sky-500/10 dark:hover:bg-sky-500/20 dark:text-sky-300 transition-colors cursor-pointer"
                      title="Download Q Matrix JSON"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download JSON</span>
                    </button>
                  </div>
                </div>

                {/* Hardware & QUBO Stats Strip */}
                <div
                  style={{
                    backgroundColor: isDark ? "#13141A" : "#F8FAFC",
                  }}
                  className="w-full min-w-0 p-3.5 rounded-xl border border-slate-200 dark:border-white/[0.08] grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono"
                >
                  <div>
                    <span className="text-[10px] block text-slate-500 dark:text-zinc-500">Logical qubits (N)</span>
                    <span className="font-semibold text-slate-900 dark:text-zinc-100">{qMatrix.size}</span>
                  </div>
                  <div>
                    <span className="text-[10px] block text-slate-500 dark:text-zinc-500">Non-zero couplers</span>
                    <span className="font-semibold text-[#1D4ED8] dark:text-sky-400">{qMatrix.nnz}</span>
                  </div>
                  <div>
                    <span className="text-[10px] block text-slate-500 dark:text-zinc-500">Coupling density</span>
                    <span className="font-semibold text-slate-900 dark:text-zinc-200">
                      {((qMatrix.nnz / (qMatrix.size * qMatrix.size || 1)) * 100).toFixed(1)}%
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] block text-slate-500 dark:text-zinc-500">Variables split</span>
                    <span className="font-semibold text-slate-900 dark:text-zinc-200">
                      <span className="text-[#1D4ED8] dark:text-sky-400">{qMatrix.decisionCount} dec</span>
                      <span className="text-slate-400 dark:text-zinc-500"> / </span>
                      <span className="text-amber-700 dark:text-amber-400">{qMatrix.slackCount} slack</span>
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] block text-slate-500 dark:text-zinc-500">Penalty weight (λ)</span>
                    <div className="flex items-center space-x-1.5">
                      <span className="font-semibold text-amber-700 dark:text-amber-400">
                        {(qMatrix.penaltyWeight ?? penaltyLambda).toFixed(1)}
                      </span>
                      {qMatrix.penaltyWeight !== null && penaltyLambda !== qMatrix.penaltyWeight && (
                        <button
                          type="button"
                          onClick={onReSolve}
                          disabled={isSolving}
                          className="text-[10px] text-[#1D4ED8] hover:text-[#2E65BF] dark:text-sky-400 dark:hover:text-sky-300 underline cursor-pointer font-mono"
                          title="Click to apply modified penalty"
                        >
                          (Pending: {penaltyLambda.toFixed(1)} · Recompile)
                        </button>
                      )}
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] block text-slate-500 dark:text-zinc-500">Hamiltonian offset</span>
                    <span className="font-semibold text-slate-800 dark:text-zinc-300">{(qMatrix.offset ?? 0).toFixed(2)}</span>
                  </div>
                </div>

                {/* Heatmap Visual Matrix Section */}
                <div
                  style={{
                    backgroundColor: isDark ? "#13141A" : "#FFFFFF",
                  }}
                  className="p-4 rounded-xl border border-slate-200 dark:border-white/[0.08] space-y-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-none"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800 dark:text-zinc-300">
                      Coupling Heatmap
                    </span>
                    <div className="flex items-center space-x-3 text-[10px] text-slate-600 dark:text-zinc-400">
                      <div className="flex items-center space-x-1">
                        <div className="w-2 h-2 rounded-xs bg-[#2E65BF] dark:bg-sky-400/80" />
                        <span>Negative</span>
                      </div>
                      <div className="flex items-center space-x-1">
                        <div className="w-2 h-2 rounded-xs bg-amber-500 dark:bg-amber-400/80" />
                        <span>Positive</span>
                      </div>
                      <div className="flex items-center space-x-1">
                        <div className="w-2 h-2 rounded-xs border border-[#2E65BF] dark:border-sky-400/60 bg-transparent" />
                        <span>Diagonal</span>
                      </div>
                    </div>
                  </div>

                  {/* Matrix Grid Container (Canvas for large matrices > 32, DOM grid for small matrices) */}
                  {qMatrix.size > QMATRIX_DOM_GRID_LIMIT ? (
                    <QMatrixCanvas
                      qMatrix={qMatrix}
                      matrixMap={matrixMap}
                      maxMagnitude={maxMagnitude}
                      selectedCell={selectedCell}
                      onSelectCell={setSelectedCell}
                    />
                  ) : (
                  <div className="overflow-x-auto max-h-[380px] custom-scrollbar border border-slate-200 dark:border-white/[0.06] rounded-lg p-2 bg-[#F8FAFC] dark:bg-[#090A0D]">
                    <div
                      className="grid gap-1"
                      style={{
                        gridTemplateColumns: `auto repeat(${qMatrix.size}, minmax(28px, 1fr))`,
                        minWidth: `${(qMatrix.size + 1) * 32}px`,
                      }}
                    >
                      {/* Top Header Corner */}
                      <div className="h-6 w-14 text-[9px] text-slate-500 dark:text-zinc-600 flex items-center justify-center sticky left-0 bg-[#F8FAFC] dark:bg-[#090A0D] z-10 font-bold">
                        i \ j
                      </div>

                      {/* Column Headers */}
                      {qMatrix.variables.map((v, j) => (
                        <div
                          key={`col_${j}`}
                          title={v.name}
                          className={`h-6 text-[9px] truncate flex items-center justify-center font-bold px-0.5 ${
                            v.kind === "decision" ? "text-[#1D4ED8] dark:text-sky-400" : "text-amber-700 dark:text-amber-400/80"
                          }`}
                        >
                          {v.name.length > 5 ? v.name.slice(0, 5) : v.name}
                        </div>
                      ))}

                      {/* Matrix Rows */}
                      {qMatrix.variables.map((rowVar, i) => (
                        <React.Fragment key={`row_${i}`}>
                          {/* Row Header */}
                          <div
                            title={rowVar.name}
                            className={`h-7 w-14 text-[9px] truncate flex items-center pr-1.5 font-bold sticky left-0 bg-[#F8FAFC] dark:bg-[#090A0D] z-10 ${
                              rowVar.kind === "decision" ? "text-[#1D4ED8] dark:text-sky-400" : "text-amber-700 dark:text-amber-400/80"
                            }`}
                          >
                            {rowVar.name.length > 6 ? rowVar.name.slice(0, 6) : rowVar.name}
                          </div>

                          {/* Row Cells */}
                          {qMatrix.variables.map((colVar, j) => {
                            const val = matrixMap.get(`${i}_${j}`) ?? matrixMap.get(`${j}_${i}`) ?? 0;
                            const isDiagonal = i === j;
                            const absVal = Math.abs(val);
                            const intensity = Math.min(1, absVal / maxMagnitude);

                            let bg = "rgba(255, 255, 255, 0.02)";
                            if (val > 0) {
                              bg = `rgba(245, 158, 11, ${Math.max(0.18, intensity * 0.85)})`;
                            } else if (val < 0) {
                              bg = `rgba(56, 189, 248, ${Math.max(0.18, intensity * 0.85)})`;
                            }

                            return (
                              <button
                                key={`cell_${i}_${j}`}
                                onClick={() => setSelectedCell({ i, j, val })}
                                title={`Q[${rowVar.name}, ${colVar.name}] = ${val.toFixed(4)}${
                                  isDiagonal ? " (Linear bias)" : ""
                                }`}
                                style={{ backgroundColor: bg }}
                                className={`h-7 rounded-xs transition-transform hover:scale-110 flex items-center justify-center text-[8px] font-mono cursor-pointer ${
                                  isDiagonal
                                    ? "border border-sky-400/50 shadow-xs"
                                    : "border border-white/[0.04]"
                                } ${val !== 0 ? "text-white font-bold" : "text-zinc-600 font-normal"}`}
                              >
                                {val !== 0 ? (absVal >= 10 ? absVal.toFixed(0) : absVal.toFixed(1)) : "·"}
                              </button>
                            );
                          })}
                        </React.Fragment>
                      ))}
                    </div>
                  </div>
                  )}

                  {/* Selected Cell Inspector */}
                  {selectedCell && (
                    <div className="p-2.5 rounded-lg bg-sky-500/[0.06] border border-sky-500/20 flex items-center justify-between text-xs font-mono">
                      <div className="flex items-center space-x-2">
                        <span className="text-zinc-400">Selected:</span>
                        <span className="font-bold text-sky-400">
                          Q[{qMatrix.variables[selectedCell.i]?.name}, {qMatrix.variables[selectedCell.j]?.name}]
                        </span>
                        <span className="text-zinc-500">
                          ({selectedCell.i === selectedCell.j ? "Linear bias" : "Quadratic coupler"})
                        </span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <span className="text-zinc-400">Weight:</span>
                        <span
                          className={`font-bold px-2 py-0.5 rounded ${
                            selectedCell.val > 0
                              ? "bg-amber-500/20 text-amber-300"
                              : selectedCell.val < 0
                              ? "bg-sky-500/20 text-sky-300"
                              : "bg-white/[0.05] text-zinc-400"
                          }`}
                        >
                          {selectedCell.val.toFixed(6)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Couplings Table Section */}
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-center space-x-2">
                      <h4 className="text-xs font-mono font-semibold text-slate-900 dark:text-zinc-200">
                        Couplings ({filteredCouplings.length})
                      </h4>
                    </div>

                    <div className="flex items-center space-x-2">
                      {/* Filter by kind: All / Decision only / Slack only */}
                      <div className="flex items-center rounded-lg border border-slate-200 dark:border-white/[0.08] p-0.5 bg-slate-100 dark:bg-[#090A0D] text-[11px]">
                        <button
                          onClick={() => setQFilterKind("all")}
                          className={`px-2 py-0.5 rounded cursor-pointer ${
                            qFilterKind === "all"
                              ? "bg-white text-slate-900 font-medium shadow-2xs dark:bg-white/[0.1] dark:text-white"
                              : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                          }`}
                        >
                          All
                        </button>
                        <button
                          onClick={() => setQFilterKind("decision")}
                          className={`px-2 py-0.5 rounded cursor-pointer ${
                            qFilterKind === "decision"
                              ? "bg-[#EFF6FF] text-[#1D4ED8] font-medium dark:bg-sky-500/20 dark:text-sky-300"
                              : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                          }`}
                        >
                          Decision
                        </button>
                        <button
                          onClick={() => setQFilterKind("slack")}
                          className={`px-2 py-0.5 rounded cursor-pointer ${
                            qFilterKind === "slack"
                              ? "bg-amber-50 text-amber-800 font-medium dark:bg-amber-500/20 dark:text-amber-300"
                              : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                          }`}
                        >
                          Slack
                        </button>
                      </div>

                      {/* Search Input */}
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 absolute left-2.5 top-2 text-slate-400 dark:text-zinc-500" />
                        <input
                          type="text"
                          placeholder="Search variable..."
                          value={qSearch}
                          onChange={(e) => setQSearch(e.target.value)}
                          className="pl-8 pr-2.5 py-1 text-xs rounded-lg border border-slate-300 dark:border-white/[0.08] bg-white dark:bg-[#090A0D] text-slate-900 dark:text-zinc-200 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:border-[#2E65BF] outline-none w-36 sm:w-44"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Couplings Table */}
                  <div
                    style={{
                      backgroundColor: isDark ? "#13141A" : "#FFFFFF",
                    }}
                    className="w-full min-w-0 max-w-full border border-slate-200 dark:border-white/[0.08] rounded-xl overflow-x-auto custom-scrollbar font-mono text-xs max-h-[320px] shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-none"
                  >
                    <table className="w-full min-w-[500px] text-left border-collapse">
                      <thead
                        style={{
                          backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
                        }}
                        className="text-slate-600 dark:text-zinc-400 border-b border-slate-200 dark:border-white/[0.08] text-[11px] sticky top-0 z-10"
                      >
                        <tr>
                          <th className="p-3">Variable A</th>
                          <th className="p-3">Variable B</th>
                          <th className="p-3">Type</th>
                          <th className="p-3 text-right">Weight</th>
                        </tr>
                      </thead>
                      <tbody
                        style={{
                          backgroundColor: isDark ? "#13141A" : "#FFFFFF",
                        }}
                      >
                        {filteredCouplings.slice(0, visibleCouplingCount).map((e, idx, arr) => {
                          const varA = qMatrix.variables[e.i];
                          const varB = qMatrix.variables[e.j];
                          const isLinear = e.i === e.j;

                          return (
                            <tr
                              key={`${e.i}_${e.j}_${idx}`}
                              className={`transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.03] ${
                                idx !== arr.length - 1 ? "border-b border-slate-100 dark:border-white/[0.04]" : ""
                              }`}
                            >
                              <td className="p-3">
                                <span className="font-semibold text-[#1D4ED8] dark:text-sky-400">{varA?.name || `q_${e.i}`}</span>
                                <span
                                  className={`ml-2 px-1.5 py-0.2 rounded text-[10px] border ${
                                    varA?.kind === "decision"
                                      ? "bg-[#EFF6FF] text-[#1E40AF] border-blue-200 dark:bg-sky-500/10 dark:text-sky-300 dark:border-sky-500/20"
                                      : "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/20"
                                  }`}
                                >
                                  {varA?.kind}
                                </span>
                              </td>
                              <td className="p-3">
                                <span className="font-semibold text-[#1D4ED8] dark:text-sky-400">{varB?.name || `q_${e.j}`}</span>
                                <span
                                  className={`ml-2 px-1.5 py-0.2 rounded text-[10px] border ${
                                    varB?.kind === "decision"
                                      ? "bg-[#EFF6FF] text-[#1E40AF] border-blue-200 dark:bg-sky-500/10 dark:text-sky-300 dark:border-sky-500/20"
                                      : "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/20"
                                  }`}
                                >
                                  {varB?.kind}
                                </span>
                              </td>
                              <td className="p-3 text-slate-600 dark:text-zinc-400">
                                {isLinear ? (
                                  <span className="text-[#1D4ED8] dark:text-sky-300">Linear (h_i)</span>
                                ) : (
                                  <span className="text-slate-600 dark:text-zinc-400">Quadratic (J_ij)</span>
                                )}
                              </td>
                              <td className="p-3 text-right">
                                <span
                                  className={`font-semibold px-2 py-0.5 rounded text-[11px] border ${
                                    e.value > 0
                                      ? "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20"
                                      : "bg-[#EFF6FF] text-[#1E40AF] border-blue-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/20"
                                  }`}
                                >
                                  {e.value > 0 ? `+${e.value.toFixed(4)}` : e.value.toFixed(4)}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {filteredCouplings.length > visibleCouplingCount && (
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-600 dark:text-zinc-400 pt-1">
                      <span>
                        Showing {Math.min(visibleCouplingCount, filteredCouplings.length).toLocaleString()} of{" "}
                        {filteredCouplings.length.toLocaleString()} couplings
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setVisibleCouplingCount((prev) => prev + COUPLINGS_PAGE_SIZE)}
                          className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 dark:border-white/[0.1] dark:bg-white/[0.03] dark:hover:bg-white/[0.07] dark:text-zinc-200 cursor-pointer"
                        >
                          Show {Math.min(COUPLINGS_PAGE_SIZE, filteredCouplings.length - visibleCouplingCount)} more
                        </button>
                        <button
                          type="button"
                          onClick={() => setVisibleCouplingCount(filteredCouplings.length)}
                          className="px-2.5 py-1 rounded border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50 dark:border-white/[0.08] dark:text-zinc-400 dark:hover:text-zinc-200 cursor-pointer"
                        >
                          Show all
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {/* TAB 3: SOLVER STRATEGY & RATIONALE (Why this solver was decided)                 */}
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === "solver" && (() => {
          const totalVars = variables.length;
          const totalConstraints = mathModel?.constraints?.length || 0;
          const quboSize = qMatrix?.size ?? totalVars;
          const decisionQubits = qMatrix?.decisionCount ?? totalVars;
          const slackQubits = qMatrix?.slackCount ?? 0;
          const nnz = qMatrix?.nnz ?? null;
          const densityPct =
            nnz !== null && quboSize > 0
              ? ((nnz / (quboSize * quboSize)) * 100).toFixed(1)
              : null;
          const hasQuadraticObj =
            /[A-Za-z0-9_]\s*\*\s*[A-Za-z_]/.test(mathModel?.objectiveExpr || "") ||
            /\^2|\*\*2/.test(mathModel?.objectiveExpr || "");
          const hasModel = totalVars > 0 || totalConstraints > 0 || Boolean(mathModel?.objectiveExpr?.trim());
          const recommendedName =
            solverRouting?.selected ||
            (hasModel ? "D-Wave QUBO (Simulated Annealing) + Google OR-Tools CP-SAT" : "No model compiled yet");
          const reasons =
            solverRouting?.reasons && solverRouting.reasons.length > 0
              ? solverRouting.reasons
              : hasModel
              ? [
                  `${totalVars} binary decision variables and ${totalConstraints} constraints compiled into a ${quboSize}-qubit QUBO Hamiltonian.`,
                  hasQuadraticObj
                    ? "Quadratic objective terms map natively onto QUBO couplings without auxiliary linearization variables."
                    : "Linear objective and constraints compile cleanly to both QUBO and exact CP-SAT integer models.",
                  "Google OR-Tools CP-SAT runs alongside as an exact deterministic baseline to verify global optimality.",
                ]
              : [];

          return (
            <div className="space-y-6 max-w-4xl">
              {/* Top Hairline Strategy Header */}
              <div
                className={`flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b ${
                  isDark ? "border-white/[0.08]" : "border-slate-200"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      hasModel ? "bg-emerald-400" : isDark ? "bg-zinc-600" : "bg-slate-400"
                    }`}
                  />
                  <h3 className={`text-xs font-sans font-medium truncate ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                    {recommendedName}
                  </h3>
                </div>
                {hasModel && (
                  <span className={`text-[11px] font-mono tabular-nums ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                    {hasQuadraticObj ? "Quadratic · QUBO + CP-SAT" : "Linear · QUBO + CP-SAT"}
                  </span>
                )}
              </div>

              {!hasModel ? (
                <div
                  className={`py-8 rounded-lg border border-dashed text-center text-xs font-sans ${
                    isDark ? "border-white/[0.08] text-zinc-500" : "border-slate-200 text-slate-500"
                  }`}
                >
                  Compile a problem in Copilot to inspect solver routing rationale and hardware profile.
                </div>
              ) : (
                <>
                  {/* Routing Rationale */}
                  {reasons.length > 0 && (
                    <section className="space-y-2">
                      <h4 className={`text-[11px] font-sans font-medium ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
                        Why this solver strategy
                      </h4>
                      <ul className="space-y-1.5">
                        {reasons.map((reason, idx) => (
                          <li
                            key={idx}
                            className={`flex items-baseline gap-2.5 text-xs font-sans leading-relaxed ${
                              isDark ? "text-zinc-200" : "text-slate-800"
                            }`}
                          >
                            <span className={`text-[10px] select-none shrink-0 ${isDark ? "text-zinc-600" : "text-slate-400"}`}>
                              —
                            </span>
                            <span>{reason}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {/* Problem & QUBO Profile (4 clean hairline stats) */}
                  <section
                    className={`grid grid-cols-2 sm:grid-cols-4 gap-4 py-3.5 border-t border-b ${
                      isDark ? "border-white/[0.08]" : "border-slate-200"
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                        Decision variables
                      </div>
                      <div className={`text-sm font-mono font-medium tabular-nums ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                        {totalVars} binary
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      <div className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                        QUBO qubits
                      </div>
                      <div className={`text-sm font-mono font-medium tabular-nums ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                        {decisionQubits}{" "}
                        <span className={`text-[11px] font-normal ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                          · {slackQubits} slack
                        </span>
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      <div className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                        Q-Matrix couplings
                      </div>
                      <div className={`text-sm font-mono font-medium tabular-nums ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                        {nnz !== null ? nnz.toLocaleString() : "—"}
                        {densityPct !== null && (
                          <span className={`text-[11px] font-normal ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                            {" "}· {densityPct}%
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      <div className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                        Penalty stiffness
                      </div>
                      <div className={`text-sm font-mono font-medium tabular-nums ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                        λ = {qMatrix?.penaltyWeight ?? penaltyLambda}
                      </div>
                    </div>
                  </section>

                  {/* Solver Fit Comparison (Why each engine fits this model) */}
                  <section className="space-y-2.5">
                    <h4 className={`text-[11px] font-sans font-medium ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
                      Engine suitability
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                      <div
                        className={`rounded-lg border p-4 space-y-3 ${
                          isDark ? "bg-white/[0.015] border-white/[0.08]" : "bg-white border-slate-200"
                        }`}
                      >
                        <div>
                          <div className={`text-xs font-sans font-medium ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                            D-Wave QUBO
                          </div>
                          <div className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                            Simulated Annealing (neal)
                          </div>
                        </div>
                        <p className={`text-xs font-sans leading-relaxed ${isDark ? "text-zinc-400" : "text-slate-600"}`}>
                          {hasQuadraticObj
                            ? "Handles pairwise quadratic interactions natively in the Q-matrix with zero auxiliary linearization variables. Constraints are enforced via squared penalty λ."
                            : "Encodes binary decisions and constraints into a single unconstrained quadratic energy landscape, sampling 5,000 low-energy states in parallel."}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveCodeFile("solution.py");
                            handleSelectTab("code");
                          }}
                          className={`text-[11px] font-sans transition-colors cursor-pointer ${
                            isDark ? "text-zinc-400 hover:text-white" : "text-slate-500 hover:text-slate-950"
                          }`}
                        >
                          Inspect DWave-QUBO code →
                        </button>
                      </div>

                      <div
                        className={`rounded-lg border p-4 space-y-3 ${
                          isDark ? "bg-white/[0.015] border-white/[0.08]" : "bg-white border-slate-200"
                        }`}
                      >
                        <div>
                          <div className={`text-xs font-sans font-medium ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                            Google OR-Tools
                          </div>
                          <div className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                            CP-SAT Exact Branch-and-Cut
                          </div>
                        </div>
                        <p className={`text-xs font-sans leading-relaxed ${isDark ? "text-zinc-400" : "text-slate-600"}`}>
                          {hasQuadraticObj
                            ? "Enforces all constraints natively as hard rules with zero penalty tuning, linearizing quadratic terms via McCormick inequalities to prove global optimality."
                            : "Enforces all constraints natively with zero slack bits or penalty tuning, providing a deterministic global optimum to benchmark the QUBO solver against."}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveCodeFile("ortools_baseline.py");
                            handleSelectTab("code");
                          }}
                          className={`text-[11px] font-sans transition-colors cursor-pointer ${
                            isDark ? "text-zinc-400 hover:text-white" : "text-slate-500 hover:text-slate-950"
                          }`}
                        >
                          Inspect Classical-OR Tool code →
                        </button>
                      </div>

                      <div
                        className={`rounded-lg border p-4 space-y-3 ${
                          isDark ? "bg-white/[0.015] border-white/[0.08]" : "bg-white border-slate-200"
                        }`}
                      >
                        <div>
                          <div className={`text-xs font-sans font-medium ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                            NVIDIA CUDA-Q
                          </div>
                          <div className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                            Gate-Based QAOA ({quboSize} qubits)
                          </div>
                        </div>
                        <p className={`text-xs font-sans leading-relaxed ${isDark ? "text-zinc-400" : "text-slate-600"}`}>
                          {quboSize <= 20
                            ? "Compiles the exact QUBO into a Pauli-Z Ising SpinOperator for parameterized QAOA circuits. Fits CPU (qpp-cpu) and NVIDIA GPU statevector simulation."
                            : quboSize <= 30
                            ? "Compiles the exact QUBO into a Pauli-Z Ising SpinOperator. Requires an NVIDIA GPU (nvidia target) for statevector QAOA simulation."
                            : "Compiles the exact QUBO into a Pauli-Z Ising SpinOperator. Exceeds single-GPU statevector memory — export for tensornet, HPC, or gate QPUs."}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveCodeFile("cudaq_qaoa.py");
                            handleSelectTab("code");
                          }}
                          className={`text-[11px] font-sans transition-colors cursor-pointer ${
                            isDark ? "text-zinc-400 hover:text-white" : "text-slate-500 hover:text-slate-950"
                          }`}
                        >
                          Inspect CUDA-Q (QAOA) code →
                        </button>
                      </div>
                    </div>
                  </section>

                  {/* Target Solver Selector (clean hairline list) */}
                  <section className="space-y-2">
                    <h4 className={`text-[11px] font-sans font-medium ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
                      Default execution target
                    </h4>
                    <div
                      className={`border-t border-b divide-y ${
                        isDark ? "border-white/[0.08] divide-white/[0.06]" : "border-slate-200 divide-slate-100"
                      }`}
                    >
                      {AVAILABLE_SOLVERS.map((s) => {
                        const isSelected = selectedSolver === s.id;
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => onSelectSolver(s.id)}
                            className={`w-full py-2.5 px-2 -mx-2 rounded-md flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                              isDark ? "hover:bg-white/[0.025]" : "hover:bg-slate-50"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`w-2 h-2 rounded-full border shrink-0 ${
                                  isSelected
                                    ? isDark
                                      ? "bg-white border-white"
                                      : "bg-slate-900 border-slate-900"
                                    : isDark
                                    ? "border-zinc-600"
                                    : "border-slate-300"
                                }`}
                              />
                              <div className="min-w-0">
                                <div className={`text-xs font-sans font-medium truncate ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                                  {s.name}
                                </div>
                                <div className={`text-[11px] font-sans truncate ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                                  {s.description}
                                </div>
                              </div>
                            </div>
                            <span className={`text-[10.5px] font-mono shrink-0 ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                              {s.badge}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                </>
              )}
            </div>
          );
        })()}

        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {/* TAB 4: FEASIBILITY & PRESOLVE                                                    */}
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === "feasibility" && (
          <div className="space-y-6">
            <div
              className={`flex items-center justify-between pb-3.5 border-b ${
                isDark ? "border-white/[0.08]" : "border-slate-200"
              }`}
            >
              <h3 className="text-xs font-sans font-medium text-slate-900 dark:text-zinc-100">
                Constraint Presolve
              </h3>

              {resolvedFeasibilityResults.length > 0 && (
                <span
                  className={`text-xs font-mono px-2.5 py-0.5 rounded-full flex items-center space-x-1.5 border ${
                    allConstraintsSatisfied
                      ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/12 dark:text-emerald-300 dark:border-emerald-500/30"
                      : anyConstraintViolated
                      ? "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/12 dark:text-amber-300 dark:border-amber-500/30"
                      : "bg-slate-100 text-slate-600 border-slate-200 dark:bg-white/[0.04] dark:text-zinc-400 dark:border-white/[0.08]"
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>
                    {allConstraintsSatisfied
                      ? `All ${resolvedFeasibilityResults.length}/${resolvedFeasibilityResults.length} Satisfied`
                      : anyConstraintViolated
                      ? `${satisfiedConstraintsCount}/${resolvedFeasibilityResults.length} Satisfied`
                      : "Pending"}
                  </span>
                </span>
              )}
            </div>

            {resolvedFeasibilityResults.length === 0 ? (
              <div
                style={{
                  backgroundColor: isDark ? "#13141A" : "#F8FAFC",
                }}
                className={`p-8 rounded-xl border border-dashed text-center text-xs text-slate-500 dark:text-zinc-500 ${
                  isDark ? "border-white/[0.08]" : "border-slate-300"
                }`}
              >
                No constraints evaluated yet.
              </div>
            ) : (
              <div
                style={{
                  backgroundColor: isDark ? "#13141A" : "#FFFFFF",
                }}
                className="w-full min-w-0 max-w-full border border-slate-200 dark:border-white/[0.08] rounded-xl overflow-x-auto custom-scrollbar font-mono text-xs shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-none"
              >
                <table className="w-full min-w-[500px] text-left border-collapse">
                  <thead
                    style={{
                      backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
                    }}
                    className="text-slate-600 dark:text-zinc-400 border-b border-slate-200 dark:border-white/[0.08] text-[11px]"
                  >
                    <tr>
                      <th className="p-3">Constraint</th>
                      <th className="p-3">Evaluated LHS</th>
                      <th className="p-3">Bound</th>
                      <th className="p-3">Slack</th>
                      <th className="p-3">Slack bits</th>
                      <th className="p-3 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody
                    style={{
                      backgroundColor: isDark ? "#13141A" : "#FFFFFF",
                    }}
                  >
                    {resolvedFeasibilityResults.map((r, i) => (
                      <tr
                        key={i}
                        className={`transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.03] ${
                          i !== resolvedFeasibilityResults.length - 1 ? "border-b border-slate-100 dark:border-white/[0.04]" : ""
                        }`}
                      >
                        <td className="p-3">
                          <span className="font-semibold text-slate-900 dark:text-zinc-200 block">{r.name}</span>
                          <span className="text-[10px] text-slate-500 dark:text-zinc-500 block truncate max-w-[200px]">
                            {r.lhsFormula}
                          </span>
                        </td>
                        <td className="p-3 font-semibold text-[#1D4ED8] dark:text-sky-400">
                          {r.computedLhs !== null ? r.computedLhs.toFixed(1) : "—"}
                        </td>
                        <td className="p-3 text-slate-700 dark:text-zinc-300">
                          {r.op} {r.rhs !== null ? r.rhs.toFixed(1) : "—"}
                        </td>
                        <td className="p-3 text-slate-700 dark:text-zinc-300">
                          {r.slack !== null ? r.slack.toFixed(1) : "—"}
                        </td>
                        <td className="p-3 text-slate-500 dark:text-zinc-400">
                          {r.slackBits !== null ? `${r.slackBits} bits` : "—"}
                        </td>
                        <td className="p-3 text-right">
                          <span
                            className={`px-2 py-0.5 rounded-md font-bold text-[11px] border ${
                              r.satisfied === true
                                ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/12 dark:text-emerald-300 dark:border-emerald-500/30"
                                : r.satisfied === false
                                ? "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/12 dark:text-amber-300 dark:border-amber-500/30"
                                : "bg-slate-100 text-slate-600 border-slate-200 dark:bg-white/[0.04] dark:text-zinc-500 dark:border-white/[0.06]"
                            }`}
                          >
                            {r.satisfied === true ? "Satisfied" : r.satisfied === false ? "Violated" : "Pending"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {/* TAB 5: DEPLOY                                                                    */}
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === "deploy" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-mono font-semibold text-slate-900 dark:text-zinc-200">
                Deploy
              </h3>
              <span className="text-xs font-mono px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20">
                Coming soon
              </span>
            </div>

            <div
              style={{
                backgroundColor: isDark ? "#13141A" : "#F8FAFC",
              }}
              className="p-8 sm:p-12 rounded-xl border border-slate-200 dark:border-white/[0.08] flex flex-col items-center justify-center text-center space-y-3 font-mono"
            >
              <div className="w-10 h-10 rounded-full bg-amber-50 border border-amber-200 dark:bg-amber-500/10 dark:border-amber-500/20 flex items-center justify-center text-amber-600 dark:text-amber-400">
                <Clock className="w-5 h-5" />
              </div>
              <div className="text-xs font-semibold text-slate-800 dark:text-zinc-200">Feature coming soon, stay tuned</div>
            </div>
          </div>
        )}

        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {/* TAB 6: CODE EDITOR (MONACO CODE STUDIO)                                          */}
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === "code" && (
          <div
            style={{
              backgroundColor: isDark ? "#090A0D" : "#FAFBFC",
            }}
            className="flex flex-col h-full min-h-0 w-full overflow-hidden"
          >
            {/* Editor Toolbar Header */}
            <div
              style={{
                backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
              }}
              className={`w-full min-w-0 px-5 pt-5 pb-3.5 border-b flex items-center justify-between text-xs font-mono shrink-0 ${
                isDark ? "border-white/[0.08]" : "border-slate-200"
              }`}
            >
              <div className="flex items-center space-x-1.5">
                <button
                  type="button"
                  onClick={() => setActiveCodeFile("solution.py")}
                  className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono transition-all cursor-pointer border ${
                    activeCodeFile === "solution.py"
                      ? isDark
                        ? "bg-white/[0.08] text-zinc-100 border-white/[0.2] font-semibold"
                        : "bg-slate-200 text-slate-900 border-slate-400 font-semibold"
                      : isDark
                      ? "bg-transparent hover:bg-white/[0.04] text-zinc-400 hover:text-zinc-200 border-transparent"
                      : "bg-transparent hover:bg-slate-100 text-slate-600 border-transparent"
                  }`}
                  title="D-Wave Quantum Annealing / AutoQUBO Script"
                >
                  <FileCode className="w-3.5 h-3.5" />
                  <span>DWave-QUBO</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveCodeFile("ortools_baseline.py")}
                  className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono transition-all cursor-pointer border ${
                    activeCodeFile === "ortools_baseline.py"
                      ? isDark
                        ? "bg-white/[0.08] text-zinc-100 border-white/[0.2] font-semibold"
                        : "bg-slate-200 text-slate-900 border-slate-400 font-semibold"
                      : isDark
                      ? "bg-transparent hover:bg-white/[0.04] text-zinc-400 hover:text-zinc-200 border-transparent"
                      : "bg-transparent hover:bg-slate-100 text-slate-600 border-transparent"
                  }`}
                  title="Deterministic Google OR-Tools CP-SAT Classical Baseline"
                >
                  <FileCode className="w-3.5 h-3.5" />
                  <span>Classical-OR Tool</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveCodeFile("cudaq_qaoa.py")}
                  className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono transition-all cursor-pointer border ${
                    activeCodeFile === "cudaq_qaoa.py"
                      ? isDark
                        ? "bg-white/[0.08] text-zinc-100 border-white/[0.2] font-semibold"
                        : "bg-slate-200 text-slate-900 border-slate-400 font-semibold"
                      : isDark
                      ? "bg-transparent hover:bg-white/[0.04] text-zinc-400 hover:text-zinc-200 border-transparent"
                      : "bg-transparent hover:bg-slate-100 text-slate-600 border-transparent"
                  }`}
                  title="NVIDIA CUDA-Q Gate-Based QAOA Script (Ising SpinOperator)"
                >
                  <FileCode className="w-3.5 h-3.5" />
                  <span>CUDA-Q (QAOA)</span>
                </button>
              </div>

              <div className="flex items-center space-x-2 shrink-0">
                {/* Honest hardware-fit indicator for CUDA-Q (QAOA) */}
                {activeCodeFile === "cudaq_qaoa.py" && (() => {
                  const nQ = qMatrix?.size ?? variables.length;
                  const fitLabel =
                    nQ <= 20
                      ? `${nQ}q · CPU / GPU ready`
                      : nQ <= 30
                      ? `${nQ}q · NVIDIA GPU target`
                      : `${nQ}q · Export for HPC / QPU`;
                  return (
                    <span
                      className={`hidden sm:inline-flex items-center px-2 py-0.5 rounded border text-[10.5px] font-mono tabular-nums ${
                        nQ <= 20
                          ? isDark
                            ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-300"
                            : "bg-emerald-50 border-emerald-200 text-emerald-700"
                          : nQ <= 30
                          ? isDark
                            ? "bg-white/[0.04] border-white/[0.10] text-zinc-300"
                            : "bg-slate-100 border-slate-200 text-slate-700"
                          : isDark
                          ? "bg-amber-500/10 border-amber-500/25 text-amber-300"
                          : "bg-amber-50 border-amber-200 text-amber-700"
                      }`}
                      title="Gate-based statevector simulation scales as 2^N"
                    >
                      {fitLabel}
                    </span>
                  );
                })()}
                {/* Inline Penalty λ Control — QUBO (solution.py) only; OR-Tools enforces hard constraints natively */}
                {activeCodeFile === "solution.py" && (
                  <label
                    className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-md border transition-colors ${
                      isDark
                        ? "bg-white/[0.03] border-white/[0.12] focus-within:border-sky-400/50"
                        : "bg-white border-slate-300 focus-within:border-[#4F46E5]"
                    }`}
                    title="QUBO Constraint Penalty Multiplier (λ) — live-updates solution.py"
                  >
                    <span className="text-[11px] text-slate-500 dark:text-zinc-400 select-none">λ</span>
                    <input
                      type="number"
                      min="0.1"
                      step="0.5"
                      value={penaltyLambda}
                      onChange={(e) => handleInlinePenaltyChange(parseFloat(e.target.value) || 1.0)}
                      className={`w-14 bg-transparent border-0 p-0 text-[11px] font-mono outline-none font-semibold tabular-nums ${
                        isDark ? "text-zinc-100" : "text-slate-900"
                      }`}
                    />
                  </label>
                )}
              </div>
            </div>

            {/* Monaco Editor Container */}
            <div
              style={{
                backgroundColor: isDark ? "#090A0D" : "#FAFBFC",
              }}
              className="w-full min-w-0 max-w-full flex-1 relative overflow-hidden min-h-[160px]"
            >
              <MonacoEditor
                height="100%"
                width="100%"
                language="python"
                theme={isDark ? "quantum-dark" : "quantum-light"}
                beforeMount={handleBeforeMount}
                value={editorDraft}
                onChange={handleDebouncedEditorChange}
                options={{
                  fontSize: 12,
                  fontFamily: "JetBrains Mono, Menlo, monospace",
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  lineNumbers: "on",
                  automaticLayout: true,
                  tabSize: 4,
                  wordWrap: "on",
                }}
              />
            </div>

            {/* Collapsible Terminal Drawer — Deliberate Dark Embedded Terminal (#111827) in Light Mode */}
            {showTerminal && (
              <div
                style={{
                  backgroundColor: isDark ? "#07080B" : "#111827",
                }}
                className={`w-full h-44 sm:h-48 border-t flex flex-col shrink-0 overflow-hidden font-mono text-xs ${
                  isDark ? "border-white/[0.08]" : "border-[#1F2937]"
                }`}
              >
                {/* Terminal Header */}
                <div
                  style={{
                    backgroundColor: isDark ? "#090A0D" : "#1F2937",
                  }}
                  className="h-7 px-3 border-b border-white/[0.08] text-slate-300 flex items-center justify-between shrink-0 select-none"
                >
                  <div className="flex items-center space-x-2 text-[11px]">
                    <span className="font-semibold text-slate-100 flex items-center space-x-1.5">
                      <Terminal className="w-3.5 h-3.5 text-[#60A5FA]" />
                      <span>Terminal</span>
                    </span>
                    <span className="text-[10px] text-slate-400">stdout / stderr</span>
                  </div>
                  <div className="flex items-center space-x-1.5">
                    {execution && (
                      <button
                        type="button"
                        onClick={() => handleSelectTab("results")}
                        className="px-2 py-0.5 rounded text-[10px] bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.14] text-slate-100 transition-colors cursor-pointer"
                        title="Open side-by-side Quantum vs. OR-Tools Result comparison"
                      >
                        View Result Comparison →
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setTerminalLogs(() => [])}
                      className="px-1.5 py-0.5 rounded text-[10px] text-slate-400 hover:text-slate-100 hover:bg-white/[0.08] transition-colors cursor-pointer"
                      title="Clear terminal"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowTerminal(false)}
                      className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-white/[0.08] transition-colors cursor-pointer"
                      title="Hide terminal"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Terminal Output */}
                <div className="flex-1 p-2.5 overflow-y-auto space-y-1 text-[11px] leading-relaxed custom-scrollbar select-text">
                  {terminalLogs.length === 0 ? (
                    <div className="text-slate-500 text-[10px]">No execution logs yet. Click &quot;Run Parallel&quot; to execute.</div>
                  ) : (
                    terminalLogs.map((log, idx) => {
                      const isPrompt = log.startsWith(">");
                      const isOk = log.startsWith("[OK]") || log.includes("optimal") || log.includes("Optimal");
                      const isWarn = log.startsWith("[WARN]") || log.includes("INFEASIBLE") || log.includes("STOPPED");
                      const isErr = log.startsWith("[ERROR]") || log.startsWith("[FAIL]") || log.startsWith("[STDERR]");
                      return (
                        <div
                          key={idx}
                          className={`${
                            isPrompt
                              ? "text-[#60A5FA] font-semibold"
                              : isOk
                              ? "text-[#34D399]"
                              : isErr
                              ? "text-[#F87171]"
                              : isWarn
                              ? "text-[#FBBF24]"
                              : "text-[#D1D5DB]"
                          }`}
                        >
                          {log}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* Status Bar */}
            <div
              style={{
                backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
              }}
              className={`h-7 px-3 border-t flex items-center justify-between text-[11px] font-mono shrink-0 select-none ${
                isDark ? "border-white/[0.08] text-zinc-400" : "border-slate-200 text-slate-600"
              }`}
            >
              <div className="flex items-center space-x-2">
                <span className="text-slate-500 dark:text-zinc-500 text-[10px]">Python 3.11</span>
                <span className="text-slate-300 dark:text-zinc-600">·</span>
                <span className="text-slate-500 dark:text-zinc-500 text-[10px]">
                  {activeCodeFile === "ortools_baseline.py"
                    ? "ortools.sat.python.cp_model (CP-SAT)"
                    : "dimod / dwave-neal (QUBO)"}
                </span>
              </div>

              <div className="flex items-center space-x-1">
                <button
                  type="button"
                  onClick={() => setShowTerminal((prev) => !prev)}
                  className="px-2 py-0.5 rounded text-[10px] text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 dark:text-zinc-400 dark:hover:text-zinc-200 dark:hover:bg-white/[0.06] transition-colors cursor-pointer flex items-center space-x-1"
                >
                  <Terminal className="w-3 h-3 text-[#2E65BF] dark:text-sky-400" />
                  <span>Terminal {showTerminal ? "(hide)" : "(show)"}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {/* TAB 7: RESULTS (Minimalist Verdict, Solver Comparison & Decision Variables)      */}
        {/* ════════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === "results" && (
          <div className="space-y-6 max-w-4xl text-xs">
            {!execution ? (
              <div
                className={`py-8 rounded-lg border border-dashed text-center text-xs font-sans ${
                  isDark ? "border-white/[0.08] text-zinc-500" : "border-slate-200 text-slate-500"
                }`}
              >
                No execution results yet. Run D-Wave QUBO, Google OR-Tools, or both in parallel from the top bar.
              </div>
            ) : (() => {
              const comp = execution.solverComparison;
              const qRan = comp
                ? comp.quantum.status !== "NOT_RUN" &&
                  comp.quantum.status !== "SKIPPED" &&
                  (comp.quantum.objective_value !== null || comp.quantum.solve_time_ms !== null)
                : true;
              const cRan = Boolean(
                comp &&
                  comp.classical.status !== "NOT_RUN" &&
                  comp.classical.status !== "SKIPPED" &&
                  (comp.classical.objective_value !== null || comp.classical.solve_time_ms !== null)
              );
              const bothRan = qRan && cRan;
              const totalConstraints = mathModel?.constraints?.length || comp?.quantum?.constraints_total || 0;
              const isTrivialZero =
                totalConstraints === 0 &&
                (execution.selectedVariables?.length || 0) === 0 &&
                (execution.objectiveValue === null || Math.abs(execution.objectiveValue) < 1e-6);
              const isZeroObjective =
                Boolean(mathModel) &&
                ["", "0", "0.0", "(0)", "(0.0)", "-0", "-0.0"].includes((mathModel.objectiveExpr || "").trim());

              const overallStatus = classifyOverallExecution(execution);
              const qSideClass = classifySolverSide(comp?.quantum, "quantum", comp);
              const cSideClass = classifySolverSide(comp?.classical, "classical", comp);

              const dotForTone = (tone: string | undefined) =>
                tone === "optimal"
                  ? "bg-emerald-400"
                  : tone === "error"
                  ? "bg-rose-400"
                  : tone === "warning"
                  ? "bg-amber-400"
                  : isDark
                  ? "bg-zinc-500"
                  : "bg-slate-400";

              const verdictTitle = isTrivialZero
                ? "Unconstrained Trivial Zero State"
                : isZeroObjective
                ? "Objective Expression Missing (Constant 0)"
                : bothRan && comp?.verdict_badge
                ? comp.verdict_badge
                : qRan && !cRan
                ? `D-Wave QUBO · ${qSideClass.label}`
                : cRan && !qRan
                ? `Google OR-Tools · ${cSideClass.label}`
                : execution.feasible
                ? "Feasible Solution Found"
                : "Constraint Bounds Infeasible";

              const fmtSec = (ms: number | null | undefined) => {
                if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
                return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
              };

              const qObjRaw = comp?.quantum?.objective_value ?? execution.objectiveValue;
              const qObjDisplay =
                typeof qObjRaw === "number" && Number.isFinite(qObjRaw)
                  ? Number.isInteger(qObjRaw)
                    ? qObjRaw.toLocaleString()
                    : qObjRaw.toFixed(2)
                  : "—";
              const cObjRaw = comp?.classical?.objective_value;
              const cObjDisplay =
                typeof cObjRaw === "number" && Number.isFinite(cObjRaw)
                  ? Number.isInteger(cObjRaw)
                    ? cObjRaw.toLocaleString()
                    : cObjRaw.toFixed(2)
                  : "—";

              const qSat = comp ? comp.quantum.constraints_satisfied : execution.feasible ? totalConstraints : 0;
              const qTot = comp ? comp.quantum.constraints_total : totalConstraints;
              const cSat = comp ? comp.classical.constraints_satisfied : null;
              const cTot = comp ? comp.classical.constraints_total : totalConstraints;

              // Gap vs Problem Library verified best-known value
              const libGap = (obj: number | null | undefined, feasible: boolean | null | undefined) => {
                if (!libraryReference) return null;
                if (typeof obj !== "number" || !feasible) return "no feasible solution";
                const best = libraryReference.bestKnown.value;
                if (Math.abs(best) < 1e-9) return Math.abs(obj) < 1e-6 ? "0.00% gap" : "gap undefined";
                const pct = (Math.abs(obj - best) / Math.abs(best)) * 100;
                const worse = libraryReference.objectiveSense === "Minimize" ? obj > best : obj < best;
                return pct < 0.005
                  ? "matches best known"
                  : `${pct.toFixed(2)}% ${worse ? "worse than" : "better than"} best known`;
              };
              const libQuantumGap = qRan ? libGap(qObjRaw, comp?.quantum?.feasible ?? execution.feasible) : null;
              const libClassicalGap = cRan ? libGap(cObjRaw, comp?.classical?.feasible) : null;

              const allRows: Array<{ name: string; qVal: number; cVal: number | null }> = (
                Object.keys(execution.solution || {}).length > 0
                  ? Object.entries(execution.solution || {})
                  : variables.map((v) => [
                      v.name,
                      execution.selectedVariables?.includes(v.name) ? 1 : 0,
                    ] as [string, number])
              ).map(([name, qVal]) => ({
                name,
                qVal: Number(qVal),
                cVal: cRan && comp
                  ? comp.classical.selected_variables?.includes(name)
                    ? 1
                    : 0
                  : null,
              }));

              const activeRows = allRows.filter((r) => (qRan && r.qVal > 0) || (r.cVal !== null && r.cVal > 0));
              const displayedRows = resultVarFilter === "active" && activeRows.length > 0 ? activeRows : allRows;

              return (
                <>
                  {/* Top Hairline Verdict Strip (matches Solver tab aesthetic) */}
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b ${
                      isDark ? "border-white/[0.08]" : "border-slate-200"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotForTone(overallStatus.tone)}`} />
                      <h3 className={`text-xs font-sans font-medium truncate ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                        {verdictTitle}
                      </h3>
                    </div>

                    {bothRan && comp && (
                      <div className={`flex items-center gap-3 text-[11px] font-mono tabular-nums ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                        <span>
                          Gap{" "}
                          <strong className={isDark ? "text-zinc-200 font-medium" : "text-slate-900 font-medium"}>
                            {comp.optimality_gap_pct !== null ? `${comp.optimality_gap_pct.toFixed(2)}%` : "—"}
                          </strong>
                        </span>
                        <span>·</span>
                        <span>
                          Overlap{" "}
                          <strong className={isDark ? "text-zinc-200 font-medium" : "text-slate-900 font-medium"}>
                            {comp.decision_overlap_pct !== null ? `${comp.decision_overlap_pct}%` : "—"}
                          </strong>
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Calm Side-by-Side Solver Result Cards (collapses to 1 column when only 1 solver ran) */}
                  <div className={`grid grid-cols-1 ${bothRan ? "sm:grid-cols-2" : ""} gap-4`}>
                    {qRan && (
                      <div
                        className={`rounded-lg border p-4 space-y-4 ${
                          isDark ? "bg-white/[0.015] border-white/[0.08]" : "bg-white border-slate-200"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className={`text-xs font-sans font-medium ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                              D-Wave QUBO
                            </div>
                            <div className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                              Simulated Annealing (neal)
                            </div>
                          </div>
                          <span className={`inline-flex items-center gap-1.5 text-[11px] font-sans ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${dotForTone(isTrivialZero ? "warning" : qSideClass.tone)}`} />
                            <span>{isTrivialZero ? "UNCONSTRAINED" : qSideClass.label}</span>
                          </span>
                        </div>

                        <div className="flex items-baseline gap-2">
                          <span className={`text-2xl font-mono font-semibold tabular-nums tracking-tight ${isDark ? "text-white" : "text-slate-950"}`}>
                            {qObjDisplay}
                          </span>
                          <span className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                            objective
                          </span>
                        </div>

                        <div className={`divide-y text-xs ${isDark ? "divide-white/[0.06] border-t border-white/[0.06]" : "divide-slate-100 border-t border-slate-100"}`}>
                          <div className="py-2 flex items-center justify-between gap-2">
                            <span className={`font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>Constraints</span>
                            <span
                              className={`font-mono tabular-nums ${
                                qTot > 0 && qSat < qTot
                                  ? isDark
                                    ? "text-amber-400"
                                    : "text-amber-700"
                                  : isDark
                                  ? "text-zinc-200"
                                  : "text-slate-800"
                              }`}
                            >
                              {qSat} / {qTot}
                            </span>
                          </div>
                          <div className="py-2 flex items-center justify-between gap-2">
                            <span className={`font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>Runtime</span>
                            <span className={`font-mono tabular-nums ${isDark ? "text-zinc-200" : "text-slate-800"}`}>
                              {fmtSec(comp?.quantum?.solve_time_ms)}{" "}
                              <span className={isDark ? "text-zinc-500" : "text-slate-400"}>
                                · {(execution.numReads ?? 5000).toLocaleString()} reads
                              </span>
                            </span>
                          </div>
                          <div className="py-2 flex items-center justify-between gap-2">
                            <span className={`font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>Encoding</span>
                            <span className={`font-mono tabular-nums ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                              λ = {comp?.quantum?.penalty_lambda ?? execution.penaltyWeight ?? penaltyLambda} · {comp?.quantum?.logical_qubits ?? variables.length} qubits
                            </span>
                          </div>
                        </div>

                        <div className={`pt-2 border-t ${isDark ? "border-white/[0.06]" : "border-slate-100"}`}>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveCodeFile("solution.py");
                              handleSelectTab("code");
                            }}
                            className={`text-[11px] font-sans transition-colors cursor-pointer ${
                              isDark ? "text-zinc-400 hover:text-white" : "text-slate-500 hover:text-slate-950"
                            }`}
                          >
                            Open DWave-QUBO code →
                          </button>
                        </div>
                      </div>
                    )}

                    {cRan && comp && (
                      <div
                        className={`rounded-lg border p-4 space-y-4 ${
                          isDark ? "bg-white/[0.015] border-white/[0.08]" : "bg-white border-slate-200"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className={`text-xs font-sans font-medium ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                              Google OR-Tools
                            </div>
                            <div className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                              CP-SAT Exact Branch-and-Cut
                            </div>
                          </div>
                          <span className={`inline-flex items-center gap-1.5 text-[11px] font-sans ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${dotForTone(isTrivialZero ? "warning" : cSideClass.tone)}`} />
                            <span>{isTrivialZero ? "UNCONSTRAINED" : cSideClass.label}</span>
                          </span>
                        </div>

                        <div className="flex items-baseline gap-2">
                          <span className={`text-2xl font-mono font-semibold tabular-nums tracking-tight ${isDark ? "text-white" : "text-slate-950"}`}>
                            {cObjDisplay}
                          </span>
                          <span className={`text-[11px] font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                            objective
                          </span>
                        </div>

                        <div className={`divide-y text-xs ${isDark ? "divide-white/[0.06] border-t border-white/[0.06]" : "divide-slate-100 border-t border-slate-100"}`}>
                          <div className="py-2 flex items-center justify-between gap-2">
                            <span className={`font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>Constraints</span>
                            <span
                              className={`font-mono tabular-nums ${
                                cSat !== null && cTot > 0 && cSat < cTot
                                  ? isDark
                                    ? "text-amber-400"
                                    : "text-amber-700"
                                  : isDark
                                  ? "text-zinc-200"
                                  : "text-slate-800"
                              }`}
                            >
                              {cSat !== null ? `${cSat} / ${cTot}` : `— / ${cTot}`}
                            </span>
                          </div>
                          <div className="py-2 flex items-center justify-between gap-2">
                            <span className={`font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>Runtime</span>
                            <span className={`font-mono tabular-nums ${isDark ? "text-zinc-200" : "text-slate-800"}`}>
                              {fmtSec(comp.classical.solve_time_ms)}{" "}
                              <span className={isDark ? "text-zinc-500" : "text-slate-400"}>
                                · deterministic
                              </span>
                            </span>
                          </div>
                          <div className="py-2 flex items-center justify-between gap-2">
                            <span className={`font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}>Encoding</span>
                            <span className={`font-mono ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                              Hard constraints · 0 slack
                            </span>
                          </div>
                        </div>

                        <div className={`pt-2 border-t ${isDark ? "border-white/[0.06]" : "border-slate-100"}`}>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveCodeFile("ortools_baseline.py");
                              handleSelectTab("code");
                            }}
                            className={`text-[11px] font-sans transition-colors cursor-pointer ${
                              isDark ? "text-zinc-400 hover:text-white" : "text-slate-500 hover:text-slate-950"
                            }`}
                          >
                            Open Classical-OR Tool code →
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Library Best-Known Reference (hairline row, only for Library-origin problems) */}
                  {libraryReference && (
                    <div
                      className={`py-2.5 border-t border-b flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-mono ${
                        isDark ? "border-white/[0.08] text-zinc-400" : "border-slate-200 text-slate-600"
                      }`}
                    >
                      <span>
                        Library best known:{" "}
                        <strong className={isDark ? "text-zinc-100" : "text-slate-900"}>
                          {libraryReference.bestKnown.value}
                        </strong>{" "}
                        <span className={isDark ? "text-zinc-500" : "text-slate-400"}>
                          ({libraryReference.bestKnown.kind === "published_optimal" ? "published optimal" : "proven optimal"})
                        </span>
                      </span>
                      <span className={isDark ? "text-zinc-400" : "text-slate-600"}>
                        {libQuantumGap && <>D-Wave: {libQuantumGap}</>}
                        {libQuantumGap && libClassicalGap && " · "}
                        {libClassicalGap && <>OR-Tools: {libClassicalGap}</>}
                      </span>
                    </div>
                  )}

                  {/* Decision Variables — Unified Hairline Table */}
                  <section className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className={`text-xs font-sans font-medium ${isDark ? "text-zinc-200" : "text-slate-900"}`}>
                        Decision Variables
                      </span>
                      <div
                        className={`inline-flex items-center p-0.5 rounded-md border font-sans text-[11px] ${
                          isDark ? "bg-white/[0.03] border-white/[0.08]" : "bg-slate-100 border-slate-200"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setResultVarFilter("active")}
                          className={`px-2.5 py-0.5 rounded transition-colors cursor-pointer ${
                            resultVarFilter === "active"
                              ? isDark
                                ? "bg-white/[0.12] text-white font-medium"
                                : "bg-white text-slate-900 font-medium shadow-2xs"
                              : isDark
                              ? "text-zinc-400 hover:text-zinc-200"
                              : "text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          Active ({activeRows.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setResultVarFilter("all")}
                          className={`px-2.5 py-0.5 rounded transition-colors cursor-pointer ${
                            resultVarFilter === "all"
                              ? isDark
                                ? "bg-white/[0.12] text-white font-medium"
                                : "bg-white text-slate-900 font-medium shadow-2xs"
                              : isDark
                              ? "text-zinc-400 hover:text-zinc-200"
                              : "text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          All ({allRows.length})
                        </button>
                      </div>
                    </div>

                    <div
                      className={`w-full border-t border-b overflow-x-auto custom-scrollbar ${
                        isDark ? "border-white/[0.08]" : "border-slate-200"
                      }`}
                    >
                      <table className="w-full text-left border-collapse text-xs">
                        <thead
                          className={`border-b text-[11px] font-sans ${
                            isDark ? "border-white/[0.06] text-zinc-500" : "border-slate-200 text-slate-500"
                          }`}
                        >
                          <tr>
                            <th className="py-2 pr-4 font-medium">Variable</th>
                            {qRan && <th className="py-2 px-4 font-medium text-right">D-Wave QUBO</th>}
                            {cRan && <th className="py-2 pl-4 font-medium text-right">Google OR-Tools</th>}
                          </tr>
                        </thead>
                        <tbody className={`divide-y font-mono tabular-nums ${isDark ? "divide-white/[0.05]" : "divide-slate-100"}`}>
                          {displayedRows.length === 0 ? (
                            <tr>
                              <td
                                colSpan={1 + (qRan ? 1 : 0) + (cRan ? 1 : 0)}
                                className={`py-6 text-center font-sans ${isDark ? "text-zinc-500" : "text-slate-500"}`}
                              >
                                No variables selected in this state.
                              </td>
                            </tr>
                          ) : (
                            displayedRows.map((row) => {
                              const qActive = qRan && row.qVal > 0;
                              const cActive = cRan && row.cVal !== null && row.cVal > 0;
                              const differs = bothRan && qActive !== cActive;
                              return (
                                <tr
                                  key={row.name}
                                  className={`transition-colors ${
                                    isDark ? "hover:bg-white/[0.02]" : "hover:bg-slate-50"
                                  }`}
                                >
                                  <td
                                    className={`py-2 pr-4 ${
                                      differs
                                        ? isDark
                                          ? "text-amber-300 font-medium"
                                          : "text-amber-800 font-medium"
                                        : qActive || cActive
                                        ? isDark
                                          ? "text-zinc-100 font-medium"
                                          : "text-slate-900 font-medium"
                                        : isDark
                                        ? "text-zinc-500"
                                        : "text-slate-400"
                                    }`}
                                  >
                                    {row.name}
                                  </td>
                                  {qRan && (
                                    <td
                                      className={`py-2 px-4 text-right ${
                                        qActive
                                          ? isDark
                                            ? "text-zinc-100 font-semibold"
                                            : "text-slate-900 font-semibold"
                                          : isDark
                                          ? "text-zinc-600"
                                          : "text-slate-400"
                                      }`}
                                    >
                                      {row.qVal}
                                    </td>
                                  )}
                                  {cRan && (
                                    <td
                                      className={`py-2 pl-4 text-right ${
                                        cActive
                                          ? isDark
                                            ? "text-zinc-100 font-semibold"
                                            : "text-slate-900 font-semibold"
                                          : isDark
                                          ? "text-zinc-600"
                                          : "text-slate-400"
                                      }`}
                                    >
                                      {row.cVal}
                                    </td>
                                  )}
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </>
              );
            })()}
          </div>
        )}
      </div>
      </div>

      {/* ════════════════════════════════════════════════════════════════════════════════ */}
      {/* ── RIGHT PANE: PERMANENT GURU AI ASSISTANT (Right 35% — reduced by 30%) ──      */}
      {/* ════════════════════════════════════════════════════════════════════════════════ */}
      <div
        style={{
          width: "35%",
          minWidth: 0,
          maxWidth: "35%",
          flexBasis: "35%",
          flexGrow: 0,
          flexShrink: 0,
          backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
        }}
        className="h-full flex flex-col min-w-0 min-h-0 overflow-hidden"
      >
        {/* Chat Body */}
        <div className="flex-1 overflow-y-auto custom-scrollbar p-3 sm:p-4 min-h-0">
          {guruAiMessages.length === 0 ? (
            /* Clean Empty State */
            <div className="h-full flex flex-col items-center justify-center p-6 text-center space-y-3">
              <div
                className={`w-9 h-9 rounded-full border flex items-center justify-center ${
                  isDark
                    ? "bg-white/[0.04] border-white/[0.12] text-zinc-200"
                    : "bg-[#F3E8FF] border-[#E9D5FF] text-[#7C3AED]"
                }`}
              >
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="space-y-1 max-w-sm">
                <div className={`text-xs font-semibold ${isDark ? "text-zinc-100" : "text-[#1E293B]"}`}>
                  Guru AI Formulation Assistant
                </div>
                <p className={`text-[11px] leading-relaxed ${isDark ? "text-zinc-500" : "text-[#64748B]"}`}>
                  Ask questions about your formulation, penalty tuning, constraints, or solver output.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-1.5 pt-2 max-w-md">
                {GURU_QUICK_PROMPTS.map((p, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={isGuruAiThinking}
                    onClick={() => handleSendGuruAiMessage(p.query)}
                    className={`text-[11px] px-3 py-1 rounded-full border transition-all cursor-pointer active:scale-95 ${
                      isDark
                        ? "bg-white/[0.03] hover:bg-white/[0.08] text-zinc-300 hover:text-white border-white/[0.1]"
                        : "bg-white hover:bg-[#EEF2FF] text-[#475569] hover:text-[#3730A3] border-[#E2E8F0] hover:border-[#C7D2FE]"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            /* Message List */
            <div className="space-y-3">
              {guruAiMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.sender === "user" ? "items-end" : "items-start"
                  }`}
                >
                  <div
                    style={{
                      backgroundColor:
                        msg.sender === "user"
                          ? isDark
                            ? "#111216"
                            : "#EEF2FF"
                          : isDark
                          ? "rgba(14, 16, 22, 0.94)"
                          : "#FFFFFF",
                      boxShadow:
                        msg.sender === "assistant"
                          ? isDark
                            ? "inset 0 1px 0 rgba(255, 255, 255, 0.07), 0 4px 18px -6px rgba(0, 0, 0, 0.55)"
                            : "inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 2px 10px -4px rgba(15, 23, 42, 0.08)"
                          : undefined,
                    }}
                    className={`relative overflow-hidden rounded-xl border leading-relaxed text-xs font-mono transition-colors duration-200 ${
                      msg.sender === "user"
                        ? isDark
                          ? "p-3 max-w-[88%] border-white/[0.14] text-zinc-100"
                          : "p-3 max-w-[88%] border-[#C7D2FE] text-[#27345A]"
                        : isDark
                        ? "pl-4 pr-3 py-3 w-full border-white/[0.13] hover:border-white/[0.2] text-zinc-200"
                        : "pl-4 pr-3 py-3 w-full border-slate-200/90 hover:border-slate-300 text-[#1E293B]"
                    }`}
                  >
                    {msg.sender === "assistant" && (
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute left-0 top-0 bottom-0 w-[2.5px] bg-gradient-to-b opacity-85 ${
                          isDark
                            ? "from-sky-400 via-indigo-400 to-violet-500"
                            : "from-sky-500 via-indigo-500 to-violet-500"
                        }`}
                      />
                    )}
                    {msg.sender === "assistant" ? (
                      <div className="space-y-2">
                        <IdeMarkdownRenderer content={msg.text} isDark={isDark} />
                        {msg.suggestedCode && (
                          <div className="pt-2 border-t border-[#E2E8F0] dark:border-white/[0.08] flex items-center justify-between gap-2">
                            <span className="text-[10px] text-[#64748B] dark:text-zinc-400">Suggested Code Update Available</span>
                            <button
                              type="button"
                              onClick={() => {
                                onChangeCode(msg.suggestedCode!);
                                handleSelectTab("code");
                              }}
                              className={`px-2 py-1 rounded border text-[10px] font-semibold transition-all cursor-pointer active:scale-95 flex items-center space-x-1 ${
                                isDark
                                  ? "bg-white/[0.08] hover:bg-white/[0.14] border-white/[0.18] text-zinc-100"
                                  : "bg-[#EEF2FF] hover:bg-[#E0E7FF] border-[#C7D2FE] text-[#3730A3]"
                              }`}
                            >
                              <FileCode className="w-3 h-3" />
                              <span>Apply to solution.py</span>
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="whitespace-pre-wrap">{msg.text}</div>
                    )}
                  </div>
                  <span className="text-[10px] font-mono text-[#94A3B8] dark:text-zinc-500 mt-1 px-1">
                    {msg.timestamp}
                  </span>
                </div>
              ))}

              {/* Thinking animation — Left Accent Rail */}
              {isGuruAiThinking && (
                <div className="flex flex-col items-start w-full">
                  <div
                    style={{
                      backgroundColor: isDark ? "rgba(14, 16, 22, 0.94)" : "#FFFFFF",
                      boxShadow: isDark
                        ? "inset 0 1px 0 rgba(255, 255, 255, 0.07), 0 4px 18px -6px rgba(0, 0, 0, 0.55)"
                        : "inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 2px 10px -4px rgba(15, 23, 42, 0.08)",
                    }}
                    className={`relative overflow-hidden pl-4 pr-3 py-3 w-full rounded-xl border text-xs font-mono flex items-center space-x-2 ${
                      isDark
                        ? "border-white/[0.13] text-zinc-300"
                        : "border-slate-200/90 text-slate-700"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute left-0 top-0 bottom-0 w-[2.5px] bg-gradient-to-b animate-pulse shadow-[0_0_12px_rgba(56,189,248,0.55)] ${
                        isDark
                          ? "from-sky-400 via-indigo-400 to-violet-500"
                          : "from-sky-500 via-indigo-500 to-violet-500"
                      }`}
                    />
                    <RotateCw className={`w-3.5 h-3.5 animate-spin shrink-0 ${isDark ? "text-sky-400" : "text-indigo-600"}`} />
                    <span>Analyzing problem formulation, penalty λ, and solution.py...</span>
                  </div>
                </div>
              )}

              <div ref={chatEndRef} />
            </div>
          )}
        </div>

        {/* Input Bar pinned to bottom */}
        <div
          style={{
            backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
          }}
          className={`p-2.5 sm:p-3 border-t shrink-0 ${
            isDark ? "border-white/[0.08]" : "border-slate-200"
          }`}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendGuruAiMessage();
            }}
            className="w-full flex flex-col"
          >
            <div
              style={{
                backgroundColor: isDark ? "#0C0D11" : "#FFFFFF",
              }}
              className={`w-full rounded-xl border p-2.5 transition-all ${
                isDark
                  ? "border-white/[0.1] focus-within:border-white/[0.24]"
                  : "border-slate-300 focus-within:border-slate-500 shadow-xs"
              }`}
            >
              <textarea
                rows={2}
                value={guruAiInput}
                onChange={(e) => setGuruAiInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSendGuruAiMessage();
                  }
                }}
                placeholder="Ask Guru AI about this formulation, penalty λ, constraints, or solution.py..."
                disabled={isGuruAiThinking}
                className={`w-full bg-transparent text-xs font-mono outline-none resize-none custom-scrollbar leading-relaxed ${
                  isDark
                    ? "text-zinc-100 placeholder-zinc-500"
                    : "text-slate-900 placeholder-slate-400"
                } ${isGuruAiThinking ? "opacity-60 cursor-not-allowed" : ""}`}
              />

              {/* Clean Action Footer row */}
              <div className="flex items-center justify-between pt-1.5 mt-1 gap-2">
                <div className="flex items-center space-x-2 min-w-0">
                  {guruAiMessages.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearGuruAi}
                      className="flex items-center space-x-1 text-[11px] text-zinc-500 hover:text-zinc-300 transition-colors cursor-pointer py-1 px-1.5 rounded hover:bg-white/[0.04]"
                      title="Clear conversation"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Clear chat</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleSelectTab("code")}
                    className={`flex items-center space-x-1 px-2 py-0.5 rounded-md text-[10px] font-mono transition-all cursor-pointer border ${
                      activeTab === "code"
                        ? isDark
                          ? "bg-white/[0.08] text-zinc-100 border-white/[0.2]"
                          : "bg-[#EEF2FF] text-[#3730A3] border-[#C7D2FE] font-medium"
                        : isDark
                        ? "bg-white/[0.03] hover:bg-white/[0.07] text-zinc-400 hover:text-zinc-200 border-white/[0.1]"
                        : "bg-slate-50 hover:bg-[#F1F5F9] text-[#475569] hover:text-[#1E293B] border-[#E2E8F0]"
                    }`}
                    title="Open solution.py in Code Editor tab"
                  >
                    <FileCode className={`w-3 h-3 ${isDark ? "text-zinc-400" : activeTab === "code" ? "text-[#4F46E5]" : "text-[#64748B]"}`} />
                    <span>solution.py</span>
                  </button>
                </div>

                {isGuruAiThinking ? (
                  <button
                    type="button"
                    onClick={handleStopGuruAi}
                    className="px-3 py-1.5 rounded-lg text-xs font-mono font-medium flex items-center space-x-1.5 transition-all cursor-pointer bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 hover:text-white border border-rose-500/40 shadow-xs active:scale-95"
                    title="Terminate Guru AI request"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!guruAiInput.trim() || isGuruAiThinking}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono font-medium flex items-center space-x-1.5 transition-all cursor-pointer ${
                      guruAiInput.trim() && !isGuruAiThinking
                        ? isDark
                          ? "bg-zinc-100 hover:bg-white text-black shadow-xs active:scale-95"
                          : "bg-slate-900 hover:bg-slate-800 text-white shadow-xs active:scale-95"
                        : "bg-white/[0.04] text-zinc-500 border border-white/[0.06] cursor-not-allowed"
                    }`}
                    title="Send message (Enter)"
                  >
                    <span>Send</span>
                    <Send className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
