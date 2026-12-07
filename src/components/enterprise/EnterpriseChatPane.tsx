"use client";

import React, { useState, useRef, useEffect } from "react";
import {
  Send,
  RotateCw,
  Loader2,
  Check,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  AlertTriangle,
  Square,
} from "lucide-react";
import { EnterpriseChatMessage } from "./types";
import { classifyOverallExecution } from "./adapters";
import { ModelAuditCard } from "./ModelAuditCard";
import type { ComputedModelAudit } from "./modelAudit";

interface EnterpriseChatPaneProps {
  isDark: boolean;
  messages: EnterpriseChatMessage[];
  isStreaming: boolean;
  isExecuting?: boolean;
  isLoadingProjects?: boolean;
  onSendMessage: (text: string) => void;
  onStopStreaming?: () => void;
  onClearChat: () => void;
  onFocusWorkbench?: () => void;
  onOpenVisualPlan?: () => void;
  onCompile?: () => void;
  canCompile?: boolean;
  onRunParallel?: () => void;
  onRunDwave?: () => void;
  onRunOrtools?: () => void;
  canRunParallel?: boolean;
  canRunDwave?: boolean;
  canRunOrtools?: boolean;
  onOpenProblemVault?: () => void;
  onNewProject?: () => void;
  modelAudit?: ComputedModelAudit | null;
  onConfirmAudit?: () => void;
  onAuditCorrection?: (note: string) => void;
}

