"use client";

import React, { useMemo, useState } from "react";
import {
  Clock,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  GitCompare,
  Sparkles,
  Wrench,
  Play,
  ArrowRight,
  PlusCircle,
  MinusCircle,
  Trophy,
} from "lucide-react";
import { ExecutionRun } from "./types";

export interface HistoryViewProps {
  isDark: boolean;
  executionHistory: ExecutionRun[];
  onRestoreRun: (run: ExecutionRun) => void;
  currentPenaltyLambda?: number;
}

type HistoryFilter = "all" | "executions" | "compilations";

function isCompilationOnlyRun(run: ExecutionRun): boolean {
  const summary = (run.changesSummary || "").toLowerCase();
  if (summary.includes("compil")) return true;
  if (run.energy === null && run.runtimeMs === null && run.activeSelections.length === 0) {
    return true;
  }
  return false;
}

function getRunObjective(run: ExecutionRun): number | null {
  const comp = run.snapshot?.execution?.solverComparison;
  const val =
    comp?.quantum?.objective_value ??
    run.snapshot?.execution?.objectiveValue ??
    run.energy;
  if (val === null || val === undefined) return null;
  if (run.objectiveSense === "Maximize" && val < 0) return Math.abs(val);
  return val;
}

function getClassicalObjective(run: ExecutionRun): number | null {
  const val = run.snapshot?.execution?.solverComparison?.classical?.objective_value ?? null;
  if (val === null || val === undefined) return null;
  if (run.objectiveSense === "Maximize" && val < 0) return Math.abs(val);
  return val;
}

function isConvergedWithClassical(run: ExecutionRun): boolean {
  const comp = run.snapshot?.execution?.solverComparison;
  if (!comp) return false;
  if (comp.quantum.feasible !== true || comp.classical.feasible !== true) return false;
  if (comp.optimality_gap_pct !== null && comp.optimality_gap_pct !== undefined) {
    return Math.abs(comp.optimality_gap_pct) < 0.01;
  }
  const qObj = getRunObjective(run);
  const cObj = getClassicalObjective(run);
  return qObj !== null && cObj !== null && Math.abs(qObj - cObj) < 1e-4;
}

