"use client";

import React, { useState } from "react";
import {
  Check,
  AlertTriangle,
  Info,
  ChevronDown,
  ChevronUp,
  RotateCw,
} from "lucide-react";
import type { ModelAuditFlag } from "./types";
import type { AuditLine, DataFidelityReport } from "./modelAudit";

export interface ModelAuditCardProps {
  isDark: boolean;
  promptText: string;
  lines: AuditLine[];
  flags: ModelAuditFlag[];
  fidelity?: DataFidelityReport | null;
  confirmedAt: number | null;
  isBusy?: boolean;
  onConfirm: () => void;
  onRequestCorrection?: (note: string) => void;
  compact?: boolean;
}

export function ModelAuditCard({
  isDark,
  promptText,
  lines,
  flags,
  fidelity = null,
  confirmedAt,
  isBusy = false,
  onConfirm,
  onRequestCorrection,
  compact = false,
}: ModelAuditCardProps) {
  const [isPromptExpanded, setIsPromptExpanded] = useState(false);
  const [isCorrectionOpen, setIsCorrectionOpen] = useState(false);
  const [correctionNote, setCorrectionNote] = useState("");
  const [isCollapsed, setIsCollapsed] = useState(compact);
  const [showMathView, setShowMathView] = useState(false);

  const isConfirmed = typeof confirmedAt === "number" && confirmedAt > 0;
  const warnCount = flags.filter((f) => f.severity === "warn").length;
  const trimmedPrompt = (promptText || "").trim();
  const isLongPrompt = trimmedPrompt.length > 160 || trimmedPrompt.split("\n").length > 2;
  const hasMathToggle = lines.some((l) => l.structuralText && l.structuralText !== l.text);

  const handleSubmitCorrection = (e: React.FormEvent) => {
    e.preventDefault();
    const note = correctionNote.trim();
    if (!note || !onRequestCorrection || isBusy) return;
    onRequestCorrection(note);
    setCorrectionNote("");
    setIsCorrectionOpen(false);
  };

  const confirmedTimeLabel = isConfirmed
    ? new Date(confirmedAt!).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : null;

  const dotClass = isConfirmed
    ? "bg-emerald-400"
    : warnCount > 0
    ? "bg-amber-400"
    : isDark
    ? "bg-zinc-500"
    : "bg-slate-400";

  const statusText = isConfirmed
    ? `Model reviewed${confirmedTimeLabel ? ` · ${confirmedTimeLabel}` : ""}`
    : warnCount > 0
    ? `Model audit · ${warnCount} possible ${warnCount === 1 ? "gap" : "gaps"}`
    : "Model audit · Not reviewed";

  const fidelitySummary =
    fidelity && fidelity.checks.length > 0
      ? fidelity.checks.map((c) => `${c.matched}/${c.total} ${c.label}`).join(" · ")
      : null;

  // Compact mode (Model tab): frameless hairline row — no box, no tinted fill
  // Full mode (Copilot): single quiet monochrome container
  const outerClass = compact
    ? `border-b pb-3.5 transition-colors ${isDark ? "border-white/[0.08]" : "border-slate-200"}`
    : `rounded-xl border px-4 py-3.5 transition-colors ${
        isDark ? "bg-[#111217] border-white/[0.08]" : "bg-white border-slate-200"
      }`;

  return (
    <div className={`${outerClass} space-y-3`}>
      {/* Header Row */}
      <div
        onClick={compact ? () => setIsCollapsed((v) => !v) : undefined}
        className={`flex flex-wrap items-center justify-between gap-2 ${
          compact ? "cursor-pointer select-none group" : ""
        }`}
      >
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
          <span
            className={`text-xs font-sans font-medium ${
              isDark ? "text-zinc-100" : "text-slate-900"
            }`}
          >
            {statusText}
          </span>
          {compact && isCollapsed && fidelitySummary && (
            <span
              className={`text-[11px] font-mono hidden sm:inline truncate ${
                fidelity?.allMatched
                  ? isDark
                    ? "text-zinc-500"
                    : "text-slate-500"
                  : isDark
                  ? "text-amber-400/90"
                  : "text-amber-700"
              }`}
            >
              · {fidelitySummary}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {!isCollapsed && hasMathToggle && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowMathView((v) => !v);
              }}
              className={`text-[11px] font-sans transition-colors cursor-pointer ${
                isDark
                  ? "text-zinc-500 hover:text-zinc-200"
                  : "text-slate-500 hover:text-slate-900"
              }`}
            >
              {showMathView ? "Plain English" : "Show math"}
            </button>
          )}
          {compact && (
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-sans transition-colors ${
                isDark
                  ? "text-zinc-500 group-hover:text-zinc-300"
                  : "text-slate-500 group-hover:text-slate-800"
              }`}
            >
              <span>{isCollapsed ? "Details" : "Hide"}</span>
              {isCollapsed ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5" />
              )}
            </span>
          )}
        </div>
      </div>

      {!isCollapsed && (
        <div className="space-y-3 pt-0.5">
          {/* Collapsible 1-line Request Excerpt */}
          {trimmedPrompt && (
            <div
              className={`pt-2.5 border-t space-y-1 ${
                isDark ? "border-white/[0.06]" : "border-slate-100"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-[10.5px] font-sans font-medium ${
                    isDark ? "text-zinc-500" : "text-slate-400"
                  }`}
                >
                  Your request
                </span>
                {isLongPrompt && (
                  <button
                    type="button"
                    onClick={() => setIsPromptExpanded((v) => !v)}
                    className={`text-[10.5px] font-sans transition-colors cursor-pointer ${
                      isDark
                        ? "text-zinc-500 hover:text-zinc-200"
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    {isPromptExpanded ? "Collapse" : "Expand"}
                  </button>
                )}
              </div>
              <p
                className={`text-xs font-sans leading-relaxed whitespace-pre-wrap break-words ${
                  isDark ? "text-zinc-400" : "text-slate-600"
                } ${!isPromptExpanded && isLongPrompt ? "line-clamp-2" : ""}`}
              >
                {trimmedPrompt}
              </p>
            </div>
          )}

          {/* Compiled Model Plain-English Summary */}
          <div
            className={`pt-2.5 border-t space-y-2 ${
              isDark ? "border-white/[0.06]" : "border-slate-100"
            }`}
          >
            <div
              className={`text-[10.5px] font-sans font-medium ${
                isDark ? "text-zinc-500" : "text-slate-400"
              }`}
            >
              What the compiled model does
            </div>
            <ul className="space-y-1.5">
              {lines.map((line, idx) => {
                const displayText =
                  showMathView && line.structuralText ? line.structuralText : line.text;
                return (
                  <li
                    key={idx}
                    className={`flex items-baseline gap-2.5 text-[12.5px] leading-relaxed ${
                      line.warning
                        ? isDark
                          ? "text-amber-300"
                          : "text-amber-700"
                        : isDark
                        ? "text-zinc-200"
                        : "text-slate-800"
                    }`}
                  >
                    <span
                      className={`text-[10px] select-none shrink-0 ${
                        isDark ? "text-zinc-600" : "text-slate-400"
                      }`}
                    >
                      —
                    </span>
                    <div className="min-w-0 flex-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span
                        className={`break-words ${
                          line.custom || showMathView ? "font-mono text-[11.5px]" : "font-sans"
                        }`}
                      >
                        {displayText}
                      </span>
                      {line.kind === "constraint" &&
                        typeof line.count === "number" &&
                        line.count > 1 && (
                          <span
                            className={`text-[10.5px] font-mono tabular-nums shrink-0 ${
                              isDark ? "text-zinc-500" : "text-slate-400"
                            }`}
                          >
                            ×{line.count}
                          </span>
                        )}
                      {line.custom && (
                        <span
                          className={`text-[10px] font-mono shrink-0 ${
                            isDark ? "text-amber-400/80" : "text-amber-600"
                          }`}
                        >
                          custom
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Inline Data Fidelity Text Line (no colored pills) */}
          {fidelity && fidelity.checks.length > 0 && (
            <div
              className={`pt-2.5 border-t flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-mono tabular-nums ${
                isDark ? "border-white/[0.06]" : "border-slate-100"
              }`}
            >
              <span
                className={`text-[10.5px] font-sans font-medium ${
                  isDark ? "text-zinc-500" : "text-slate-400"
                }`}
              >
                Data fidelity
              </span>
              {fidelity.checks.map((chk) => {
                const ok = chk.status === "match";
                return (
                  <span
                    key={chk.id}
                    className={`inline-flex items-center gap-1 ${
                      ok
                        ? isDark
                          ? "text-emerald-400/90"
                          : "text-emerald-700"
                        : isDark
                        ? "text-amber-400"
                        : "text-amber-700"
                    }`}
                  >
                    {ok ? (
                      <Check className="w-3 h-3 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                    )}
                    <span>
                      {chk.matched}/{chk.total} {chk.label}
                    </span>
                  </span>
                );
              })}
            </div>
          )}

          {/* Possible Gaps (only amber text when warn; muted info otherwise) */}
          {flags.length > 0 && (
            <div
              className={`pt-2.5 border-t space-y-1.5 ${
                isDark ? "border-white/[0.06]" : "border-slate-100"
              }`}
            >
              {flags.map((flag) => {
                const isWarn = flag.severity === "warn";
                return (
                  <div
                    key={flag.id}
                    className={`flex items-start gap-2 text-xs font-sans leading-snug ${
                      isWarn
                        ? isDark
                          ? "text-amber-300/95"
                          : "text-amber-800"
                        : isDark
                        ? "text-zinc-500"
                        : "text-slate-500"
                    }`}
                  >
                    {isWarn ? (
                      <AlertTriangle
                        className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                          isDark ? "text-amber-400" : "text-amber-600"
                        }`}
                      />
                    ) : (
                      <Info className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-60" />
                    )}
                    <span>{flag.message}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Inline Correction Form */}
          {isCorrectionOpen && onRequestCorrection && (
            <form
              onSubmit={handleSubmitCorrection}
              className={`pt-2.5 border-t space-y-2 ${
                isDark ? "border-white/[0.06]" : "border-slate-100"
              }`}
            >
              <textarea
                rows={2}
                value={correctionNote}
                onChange={(e) => setCorrectionNote(e.target.value)}
                placeholder="Describe what's missing or wrong (appended to prompt & recompiled)…"
                disabled={isBusy}
                className={`w-full rounded-lg border px-3 py-2 text-xs font-sans focus:outline-none resize-none transition-colors ${
                  isDark
                    ? "bg-white/[0.02] border-white/[0.10] text-zinc-100 placeholder:text-zinc-600 focus:border-white/[0.25]"
                    : "bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400 focus:border-slate-400"
                }`}
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsCorrectionOpen(false);
                    setCorrectionNote("");
                  }}
                  className={`px-2.5 py-1 text-xs font-sans transition-colors cursor-pointer ${
                    isDark
                      ? "text-zinc-500 hover:text-zinc-200"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!correctionNote.trim() || isBusy}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-sans font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    isDark
                      ? "bg-white text-zinc-950 hover:bg-zinc-200"
                      : "bg-slate-900 text-white hover:bg-slate-800"
                  }`}
                >
                  <RotateCw className="w-3 h-3" />
                  <span>Recompile</span>
                </button>
              </div>
            </form>
          )}

          {/* Minimal Action Footer */}
          {(!isConfirmed || onRequestCorrection) && (
            <div
              className={`pt-2.5 border-t flex items-center justify-end gap-3 ${
                isDark ? "border-white/[0.06]" : "border-slate-100"
              }`}
            >
              {onRequestCorrection && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setIsCorrectionOpen((v) => !v)}
                  className={`text-xs font-sans transition-colors cursor-pointer disabled:opacity-40 ${
                    isDark
                      ? "text-zinc-400 hover:text-zinc-100"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  Something&apos;s wrong
                </button>
              )}

              {!isConfirmed && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onConfirm}
                  className={`px-3 py-1 rounded-md text-xs font-sans font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                    isDark
                      ? "bg-white text-zinc-950 hover:bg-zinc-200"
                      : "bg-slate-900 text-white hover:bg-slate-800"
                  }`}
                >
                  Looks right
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