export function EnterpriseChatPane({
  isDark,
  messages,
  isStreaming,
  isExecuting = false,
  isLoadingProjects = false,
  onSendMessage,
  onStopStreaming,
  onClearChat,
  onFocusWorkbench,
  onOpenVisualPlan,
  onCompile,
  canCompile = false,
  onRunParallel,
  onRunDwave,
  onRunOrtools,
  canRunParallel = false,
  canRunDwave = false,
  canRunOrtools = false,
  onOpenProblemVault,
  onNewProject,
  modelAudit = null,
  onConfirmAudit,
  onAuditCorrection,
}: EnterpriseChatPaneProps) {
  const [inputText, setInputText] = useState("");
  const [expandedStepsMap, setExpandedStepsMap] = useState<Record<string, boolean>>({});
  const [expandedDecisionsMap, setExpandedDecisionsMap] = useState<Record<string, boolean>>({});
  const [openExecMenuMsgId, setOpenExecMenuMsgId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const formatSolveTime = (ms: number | null | undefined): string => {
    if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
    if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
    return `${Math.round(ms)}ms`;
  };

  useEffect(() => {
    if (!openExecMenuMsgId) return;
    const handleOutside = () => setOpenExecMenuMsgId(null);
    document.addEventListener("click", handleOutside);
    return () => document.removeEventListener("click", handleOutside);
  }, [openExecMenuMsgId]);

  const prevMsgCountRef = useRef<number>(messages.length);
  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    const grew = messages.length > prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;
    if (grew || isStreaming) {
      scrollToBottom();
    }
  }, [messages.length, isStreaming]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = inputText.trim();
    if (!clean || isStreaming) return;
    onSendMessage(clean);
    setInputText("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const toggleSteps = (msgId: string) => {
    setExpandedStepsMap((prev) => ({
      ...prev,
      [msgId]: !prev[msgId],
    }));
  };

  return (
    <div
      style={{
        backgroundColor: isDark ? "#0E0F13" : "#FFFFFF",
      }}
      className={`h-full flex flex-col min-w-0 transition-colors ${
        isDark ? "text-zinc-100" : "text-slate-900"
      }`}
    >
      {/* ── MESSAGES SCROLL AREA ── */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6 custom-scrollbar">
        {messages.length === 0 ? (
          isLoadingProjects ? (
            <div className="h-full flex items-center justify-center">
              <span className={`text-xs font-mono ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                Loading workspace...
              </span>
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-center p-4 max-w-md mx-auto space-y-5">
              <div className="space-y-1.5">
                <h3 className={`text-base font-semibold font-sans tracking-tight ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                  Describe an optimization problem
                </h3>
                <p className={`text-[12.5px] leading-relaxed font-sans ${isDark ? "text-zinc-400" : "text-slate-600"}`}>
                  Formulates constraints and compiles both D-Wave QUBO (simulated annealing) and Google OR-Tools CP-SAT side-by-side.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {onOpenProblemVault && (
                  <button
                    type="button"
                    onClick={onOpenProblemVault}
                    className={`px-3.5 py-2 rounded-lg text-xs font-mono font-medium border inline-flex items-center gap-2 transition-colors cursor-pointer ${
                      isDark
                        ? "bg-white/[0.08] hover:bg-white/[0.14] border-white/[0.14] text-zinc-100"
                        : "bg-slate-900 hover:bg-slate-800 border-slate-900 text-white"
                    }`}
                  >
                    <span>Browse Problem Vault</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
                {onNewProject && (
                  <button
                    type="button"
                    onClick={onNewProject}
                    className={`px-3.5 py-2 rounded-lg text-xs font-mono border transition-colors cursor-pointer ${
                      isDark
                        ? "bg-transparent hover:bg-white/[0.04] border-white/[0.10] text-zinc-300"
                        : "bg-white hover:bg-slate-50 border-slate-200 text-slate-700"
                    }`}
                  >
                    New Project
                  </button>
                )}
              </div>
            </div>
          )
        ) : (
          <div className="max-w-3xl mx-auto w-full space-y-6">
          {messages.map((msg, msgIdx) => {
            const isLatestAssistant =
              msg.sender === "assistant" &&
              messages.slice(msgIdx + 1).every((m) => m.sender !== "assistant");
            const hasSteps = msg.pipelineSteps && msg.pipelineSteps.length > 0;
            const hasFailedStep = Boolean(msg.pipelineSteps?.some((s) => s.status === "failed"));
            const isStepsExpanded = !!expandedStepsMap[msg.id];
            const activeStep = hasSteps
              ? msg.pipelineSteps!.find((s) => s.status === "running") ||
                msg.pipelineSteps![msg.pipelineSteps!.length - 1]
              : null;
            const exec = msg.executionResult;
            const overallExec = classifyOverallExecution(exec);
            const hasRealExecution = overallExec.tone !== "neutral";
            const execTone = overallExec.tone;

            return (
              <div key={msg.id} className="animate-in fade-in duration-200">
                {msg.sender === "user" ? (
                  /* USER MESSAGE BUBBLE */
                  <div className="flex justify-end">
                    <div
                      style={{
                        backgroundColor: isDark ? "#13151B" : "#EEF2FF",
                      }}
                      className={`max-w-[85%] px-4 py-3.5 rounded-xl border text-xs sm:text-[13px] leading-relaxed ${
                        isDark
                          ? "border-white/[0.08] text-zinc-100"
                          : "border-[#DDE4FF] text-[#27345A]"
                      }`}
                    >
                      <div className={`flex items-center justify-between gap-4 text-[10px] font-mono pb-1.5 mb-1.5 border-b ${
                        isDark ? "text-zinc-500 border-white/[0.06]" : "text-[#4F46E5]/70 border-[#DDE4FF]"
                      }`}>
                        <span className={isDark ? "font-medium text-zinc-300" : "font-semibold text-[#3730A3]"}>You</span>
                        <span suppressHydrationWarning>{msg.timestamp}</span>
                      </div>
                      <p className="whitespace-pre-wrap leading-relaxed">{msg.text}</p>
                    </div>
                  </div>
                ) : (
                  /* ASSISTANT TURN (Flat, balanced column aligned to max-w-3xl — no nested box clutter) */
                  <div className="w-full space-y-2.5">
                    {/* ── EXPANDABLE 1-LINE PIPELINE ACCORDION ── */}
                    {hasSteps && (
                      <div
                        style={{
                          backgroundColor: isDark
                            ? hasFailedStep && !msg.isStreaming
                              ? "rgba(244, 63, 94, 0.06)"
                              : "#111217"
                            : msg.isStreaming
                            ? "#EEF2FF"
                            : hasFailedStep
                            ? "#FEF2F2"
                            : "#ECFDF5",
                        }}
                        className={`border rounded-lg overflow-hidden font-mono text-[11px] ${
                          isDark
                            ? hasFailedStep && !msg.isStreaming
                              ? "border-rose-500/30"
                              : "border-white/[0.08]"
                            : msg.isStreaming
                            ? "border-[#C7D2FE]"
                            : hasFailedStep
                            ? "border-[#FECACA]"
                            : "border-[#D1FAE5]"
                        }`}
                      >
                        <div
                          onClick={() => toggleSteps(msg.id)}
                          className={`px-3.5 py-2 flex items-center justify-between cursor-pointer select-none transition-colors ${
                            isDark
                              ? hasFailedStep && !msg.isStreaming
                                ? "text-rose-300 hover:text-rose-200"
                                : "text-zinc-300 hover:text-white"
                              : msg.isStreaming
                              ? "text-[#3730A3] hover:text-[#1E1B4B]"
                              : hasFailedStep
                              ? "text-[#991B1B] hover:text-[#7F1D1D]"
                              : "text-[#065F46] hover:text-[#064E3B]"
                          }`}
                        >
                          <div className="flex items-center space-x-2 min-w-0">
                            {msg.isStreaming ? (
                              <span className="relative flex h-2.5 w-2.5 shrink-0">
                                <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${isDark ? "bg-sky-400" : "bg-[#4F46E5]"}`} />
                                <span className={`relative inline-flex rounded-full h-2.5 w-2.5 ${isDark ? "bg-sky-400" : "bg-[#4F46E5]"}`} />
                              </span>
                            ) : hasFailedStep ? (
                              <AlertTriangle className={`w-3.5 h-3.5 shrink-0 ${isDark ? "text-rose-400" : "text-[#DC2626]"}`} />
                            ) : (
                              <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${isDark ? "text-emerald-400" : "text-[#059669]"}`} />
                            )}
                            <span className="truncate font-medium">
                              {(() => {
                                const steps = msg.pipelineSteps || [];
                                const doneCount = steps.filter((s) => s.status === "done").length;
                                const totalMs = steps.reduce((acc, s) => acc + (s.durationMs || 0), 0);
                                const totalStr =
                                  totalMs >= 1000
                                    ? `${(totalMs / 1000).toFixed(1)}s`
                                    : totalMs > 0
                                    ? `${Math.round(totalMs)}ms`
                                    : "";
                                if (msg.isStreaming) {
                                  const label = activeStep?.title || activeStep?.message || "Running optimization...";
                                  return `${label} (${Math.min(doneCount + 1, Math.max(steps.length, 1))} of ${Math.max(steps.length, 7)})`;
                                }
                                if (hasFailedStep) {
                                  return "Compilation failed — review details below and retry";
                                }
                                return `Optimization complete · ${steps.length} steps${totalStr ? ` · ${totalStr}` : ""}`;
                              })()}
                            </span>
                          </div>

                          <div className={`flex items-center space-x-1 shrink-0 ml-3 text-[10px] ${
                            isDark ? "text-zinc-500" : msg.isStreaming ? "text-[#4F46E5]" : "text-[#047857]"
                          }`}>
                            <span>{isStepsExpanded ? "Hide steps" : "View steps"}</span>
                            {isStepsExpanded ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                          </div>
                        </div>

                        {/* Expandable Stage Progress Checklist */}
                        {isStepsExpanded && (
                          <div className={`px-3.5 pb-3 pt-2 border-t space-y-1.5 ${
                            isDark ? "border-white/[0.06] bg-black/25" : "border-[#D1FAE5] bg-white"
                          }`}>
                            {msg.pipelineSteps!.map((step) => {
                              const LEGACY_TITLE_MAP: Record<string, string> = {
                                "Understanding Agent": "Problem Parsing",
                                "Understanding agent": "Problem Parsing",
                                "Understanding agent (cached)": "Problem Parsing (cached)",
                                "Constraint Verification Agent": "Feasibility Check",
                                "Solver Strategy Decider": "Solver Selection",
                                "QUBO Hamiltonian Compiler": "QUBO Compilation",
                                "D-Wave Annealing Sampler": "Annealing Solve",
                                "Mathematical Verifier": "Solution Verification",
                                "Business Translation Agent": "Executive Summary",
                                "Business & Telemetry Explanation": "Executive Summary",
                              };
                              const displayTitle = LEGACY_TITLE_MAP[step.title] || step.title;
                              const durLabel =
                                step.status === "done" && typeof step.durationMs === "number"
                                  ? step.durationMs >= 1000
                                    ? `${(step.durationMs / 1000).toFixed(1)}s`
                                    : step.durationMs < 10
                                    ? "<10ms"
                                    : `${Math.round(step.durationMs)}ms`
                                  : step.status;
                              return (
                                <div
                                  key={step.id}
                                  className="flex items-center justify-between py-0.5 text-[10.5px]"
                                >
                                  <div className="flex items-center space-x-2 min-w-0">
                                    {step.status === "done" ? (
                                      <Check className={`w-3 h-3 shrink-0 ${isDark ? "text-emerald-400" : "text-[#059669]"}`} />
                                    ) : step.status === "running" ? (
                                      <Loader2 className={`w-3 h-3 animate-spin shrink-0 ${isDark ? "text-sky-400" : "text-[#4F46E5]"}`} />
                                    ) : (
                                      <span className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-zinc-600 shrink-0" />
                                    )}
                                    <span
                                      className={`truncate ${
                                        step.status === "running"
                                          ? isDark ? "text-zinc-100 font-medium" : "text-[#1E293B] font-medium"
                                          : isDark ? "text-zinc-400" : "text-[#64748B]"
                                      }`}
                                    >
                                      {displayTitle}
                                    </span>
                                  </div>
                                  <span className={`shrink-0 ml-2 tabular-nums ${step.status === "done" && typeof step.durationMs === "number" ? "" : "capitalize"} ${isDark ? "text-zinc-500" : "text-[#64748B]"}`}>
                                    {durLabel}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {/* ── ASSISTANT PROSE (shown for streaming / plain notices; omitted when Compiled Card or Execution Card owns the summary) ── */}
                    {((!hasRealExecution && !msg.compiledSummary) || msg.isStreaming) && msg.text && (
                      <div className={`px-4 py-3 rounded-xl border text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap ${
                        isDark
                          ? "bg-[#111217] border-white/[0.08] text-zinc-300"
                          : "bg-white border-[#E2E8F0] text-[#1E293B] shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                      }`}>
                        {msg.text}
                      </div>
                    )}

                    {/* ── COMPILED INSIGHT CARD (White surface + 3px Quantum Indigo left accent in Light Mode) ── */}
                    {!hasRealExecution && !msg.isStreaming && msg.compiledSummary && (
                      <div
                        style={{
                          backgroundColor: isDark ? "#111217" : "#FFFFFF",
                        }}
                        className={`p-4 rounded-xl border font-mono space-y-3 ${
                          isDark
                            ? "border-white/[0.09]"
                            : "border-[#E2E8F0] border-l-[3px] border-l-[#4F46E5] shadow-[0_1px_3px_rgba(15,23,42,0.05)]"
                        }`}
                      >
                        <div className={`flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b ${
                          isDark ? "border-white/[0.07]" : "border-[#E2E8F0]"
                        }`}>
                          <div className="flex items-center space-x-2">
                            <CheckCircle2 className={`w-4 h-4 shrink-0 ${isDark ? "text-zinc-300" : "text-[#4F46E5]"}`} />
                            <span className={`text-xs font-semibold ${isDark ? "text-zinc-100" : "text-[#1E293B]"}`}>
                              Model compiled — run a solver to evaluate
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                            {msg.compiledSummary.variablesCount > 0 && (
                              <span className={`px-2 py-0.5 rounded border ${
                                isDark
                                  ? "bg-white/[0.04] border-white/[0.08] text-zinc-300"
                                  : "bg-[#F8FAFC] border-[#E2E8F0] text-[#1E293B]"
                              }`}>
                                {msg.compiledSummary.variablesCount} vars
                              </span>
                            )}
                            {msg.compiledSummary.constraintsCount > 0 && (
                              <span className={`px-2 py-0.5 rounded border ${
                                isDark
                                  ? "bg-white/[0.04] border-white/[0.08] text-zinc-300"
                                  : "bg-[#F8FAFC] border-[#E2E8F0] text-[#1E293B]"
                              }`}>
                                {msg.compiledSummary.constraintsCount} constraints
                              </span>
                            )}
                            {typeof msg.compiledSummary.qMatrixSize === "number" && msg.compiledSummary.qMatrixSize > 0 && (
                              <span className={`px-2 py-0.5 rounded border ${
                                isDark
                                  ? "bg-white/[0.04] border-white/[0.08] text-zinc-400"
                                  : "bg-[#ECFEFF] border-[#A5F3FC] text-[#0E7490]"
                              }`}>
                                Q {msg.compiledSummary.qMatrixSize}×{msg.compiledSummary.qMatrixSize}
                              </span>
                            )}
                          </div>
                        </div>

                        <p className={`text-xs font-sans leading-relaxed ${isDark ? "text-zinc-400" : "text-[#64748B]"}`}>
                          Mathematical model, Q-matrix, and solver scripts are ready. Click{" "}
                          <span className={`font-mono text-[11px] font-medium ${isDark ? "text-zinc-200" : "text-[#1E293B]"}`}>Execute</span>{" "}
                          below to evaluate feasibility and optimality, or inspect the formulation in Workbench.
                        </p>
                      </div>
                    )}

                    {/* ── NATURAL-LANGUAGE MODEL AUDIT CARD (post-compile, pre-execute on latest assistant turn) ── */}
                    {isLatestAssistant &&
                      !hasRealExecution &&
                      !msg.isStreaming &&
                      msg.compiledSummary &&
                      modelAudit &&
                      modelAudit.lines.length > 0 &&
                      onConfirmAudit && (
                        <ModelAuditCard
                          isDark={isDark}
                          promptText={modelAudit.promptText}
                          lines={modelAudit.lines}
                          flags={modelAudit.flags}
                          fidelity={modelAudit.fidelity}
                          confirmedAt={modelAudit.confirmedAt}
                          isBusy={isExecuting || isStreaming}
                          onConfirm={onConfirmAudit}
                          onRequestCorrection={onAuditCorrection}
                        />
                      )}

                    {/* ── EXECUTIVE SOLUTION CARD (3-Color Option A: Green=Optimal, Amber=Feasible w/ gap or Non-Optimal, Red=Error/Failed) ── */}
                    {hasRealExecution && msg.executionResult && (() => {
                      const cmp = msg.executionResult.solver_comparison;
                      const activeVars = Array.isArray(msg.executionResult.selected_variables)
                        ? msg.executionResult.selected_variables
                        : [];
                      const isDecisionsExpanded = !!expandedDecisionsMap[msg.id];
                      const penaltyVal =
                        typeof cmp?.quantum?.penalty_lambda === "number" && Number.isFinite(cmp.quantum.penalty_lambda)
                          ? cmp.quantum.penalty_lambda
                          : typeof msg.compiledSummary?.penaltyLambda === "number" && Number.isFinite(msg.compiledSummary.penaltyLambda)
                          ? msg.compiledSummary.penaltyLambda
                          : null;
                      const headerTitle = cmp?.verdict_badge || overallExec.label;

                      return (
                        <div
                          style={{
                            backgroundColor: isDark
                              ? execTone === "optimal"
                                ? "rgba(16, 185, 129, 0.045)"
                                : execTone === "error"
                                ? "rgba(244, 63, 94, 0.05)"
                                : "rgba(245, 158, 11, 0.045)"
                              : execTone === "optimal"
                              ? "#F0FDF4"
                              : execTone === "error"
                              ? "#FFF1F2"
                              : "#FFFBEB",
                          }}
                          className={`p-4 rounded-xl border font-mono space-y-3 ${
                            execTone === "optimal"
                              ? isDark
                                ? "border-emerald-500/25 border-l-[3px] border-l-emerald-400"
                                : "border-emerald-200 border-l-[3px] border-l-emerald-500"
                              : execTone === "error"
                              ? isDark
                                ? "border-rose-500/25 border-l-[3px] border-l-rose-400"
                                : "border-rose-200 border-l-[3px] border-l-rose-500"
                              : isDark
                              ? "border-amber-500/25 border-l-[3px] border-l-amber-400"
                              : "border-amber-200 border-l-[3px] border-l-amber-500"
                          }`}
                        >
                          {/* Card Header: Unified Verdict + Compact Metadata Pills */}
                          <div className={`flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b ${
                            isDark ? "border-white/[0.07]" : "border-slate-200/80"
                          }`}>
                            <div className="flex items-center space-x-2 min-w-0">
                              {execTone === "optimal" ? (
                                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                              ) : execTone === "error" ? (
                                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                              ) : (
                                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                              )}
                              <span className={`text-xs font-semibold truncate ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                                {headerTitle}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] shrink-0">
                              {!cmp && (
                                <span className={`px-2 py-0.5 rounded border ${
                                  isDark
                                    ? "bg-white/[0.04] border-white/[0.08] text-zinc-300"
                                    : "bg-white border-slate-200 text-slate-700"
                                }`}>
                                  Obj:{" "}
                                  <span className={`font-semibold ${isDark ? "text-zinc-100" : "text-slate-950"}`}>
                                    {typeof msg.executionResult.energy === "number" && Number.isFinite(msg.executionResult.energy)
                                      ? msg.executionResult.energy.toFixed(4)
                                      : "—"}
                                  </span>
                                </span>
                              )}
                              {penaltyVal !== null && (
                                <span className={`px-2 py-0.5 rounded border tabular-nums ${
                                  isDark
                                    ? "bg-white/[0.04] border-white/[0.08] text-zinc-300"
                                    : "bg-white border-slate-200 text-slate-700"
                                }`}>
                                  λ = {penaltyVal}
                                </span>
                              )}
                              {typeof msg.executionResult.num_reads === "number" && (
                                <span className={`px-2 py-0.5 rounded border tabular-nums ${
                                  isDark
                                    ? "bg-white/[0.04] border-white/[0.08] text-zinc-400"
                                    : "bg-white border-slate-200 text-slate-600"
                                }`}>
                                  {msg.executionResult.num_reads.toLocaleString()} reads
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Parallel Quantum vs. Classical (Google OR-Tools) Benchmark Cards */}
                          {cmp && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
                              <div className={`px-3 py-2.5 rounded-lg border space-y-1 ${
                                isDark ? "bg-black/25 border-white/[0.07]" : "bg-white border-slate-200"
                              }`}>
                                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                                  <span className={isDark ? "text-zinc-400" : "text-slate-500"}>
                                    D-Wave Simulated Annealing
                                  </span>
                                  <span className={`tabular-nums shrink-0 ${isDark ? "text-zinc-500" : "text-slate-400"}`}>
                                    {formatSolveTime(cmp.quantum.solve_time_ms)}
                                  </span>
                                </div>
                                <div className="flex items-baseline justify-between gap-2">
                                  <span className={`text-xs font-semibold tabular-nums ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                                    Obj {cmp.quantum.objective_value ?? "—"}
                                  </span>
                                  <span className={`text-[10.5px] tabular-nums ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
                                    {cmp.quantum.constraints_satisfied}/{cmp.quantum.constraints_total} constraints
                                  </span>
                                </div>
                              </div>

                              <div className={`px-3 py-2.5 rounded-lg border space-y-1 ${
                                isDark ? "bg-black/25 border-white/[0.07]" : "bg-white border-slate-200"
                              }`}>
                                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                                  <span className={isDark ? "text-zinc-400" : "text-slate-500"}>
                                    Google OR-Tools CP-SAT
                                  </span>
                                  <span className={`tabular-nums shrink-0 ${isDark ? "text-zinc-500" : "text-slate-400"}`}>
                                    {formatSolveTime(cmp.classical.solve_time_ms)}
                                  </span>
                                </div>
                                <div className="flex items-baseline justify-between gap-2">
                                  <span className={`text-xs font-semibold tabular-nums ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                                    Obj {cmp.classical.objective_value ?? "—"}
                                  </span>
                                  <span className={`text-[10.5px] tabular-nums ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
                                    {cmp.classical.constraints_satisfied}/{cmp.classical.constraints_total} constraints
                                  </span>
                                </div>
                              </div>
                            </div>
                          )}

                          {/* Footer Row: Collapsible Active Decisions + Open Visual Plan shortcut */}
                          <div className={`pt-2.5 border-t space-y-2 ${
                            isDark ? "border-white/[0.07]" : "border-slate-200/80"
                          }`}>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                              {activeVars.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedDecisionsMap((prev) => ({
                                      ...prev,
                                      [msg.id]: !prev[msg.id],
                                    }))
                                  }
                                  className={`inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                                    isDark
                                      ? "text-zinc-400 hover:text-zinc-200"
                                      : "text-slate-600 hover:text-slate-900"
                                  }`}
                                >
                                  <span>Active decisions ({activeVars.length})</span>
                                  {isDecisionsExpanded ? (
                                    <ChevronUp className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              ) : (
                                <span className={`text-[11px] italic ${isDark ? "text-zinc-500" : "text-slate-400"}`}>
                                  None active (Ground state 0)
                                </span>
                              )}

                              <div className="flex items-center gap-3">
                                {isLatestAssistant && modelAudit && (
                                  <span
                                    className={`inline-flex items-center gap-1 text-[10.5px] ${
                                      modelAudit.confirmedAt
                                        ? isDark
                                          ? "text-emerald-400/90"
                                          : "text-emerald-700"
                                        : isDark
                                        ? "text-zinc-500"
                                        : "text-slate-400"
                                    }`}
                                  >
                                    {modelAudit.confirmedAt ? (
                                      <>
                                        <CheckCircle2 className="w-3 h-3" />
                                        <span>Model reviewed</span>
                                      </>
                                    ) : (
                                      <span>Model not reviewed</span>
                                    )}
                                  </span>
                                )}

                                {onOpenVisualPlan && (
                                  <button
                                    type="button"
                                    onClick={onOpenVisualPlan}
                                    className={`inline-flex items-center gap-1 font-medium transition-colors cursor-pointer ${
                                      isDark
                                        ? "text-emerald-400 hover:text-emerald-300"
                                        : "text-emerald-700 hover:text-emerald-900"
                                    }`}
                                  >
                                    <span>Open Visual Plan</span>
                                    <ArrowRight className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </div>

                            {isDecisionsExpanded && activeVars.length > 0 && (
                              <div className="flex flex-wrap gap-1.5 pt-0.5">
                                {activeVars.map((v, i) => (
                                  <span
                                    key={i}
                                    className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-medium border ${
                                      isDark
                                        ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/20"
                                        : "bg-emerald-50 text-emerald-800 border-emerald-200"
                                    }`}
                                  >
                                    {v} = {msg.executionResult?.solution?.[v] ?? 1}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {/* ── CONTEXTUAL INLINE ACTION ROW (Latest assistant card only) ── */}
                    {/* Pre-compile: [Compile] only (nothing to inspect in Workbench yet) */}
                    {/* Post-compile: [Compile] + [Execute Parallel | ▾ (D-Wave / OR-Tools / Parallel)] + [Inspect in workbench →] */}
                    {isLatestAssistant && !msg.isStreaming && (() => {
                      const isPostCompile = Boolean(msg.compiledSummary || hasRealExecution);
                      if (!isPostCompile) {
                        if (!onCompile || !canCompile) return null;
                        return (
                          <div className="flex items-center justify-end gap-2 pt-0.5">
                            <button
                              type="button"
                              disabled={isExecuting}
                              onClick={onCompile}
                              className={`flex items-center space-x-1.5 px-3.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold border transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] ${
                                isDark
                                  ? "bg-zinc-200 hover:bg-white border-zinc-200 text-zinc-950"
                                  : "bg-[#0F172A] hover:bg-[#1E293B] border-[#0F172A] text-white shadow-[0_1px_2px_rgba(15,23,42,0.12)]"
                              }`}
                            >
                              <span>Compile</span>
                            </button>
                          </div>
                        );
                      }

                      const isMenuOpen = openExecMenuMsgId === msg.id;
                      return (
                        <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                          {onCompile && canCompile && (
                            <button
                              type="button"
                              disabled={isExecuting}
                              onClick={onCompile}
                              className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-[11px] font-mono font-medium border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                isDark
                                  ? "bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.10] text-zinc-200 hover:text-white"
                                  : "bg-white hover:bg-[#F1F5F9] border-[#CBD5E1] text-[#334155] hover:text-[#0F172A]"
                              }`}
                            >
                              <span>Compile</span>
                            </button>
                          )}

                          {onRunParallel && canRunParallel && (
                            <div
                              className="relative inline-flex"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div
                                className={`inline-flex items-stretch rounded-lg overflow-hidden border transition-all ${
                                  isDark
                                    ? "bg-zinc-200 border-zinc-200 text-zinc-950"
                                    : "bg-[#0F172A] border-[#0F172A] text-white shadow-[0_1px_2px_rgba(15,23,42,0.12)]"
                                }`}
                              >
                                <button
                                  type="button"
                                  disabled={isExecuting}
                                  onClick={() => {
                                    setOpenExecMenuMsgId(null);
                                    onRunParallel();
                                  }}
                                  className={`px-3 py-1.5 text-[11px] font-mono font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                    isDark ? "hover:bg-white" : "hover:bg-[#1E293B]"
                                  }`}
                                >
                                  Execute Parallel
                                </button>
                                <button
                                  type="button"
                                  disabled={isExecuting}
                                  onClick={() =>
                                    setOpenExecMenuMsgId((prev) => (prev === msg.id ? null : msg.id))
                                  }
                                  aria-label="Choose solver execution mode"
                                  className={`px-1.5 py-1.5 border-l transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                    isDark
                                      ? "border-zinc-950/15 hover:bg-white"
                                      : "border-white/15 hover:bg-[#1E293B]"
                                  }`}
                                >
                                  <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isMenuOpen ? "rotate-180" : ""}`} />
                                </button>
                              </div>

                              {isMenuOpen && (
                                <div
                                  className={`absolute right-0 bottom-full mb-1.5 w-56 rounded-xl border p-1 z-40 font-mono text-[11px] animate-in fade-in slide-in-from-bottom-1 duration-150 ${
                                    isDark
                                      ? "bg-[#191A23] border-white/[0.12] text-zinc-100 shadow-[0_14px_36px_-8px_rgba(0,0,0,0.8)]"
                                      : "bg-white border-[#CBD5E1] text-[#1E293B] shadow-[0_12px_30px_-6px_rgba(15,23,42,0.16)]"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    disabled={isExecuting}
                                    onClick={() => {
                                      setOpenExecMenuMsgId(null);
                                      onRunParallel();
                                    }}
                                    className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors cursor-pointer flex flex-col ${
                                      isDark
                                        ? "hover:bg-white/[0.07] text-zinc-100"
                                        : "hover:bg-[#EEF2FF] text-[#1E293B]"
                                    }`}
                                  >
                                    <span className="font-semibold">Execute Parallel</span>
                                    <span className={`text-[10px] ${isDark ? "text-zinc-400" : "text-[#64748B]"}`}>
                                      D-Wave QUBO + Google OR-Tools
                                    </span>
                                  </button>

                                  {onRunDwave && (
                                    <button
                                      type="button"
                                      disabled={isExecuting || !canRunDwave}
                                      onClick={() => {
                                        setOpenExecMenuMsgId(null);
                                        onRunDwave();
                                      }}
                                      className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex flex-col ${
                                        isDark
                                          ? "hover:bg-white/[0.07] text-zinc-200"
                                          : "hover:bg-[#F5F3FF] text-[#1E293B]"
                                      }`}
                                    >
                                      <span className="inline-flex items-center gap-1.5 font-medium">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[#7C3AED]" />
                                        <span>Run D-Wave QUBO</span>
                                      </span>
                                      <span className={`text-[10px] ${isDark ? "text-zinc-400" : "text-[#64748B]"}`}>
                                        Simulated Annealing (solution.py)
                                      </span>
                                    </button>
                                  )}

                                  {onRunOrtools && (
                                    <button
                                      type="button"
                                      disabled={isExecuting || !canRunOrtools}
                                      onClick={() => {
                                        setOpenExecMenuMsgId(null);
                                        onRunOrtools();
                                      }}
                                      className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex flex-col ${
                                        isDark
                                          ? "hover:bg-white/[0.07] text-zinc-200"
                                          : "hover:bg-[#ECFEFF] text-[#1E293B]"
                                      }`}
                                    >
                                      <span className="inline-flex items-center gap-1.5 font-medium">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[#0891B2]" />
                                        <span>Run Google OR-Tools</span>
                                      </span>
                                      <span className={`text-[10px] ${isDark ? "text-zinc-400" : "text-[#64748B]"}`}>
                                        Exact CP-SAT (ortools_baseline.py)
                                      </span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )}

                          {onFocusWorkbench && (
                            <button
                              type="button"
                              onClick={onFocusWorkbench}
                              className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-[11px] font-mono font-medium border transition-colors cursor-pointer ${
                                isDark
                                  ? "bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.10] text-zinc-200 hover:text-white"
                                  : "bg-white hover:bg-[#EEF2FF] border-[#CBD5E1] hover:border-[#C7D2FE] text-[#334155] hover:text-[#3730A3]"
                              }`}
                            >
                              <span>Inspect in workbench</span>
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            );
          })}
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* ── COMPOSER (Centered on exact same max-w-3xl column as messages) ── */}
      <div
        style={{
          backgroundColor: isDark ? "#0E0F13" : "#FFFFFF",
        }}
        className={`px-4 sm:px-8 py-3.5 border-t shrink-0 ${
          isDark
            ? "border-white/[0.08]"
            : "border-slate-200"
        }`}
      >
        <div className="max-w-3xl mx-auto w-full">
          <form
            onSubmit={handleSubmit}
            style={{
              backgroundColor: isDark ? "#090A0D" : "#FFFFFF",
            }}
            className={`rounded-xl border px-3.5 py-2.5 relative transition-colors ${
              isDark
                ? "border-white/[0.09] focus-within:border-white/[0.18]"
                : "border-slate-200 focus-within:border-slate-400"
            }`}
          >
            <textarea
              ref={textareaRef}
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Describe your business problem, constraints, or penalty requests..."
              disabled={isStreaming}
              className={`w-full text-xs sm:text-[13px] bg-transparent outline-none focus:outline-none focus:ring-0 resize-none placeholder:text-zinc-500 leading-relaxed font-sans ${
                isDark ? "text-zinc-100" : "text-slate-900"
              }`}
            />

            <div className={`flex items-center justify-end pt-2 border-t mt-1 ${
              isDark ? "border-white/[0.05]" : "border-slate-100"
            }`}>
              {isStreaming && onStopStreaming ? (
                <button
                  type="button"
                  onClick={onStopStreaming}
                  className="px-3 py-1 rounded-md text-[11px] font-mono font-medium transition-colors cursor-pointer flex items-center space-x-1.5 bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/35 active:scale-95"
                  title="Terminate running execution"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={isStreaming || !inputText.trim()}
                  className={`px-3 py-1 rounded-md text-[11px] font-mono font-medium transition-colors cursor-pointer flex items-center space-x-1.5 ${
                    isStreaming || !inputText.trim()
                      ? isDark
                        ? "bg-white/[0.04] text-zinc-600 border border-white/[0.06] cursor-not-allowed"
                        : "bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed"
                      : isDark
                      ? "bg-zinc-100 hover:bg-white text-zinc-950 active:scale-95"
                      : "bg-slate-900 hover:bg-slate-800 text-white active:scale-95"
                  }`}
                  title="Submit problem to pipeline"
                >
                  <span>Send</span>
                  <Send className="w-3 h-3" />
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