export function HistoryView({
  isDark,
  executionHistory,
  onRestoreRun,
}: HistoryViewProps) {
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [compareIds, setCompareIds] = useState<string[]>([]);

  const filteredRuns = useMemo(() => {
    if (filter === "all") return executionHistory;
    if (filter === "compilations") return executionHistory.filter(isCompilationOnlyRun);
    return executionHistory.filter((r) => !isCompilationOnlyRun(r));
  }, [executionHistory, filter]);

  const toggleCompare = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1], id];
      return [...prev, id];
    });
  };

  const comparedRuns = useMemo(() => {
    if (compareIds.length !== 2) return null;
    const a = executionHistory.find((r) => r.id === compareIds[0]);
    const b = executionHistory.find((r) => r.id === compareIds[1]);
    if (!a || !b) return null;
    // Order chronologically: older = A, newer = B
    return a.runNumber <= b.runNumber ? [a, b] : [b, a];
  }, [compareIds, executionHistory]);

  // Best converged run (lowest lambda where Quantum matched Classical optimum)
  const bestConvergedRun = useMemo(() => {
    const converged = executionHistory.filter(isConvergedWithClassical);
    if (converged.length === 0) return null;
    return converged.sort((a, b) => a.penaltyLambda - b.penaltyLambda)[0];
  }, [executionHistory]);

  if (executionHistory.length === 0) {
    return (
      <div
        className={`rounded-xl border p-8 flex flex-col items-center justify-center text-center font-mono text-xs space-y-2.5 ${
          isDark
            ? "bg-[#0C0D11] border-white/[0.1] text-zinc-400"
            : "bg-white border-slate-200 text-slate-600 shadow-xs"
        }`}
      >
        <Clock className="w-6 h-6 opacity-50" />
        <div className={`font-semibold ${isDark ? "text-zinc-200" : "text-slate-800"}`}>
          No compilations or solver runs recorded yet
        </div>
        <p className="text-[11px] max-w-sm leading-relaxed">
          Every compilation, penalty λ adjustment, and solver execution is automatically snapshotted here so you can compare runs or restore any prior state in one click.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4 font-mono text-xs">
      {/* ── TOP FILTER BAR ── */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className={`inline-flex p-0.5 rounded-lg border ${
            isDark ? "bg-black/40 border-white/[0.1]" : "bg-slate-100 border-slate-200"
          }`}
        >
          {(
            [
              { id: "all", label: `All (${executionHistory.length})` },
              {
                id: "executions",
                label: `Executions (${executionHistory.filter((r) => !isCompilationOnlyRun(r)).length})`,
              },
              {
                id: "compilations",
                label: `Compilations (${executionHistory.filter(isCompilationOnlyRun).length})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                filter === tab.id
                  ? isDark
                    ? "bg-white/[0.12] text-white"
                    : "bg-white text-slate-900 shadow-xs"
                  : isDark
                  ? "text-zinc-400 hover:text-zinc-200"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center space-x-2 text-[10.5px]">
          {compareIds.length > 0 && (
            <button
              type="button"
              onClick={() => setCompareIds([])}
              className={`px-2 py-1 rounded border cursor-pointer ${
                isDark
                  ? "border-white/[0.12] text-zinc-400 hover:text-zinc-200"
                  : "border-slate-300 text-slate-600 hover:text-slate-900"
              }`}
            >
              Clear compare ({compareIds.length}/2)
            </button>
          )}
          <span className={isDark ? "text-zinc-500" : "text-slate-500"}>
            Select any 2 runs to diff
          </span>
        </div>
      </div>

      {/* ── CONVERGED SWEET-SPOT BANNER (When Quantum matched Classical) ── */}
      {bestConvergedRun && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
            isDark
              ? "bg-emerald-500/[0.07] border-emerald-500/30 text-emerald-200"
              : "bg-emerald-50 border-emerald-200 text-emerald-900"
          }`}
        >
          <div className="flex items-center space-x-2 text-[11px]">
            <Trophy className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>
              <strong>Quantum–Classical Convergence Achieved</strong> at{" "}
              <strong>Run #{bestConvergedRun.runNumber}</strong> (λ = {bestConvergedRun.penaltyLambda} · Obj ={" "}
              {getRunObjective(bestConvergedRun) ?? "—"} · 0.00% gap)
            </span>
          </div>
          <button
            type="button"
            onClick={() => onRestoreRun(bestConvergedRun)}
            className={`px-2.5 py-1 rounded-md text-[10.5px] font-semibold border cursor-pointer ${
              isDark
                ? "bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/40 text-emerald-300"
                : "bg-emerald-600 hover:bg-emerald-700 border-emerald-600 text-white"
            }`}
          >
            Restore Optimal Run
          </button>
        </div>
      )}

      {/* ── SIDE-BY-SIDE 2-RUN COMPARISON CARD ── */}
      {comparedRuns && (() => {
        const [older, newer] = comparedRuns;
        const objA = getRunObjective(older);
        const objB = getRunObjective(newer);
        const setA = new Set(older.activeSelections || []);
        const setB = new Set(newer.activeSelections || []);
        const added = Array.from(setB).filter((x) => !setA.has(x));
        const removed = Array.from(setA).filter((x) => !setB.has(x));
        const objDelta = objA !== null && objB !== null ? Math.round((objB - objA) * 100) / 100 : null;

        return (
          <div
            className={`rounded-xl border p-3.5 space-y-2.5 ${
              isDark
                ? "bg-[#0C0D11] border-sky-400/35"
                : "bg-indigo-50/40 border-indigo-200"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center space-x-1.5 font-semibold text-xs text-sky-400">
                <GitCompare className="w-3.5 h-3.5" />
                <span>
                  Comparing Run #{older.runNumber} → Run #{newer.runNumber}
                </span>
              </span>
              {objDelta !== null && (
                <span className={`text-[11px] font-bold ${objDelta === 0 ? "text-zinc-400" : "text-sky-300"}`}>
                  Δ Objective: {objDelta > 0 ? `+${objDelta}` : objDelta}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
              <div className={`rounded-lg border p-2 ${isDark ? "bg-white/[0.02] border-white/[0.08]" : "bg-white border-slate-200"}`}>
                <div className={`text-[10px] ${isDark ? "text-zinc-500" : "text-slate-500"}`}>Penalty λ</div>
                <div className="mt-0.5 flex items-center space-x-1.5 font-semibold">
                  <span>{older.penaltyLambda}</span>
                  <ArrowRight className="w-3 h-3 opacity-50" />
                  <span className="text-sky-400">{newer.penaltyLambda}</span>
                </div>
              </div>
              <div className={`rounded-lg border p-2 ${isDark ? "bg-white/[0.02] border-white/[0.08]" : "bg-white border-slate-200"}`}>
                <div className={`text-[10px] ${isDark ? "text-zinc-500" : "text-slate-500"}`}>Objective</div>
                <div className="mt-0.5 flex items-center space-x-1.5 font-semibold">
                  <span>{objA ?? "—"}</span>
                  <ArrowRight className="w-3 h-3 opacity-50" />
                  <span className="text-sky-400">{objB ?? "—"}</span>
                </div>
              </div>
              <div className={`rounded-lg border p-2 ${isDark ? "bg-white/[0.02] border-white/[0.08]" : "bg-white border-slate-200"}`}>
                <div className={`text-[10px] ${isDark ? "text-zinc-500" : "text-slate-500"}`}>Feasibility</div>
                <div className="mt-0.5 flex items-center space-x-1.5 font-semibold">
                  <span
                    className={
                      older.feasible === true
                        ? "text-emerald-400"
                        : older.feasible === false
                        ? "text-amber-400"
                        : isDark
                        ? "text-zinc-500"
                        : "text-slate-400"
                    }
                  >
                    {older.feasible === true ? "Feasible" : older.feasible === false ? "Violated" : "Unsolved"}
                  </span>
                  <ArrowRight className="w-3 h-3 opacity-50" />
                  <span
                    className={
                      newer.feasible === true
                        ? "text-emerald-400"
                        : newer.feasible === false
                        ? "text-amber-400"
                        : isDark
                        ? "text-zinc-500"
                        : "text-slate-400"
                    }
                  >
                    {newer.feasible === true ? "Feasible" : newer.feasible === false ? "Violated" : "Unsolved"}
                  </span>
                </div>
              </div>
            </div>

            {(added.length > 0 || removed.length > 0) && (
              <div className="flex flex-wrap gap-1.5 pt-1 border-t border-white/[0.06]">
                {added.slice(0, 10).map((v) => (
                  <span
                    key={`a-${v}`}
                    className="inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                  >
                    <PlusCircle className="w-3 h-3" />
                    <span>{v}</span>
                  </span>
                ))}
                {removed.slice(0, 10).map((v) => (
                  <span
                    key={`r-${v}`}
                    className="inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] bg-rose-500/15 text-rose-300 border border-rose-500/30"
                  >
                    <MinusCircle className="w-3 h-3" />
                    <span>{v}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* ── CHRONOLOGICAL TIMELINE ── */}
      <div className="space-y-2">
        {filteredRuns.map((run, idx) => {
          const isComp = isCompilationOnlyRun(run);
          const obj = getRunObjective(run);
          const converged = isConvergedWithClassical(run);
          const prevRun = filteredRuns[idx + 1]; // history is newest-first
          const prevObj = prevRun ? getRunObjective(prevRun) : null;
          const lambdaChanged = prevRun && prevRun.penaltyLambda !== run.penaltyLambda;
          const objDelta =
            obj !== null && prevObj !== null && Math.abs(obj - prevObj) > 1e-4
              ? Math.round((obj - prevObj) * 100) / 100
              : null;
          const isSelectedForCompare = compareIds.includes(run.id);

          return (
            <div
              key={run.id}
              className={`rounded-xl border p-3 transition-colors ${
                isSelectedForCompare
                  ? isDark
                    ? "bg-sky-500/10 border-sky-400/50"
                    : "bg-indigo-50/70 border-indigo-300"
                  : isDark
                  ? "bg-[#0C0D11] border-white/[0.08] hover:border-white/[0.16]"
                  : "bg-white border-slate-200 hover:border-slate-300"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center space-x-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={isSelectedForCompare}
                    onChange={() => toggleCompare(run.id)}
                    title="Select to compare with another run"
                    className="rounded accent-sky-400 cursor-pointer"
                  />
                  <span className={`font-bold text-xs ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                    Run #{run.runNumber}
                  </span>
                  <span
                    className={`inline-flex items-center space-x-1 text-[10px] px-1.5 py-0.5 rounded border ${
                      isComp
                        ? isDark
                          ? "bg-white/[0.05] border-white/[0.12] text-zinc-300"
                          : "bg-slate-100 border-slate-200 text-slate-700"
                        : isDark
                        ? "bg-sky-500/10 border-sky-400/30 text-sky-300"
                        : "bg-sky-50 border-sky-200 text-sky-700"
                    }`}
                  >
                    {isComp ? <Wrench className="w-2.5 h-2.5" /> : <Play className="w-2.5 h-2.5" />}
                    <span>{isComp ? "Compilation" : "Execution"}</span>
                  </span>
                  {converged && (
                    <span className="inline-flex items-center space-x-1 text-[10px] px-1.5 py-0.5 rounded border bg-emerald-500/15 border-emerald-500/35 text-emerald-300 font-semibold">
                      <Sparkles className="w-2.5 h-2.5" />
                      <span>Converged</span>
                    </span>
                  )}
                  {run.auditConfirmedAt && (
                    <span
                      className={`inline-flex items-center space-x-1 text-[10px] px-1.5 py-0.5 rounded border ${
                        isDark
                          ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-300"
                          : "bg-emerald-50 border-emerald-200 text-emerald-700"
                      }`}
                      title={`Model audit confirmed at ${new Date(run.auditConfirmedAt).toLocaleString()}`}
                    >
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      <span>Model reviewed</span>
                    </span>
                  )}
                  <span className={`text-[10.5px] ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                    {run.timestamp}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => onRestoreRun(run)}
                  className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-md text-[10.5px] font-medium border transition-colors cursor-pointer ${
                    isDark
                      ? "bg-white/[0.04] hover:bg-white/[0.1] border-white/[0.12] text-zinc-200"
                      : "bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700"
                  }`}
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Restore</span>
                </button>
              </div>

              {/* Metrics + Run-to-Run Delta Row */}
              <div className="mt-2 pt-2 border-t border-white/[0.05] flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
                <span className={isDark ? "text-zinc-400" : "text-slate-600"}>
                  λ: <strong className={isDark ? "text-zinc-100" : "text-slate-900"}>{run.penaltyLambda}</strong>
                  {lambdaChanged && (
                    <span className="ml-1 text-[10px] text-sky-400">
                      (was {prevRun.penaltyLambda})
                    </span>
                  )}
                </span>

                <span className={isDark ? "text-zinc-400" : "text-slate-600"}>
                  Obj: <strong className={isDark ? "text-zinc-100" : "text-slate-900"}>{obj ?? "—"}</strong>
                  {objDelta !== null && (
                    <span className={`ml-1 text-[10px] font-semibold ${isDark ? "text-sky-300" : "text-indigo-600"}`}>
                      ({objDelta > 0 ? `+${objDelta}` : objDelta})
                    </span>
                  )}
                </span>

                <span className="inline-flex items-center space-x-1">
                  {run.feasible === true ? (
                    <>
                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                      <span className="text-emerald-400 font-medium">Feasible</span>
                    </>
                  ) : run.feasible === false ? (
                    <>
                      <AlertTriangle className="w-3 h-3 text-amber-400" />
                      <span className="text-amber-400 font-medium">Violated</span>
                    </>
                  ) : (
                    <span className={isDark ? "text-zinc-500" : "text-slate-400"}>Unsolved</span>
                  )}
                </span>

                {run.runtimeMs !== null && (
                  <span className={isDark ? "text-zinc-500" : "text-slate-500"}>
                    {run.runtimeMs.toFixed(0)}ms
                  </span>
                )}

                {run.changesSummary && (
                  <span className={`truncate max-w-xs ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                    · {run.changesSummary}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
