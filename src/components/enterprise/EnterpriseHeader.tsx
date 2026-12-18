"use client";

import React, { useState, useRef, useEffect } from "react";
import Link from "next/link";
import {
  Globe,
  Sun,
  Moon,
  Layers,
  ArrowUpRight,
  ShieldCheck,
  ChevronDown,
  Bug,
  User as UserIcon,
  LogOut,
  Sparkles,
  Square,
  RotateCw,
  Play,
} from "lucide-react";
import type { SurfaceMode } from "./types";

export type HeaderActivityStatus = "idle" | "running" | "optimal" | "warning" | "error";

interface EnterpriseHeaderProps {
  isDark: boolean;
  onToggleTheme: () => void;
  onOpenDeployModal: () => void;
  onOpenReportIssue: () => void;
  onOpenProfileModal: () => void;
  user: any;
  isAuthenticated: boolean;
  onLogout?: () => void;
  activeProblemTitle: string;
  isSolving?: boolean;
  onStopSolving?: () => void;
  activityStatus?: HeaderActivityStatus;
  activityProgress?: number | null;
  activityLabel?: string | null;
  surfaceMode?: SurfaceMode;
  onSelectSurfaceMode?: (mode: SurfaceMode) => void;
  onCompile?: () => void;
  onRunDwave?: () => void;
  onRunOrtools?: () => void;
  onRunParallel?: () => void;
  canCompile?: boolean;
  canRunDwave?: boolean;
  canRunOrtools?: boolean;
  isDemo?: boolean;
}

export function EnterpriseHeader({
  isDark,
  onToggleTheme,
  onOpenDeployModal,
  onOpenReportIssue,
  onOpenProfileModal,
  user,
  isAuthenticated,
  onLogout,
  activeProblemTitle,
  isSolving = false,
  onStopSolving,
  activityStatus = "idle",
  activityProgress = null,
  activityLabel = null,
  surfaceMode = "copilot",
  onSelectSurfaceMode,
  onCompile,
  onRunDwave,
  onRunOrtools,
  onRunParallel,
  canCompile = false,
  canRunDwave = false,
  canRunOrtools = false,
  isDemo = false,
}: EnterpriseHeaderProps) {
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isSolveMenuOpen, setIsSolveMenuOpen] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [isCompletionFlash, setIsCompletionFlash] = useState(false);
  const prevActivityRef = useRef<HeaderActivityStatus>(activityStatus);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const solveMenuRef = useRef<HTMLDivElement>(null);

  // Live elapsed timer while compiling / simulating
  useEffect(() => {
    if (!isSolving) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedSec(0);
    const id = setInterval(() => {
      setElapsedSec((Date.now() - startedAt) / 1000);
    }, 100);
    return () => clearInterval(id);
  }, [isSolving]);

  // Brief vivid completion flash when transitioning from running -> optimal / warning,
  // then smoothly settles into a calm ambient hairline.
  useEffect(() => {
    const prev = prevActivityRef.current;
    prevActivityRef.current = activityStatus;
    if (
      prev === "running" &&
      (activityStatus === "optimal" || activityStatus === "warning" || activityStatus === "error")
    ) {
      setIsCompletionFlash(true);
      const t = setTimeout(() => setIsCompletionFlash(false), 3500);
      return () => clearTimeout(t);
    }
    if (activityStatus === "running" || activityStatus === "idle") {
      setIsCompletionFlash(false);
    }
  }, [activityStatus]);

  // Close dropdowns on outside click or Escape
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setIsUserMenuOpen(false);
      }
      if (solveMenuRef.current && !solveMenuRef.current.contains(event.target as Node)) {
        setIsSolveMenuOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsUserMenuOpen(false);
        setIsSolveMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  return (
    <header
      style={{
        backgroundColor: isDark ? "#0E0F13" : "#FFFFFF",
      }}
      className={`relative h-12 border-b pl-2 pr-3.5 flex items-center justify-between gap-4 shrink-0 z-30 transition-colors ${
        isDark ? "border-white/[0.08] shadow-xs" : "border-[#E2E8F0]"
      }`}
    >
      {/* ── LEFT: Brand Anchor + View Tabs + Project Title (Exact IDE Layout Order & Sizing) ── */}
      <div className="flex items-center gap-5 min-w-0 overflow-hidden">
        {/* Section 1: Brand Anchor (Exact IDE Logo & Text Size) */}
        <Link href="/" className="flex items-center space-x-2.5 shrink-0 select-none group">
          <div className="w-8 h-8 rounded-lg bg-white p-1 flex items-center justify-center shadow-xs shrink-0 overflow-hidden border border-slate-200/50 group-hover:scale-105 transition-transform">
            <img
              src="/qg-logo.png"
              alt="Quantum Guru"
              className="w-full h-full object-contain"
            />
          </div>
          <span
            className={`text-[13px] font-mono font-bold tracking-[0.12em] uppercase select-none whitespace-nowrap ${
              isDark ? "text-white" : "text-slate-900"
            }`}
          >
            QUANTUM GURU
          </span>
        </Link>

        {/* Structural Divider 1: Brand ↔ Workspace Navigation */}
        <div
          className={`h-4 w-[1px] shrink-0 ${
            isDark ? "bg-white/10" : "bg-slate-200"
          }`}
        />

        {/* Section 2: Surface Mode Switcher (Exact IDE Hero Tabs Styling & Size) */}
        {onSelectSurfaceMode && (
          <div
            className={`flex items-center space-x-0.5 p-0.5 rounded-lg text-xs font-mono select-none transition-colors shrink-0 ${
              isDark ? "bg-white/[0.06]" : "bg-[#F1F5F9] border border-[#E2E8F0]"
            }`}
          >
            <button
              onClick={() => onSelectSurfaceMode("copilot")}
              className={`px-2.5 py-1 rounded-md transition-all font-medium cursor-pointer ${
                surfaceMode === "copilot"
                  ? isDark
                    ? "bg-white/[0.12] text-white shadow-xs"
                    : "bg-white text-[#3730A3] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-[#4F46E5]/15"
                  : isDark
                  ? "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]"
                  : "text-[#64748B] hover:text-[#1E293B] hover:bg-white/60"
              }`}
              title="Copilot View"
            >
              Copilot
            </button>
            <button
              onClick={() => onSelectSurfaceMode("workbench")}
              className={`px-2.5 py-1 rounded-md transition-all font-medium cursor-pointer ${
                surfaceMode === "workbench"
                  ? isDark
                    ? "bg-white/[0.12] text-white shadow-xs"
                    : "bg-white text-[#3730A3] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-[#4F46E5]/15"
                  : isDark
                  ? "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]"
                  : "text-[#64748B] hover:text-[#1E293B] hover:bg-white/60"
              }`}
              title="Workbench View (Math Deck + Code Studio)"
            >
              Workbench
            </button>
            <button
              onClick={() => onSelectSurfaceMode("pqc")}
              className={`px-2.5 py-1 rounded-md transition-all font-medium cursor-pointer ${
                surfaceMode === "pqc"
                  ? isDark
                    ? "bg-white/[0.12] text-white shadow-xs"
                    : "bg-white text-[#3730A3] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-[#4F46E5]/15"
                  : isDark
                  ? "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]"
                  : "text-[#64748B] hover:text-[#1E293B] hover:bg-white/60"
              }`}
              title="Post-Quantum Cryptography Readiness Assessment & Migration Roadmap"
            >
              PQC Audit
            </button>
            <button
              onClick={() => onSelectSurfaceMode("deploy")}
              className={`px-2.5 py-1 rounded-md transition-all font-medium cursor-pointer ${
                surfaceMode === "deploy"
                  ? isDark
                    ? "bg-white/[0.12] text-white shadow-xs"
                    : "bg-white text-[#3730A3] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-[#4F46E5]/15"
                  : isDark
                  ? "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]"
                  : "text-[#64748B] hover:text-[#1E293B] hover:bg-white/60"
              }`}
              title="Deploy & Export Pipelines (Coming Soon)"
            >
              Deploy
            </button>
          </div>
        )}

        {/* Structural Divider 2 + Active Project Title */}
        {activeProblemTitle && (
          <>
            <div
              className={`hidden lg:block h-4 w-[1px] shrink-0 ${
                isDark ? "bg-white/10" : "bg-slate-200"
              }`}
            />
            <span className={`hidden lg:inline text-xs font-mono truncate min-w-0 max-w-[300px] ${isDark ? "text-zinc-400" : "text-slate-600"}`}>
              {activeProblemTitle}
            </span>
          </>
        )}
      </div>

      {/* ── RIGHT: Demo Indicator, IDE-Matched Run Split CTA, Divider, Profile Dropdown ── */}
      <div className="flex items-center justify-end space-x-2.5 shrink-0">
        {isDemo && (
          <span
            className={`hidden sm:inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono border ${
              isDark
                ? "bg-white/[0.04] border-white/[0.12] text-zinc-400"
                : "bg-slate-100 border-slate-200 text-slate-600"
            }`}
            title="View-only demo account — AI and simulators are disabled"
          >
            Demo · View Only
          </span>
        )}

        {/* Primary Action Split Button / Unified Live Execution Pill */}
        {isSolving && onStopSolving ? (
          <div
            className={`relative inline-flex items-stretch rounded-md border overflow-hidden transition-colors ${
              isDark
                ? "bg-white/[0.04] border-white/[0.12] text-zinc-100"
                : "bg-slate-100/90 border-slate-200 text-slate-900"
            }`}
          >
            {/* Subtle 1px live pulse bar along the bottom edge */}
            <span
              className={`pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] animate-pulse bg-gradient-to-r from-transparent ${
                isDark ? "via-emerald-400/70" : "via-emerald-600/60"
              } to-transparent`}
              aria-hidden="true"
            />

            {/* Left: live pulsing dot + sans status label + tabular timer */}
            <div className="flex items-center gap-2 px-3 py-1.5 text-xs">
              <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
              </span>
              <span className="font-sans font-medium tracking-tight">
                {activityLabel || "Running"}
              </span>
              <span
                className={`hidden sm:inline font-mono text-[11px] tabular-nums ${
                  isDark ? "text-zinc-500" : "text-slate-500"
                }`}
              >
                {elapsedSec.toFixed(1)}s
              </span>
            </div>

            {/* Hairline divider */}
            <span
              className={`w-px shrink-0 ${isDark ? "bg-white/[0.10]" : "bg-slate-200"}`}
              aria-hidden="true"
            />

            {/* Right: integrated Stop square control (neutral at rest, rose on hover) */}
            <button
              type="button"
              onClick={onStopSolving}
              aria-label="Stop execution"
              title="Stop execution"
              className={`px-2.5 py-1.5 flex items-center justify-center transition-colors duration-150 cursor-pointer ${
                isDark
                  ? "text-zinc-400 hover:text-rose-400 hover:bg-rose-500/15"
                  : "text-slate-500 hover:text-rose-600 hover:bg-rose-500/10"
              }`}
            >
              <Square className="w-2.5 h-2.5 fill-current" />
            </button>
          </div>
        ) : (
          <div className="relative" ref={solveMenuRef}>
            {(() => {
              const canRunAny = canRunDwave || canRunOrtools;
              const isPrimaryDisabled = canRunAny ? false : !canCompile;
              return (
                <div
                  className={`inline-flex items-stretch rounded-md overflow-hidden transition-all shadow-sm ${
                    isDark
                      ? isPrimaryDisabled
                        ? "bg-zinc-200/35 text-zinc-900/60"
                        : "bg-zinc-200 text-zinc-900 shadow-zinc-900/20"
                      : isPrimaryDisabled
                      ? "bg-slate-900/40 text-white/70"
                      : "bg-slate-900 text-white shadow-slate-900/10"
                  }`}
                >
                  {/* Left half: 1-click smart primary action (Compile before code exists -> Run Parallel once compiled) */}
                  <button
                    type="button"
                    disabled={isPrimaryDisabled}
                    onClick={() => {
                      setIsSolveMenuOpen(false);
                      if (canRunAny) {
                        onRunParallel?.();
                      } else {
                        onCompile?.();
                      }
                    }}
                    className={`flex items-center space-x-1.5 px-3.5 py-1.5 text-xs font-semibold font-mono transition-all ${
                      isPrimaryDisabled
                        ? "cursor-not-allowed"
                        : isDark
                        ? "hover:bg-white active:scale-[0.98] cursor-pointer"
                        : "hover:bg-slate-800 active:scale-[0.98] cursor-pointer"
                    }`}
                    title={
                      canRunAny
                        ? "Run D-Wave QUBO and Google OR-Tools CP-SAT side-by-side"
                        : canCompile
                        ? "Compile mathematical model, Q-matrix, and solver code"
                        : "Enter or select a problem to compile"
                    }
                  >
                    <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                    <span>{canRunAny ? "Run Parallel" : "Compile"}</span>
                  </button>

                  {/* Split divider */}
                  <span
                    className={`w-[1px] shrink-0 ${
                      isDark ? "bg-zinc-900/15" : "bg-white/20"
                    }`}
                    aria-hidden="true"
                  />

                  {/* Right half: dropdown toggle for all Compile / Solver options */}
                  <button
                    type="button"
                    onClick={() => setIsSolveMenuOpen((prev) => !prev)}
                    className={`px-2 py-1.5 flex items-center justify-center transition-colors cursor-pointer ${
                      isDark ? "hover:bg-white" : "hover:bg-slate-800"
                    }`}
                    aria-label="More solver options"
                    aria-haspopup="menu"
                    aria-expanded={isSolveMenuOpen}
                    title="Compile & solver options"
                  >
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${
                        isSolveMenuOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                </div>
              );
            })()}

            {isSolveMenuOpen && (
              <div
                style={{
                  backgroundColor: isDark ? "#111216" : "#FFFFFF",
                }}
                className={`absolute right-0 top-full mt-1.5 w-48 rounded-lg border shadow-2xl z-50 py-1 text-xs font-mono ${
                  isDark
                    ? "border-white/[0.12] text-zinc-200 shadow-black/80"
                    : "border-slate-200 text-slate-800 shadow-lg"
                }`}
                role="menu"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canCompile}
                  onClick={() => {
                    setIsSolveMenuOpen(false);
                    onCompile?.();
                  }}
                  className={`w-full text-left px-3 py-1.5 transition-colors ${
                    canCompile
                      ? isDark
                        ? "hover:bg-white/[0.06] text-zinc-200 hover:text-white cursor-pointer"
                        : "hover:bg-slate-100 text-slate-800 cursor-pointer"
                      : "text-zinc-600 cursor-not-allowed"
                  }`}
                >
                  Compile
                </button>

                <div
                  className={`my-1 border-t ${
                    isDark ? "border-white/[0.08]" : "border-slate-200"
                  }`}
                />

                <button
                  type="button"
                  role="menuitem"
                  disabled={!canRunDwave && !canRunOrtools}
                  onClick={() => {
                    setIsSolveMenuOpen(false);
                    onRunParallel?.();
                  }}
                  className={`w-full text-left px-3 py-1.5 transition-colors ${
                    canRunDwave || canRunOrtools
                      ? isDark
                        ? "hover:bg-white/[0.06] text-zinc-100 hover:text-white font-medium cursor-pointer"
                        : "hover:bg-slate-100 text-slate-900 font-medium cursor-pointer"
                      : "text-zinc-600 cursor-not-allowed"
                  }`}
                >
                  Run Parallel
                </button>

                <button
                  type="button"
                  role="menuitem"
                  disabled={!canRunDwave}
                  onClick={() => {
                    setIsSolveMenuOpen(false);
                    onRunDwave?.();
                  }}
                  className={`w-full text-left px-3 py-1.5 transition-colors ${
                    canRunDwave
                      ? isDark
                        ? "hover:bg-white/[0.06] text-zinc-200 hover:text-white cursor-pointer"
                        : "hover:bg-slate-100 text-slate-800 cursor-pointer"
                      : "text-zinc-600 cursor-not-allowed"
                  }`}
                >
                  Run D-Wave
                </button>

                <button
                  type="button"
                  role="menuitem"
                  disabled={!canRunOrtools}
                  onClick={() => {
                    setIsSolveMenuOpen(false);
                    onRunOrtools?.();
                  }}
                  className={`w-full text-left px-3 py-1.5 transition-colors ${
                    canRunOrtools
                      ? isDark
                        ? "hover:bg-white/[0.06] text-zinc-200 hover:text-white cursor-pointer"
                        : "hover:bg-slate-100 text-slate-800 cursor-pointer"
                      : "text-zinc-600 cursor-not-allowed"
                  }`}
                >
                  Run Google OR-Tools
                </button>
              </div>
            )}
          </div>
        )}

        {/* User / Session Badge & Logout Dropdown */}
        {isAuthenticated ? (
          <div className="relative" ref={userMenuRef}>
            <button
              onClick={() => setIsUserMenuOpen((prev) => !prev)}
              className={`flex items-center gap-1.5 px-2 py-1 rounded-full text-xs transition-colors cursor-pointer ${
                isDark
                  ? "hover:bg-white/[0.06] text-zinc-300 hover:text-white"
                  : "hover:bg-slate-100 text-slate-700 hover:text-slate-950"
              }`}
              title="Account menu"
            >
              <div
                className={`w-6 h-6 rounded-full flex items-center justify-center text-[10.5px] font-semibold uppercase shrink-0 border ${
                  isDark
                    ? "bg-white/[0.08] border-white/[0.12] text-zinc-100"
                    : "bg-slate-200 border-slate-300 text-slate-800"
                }`}
              >
                {user?.name?.[0] || user?.email?.[0] || "U"}
              </div>
              <ChevronDown
                className={`w-3 h-3 transition-transform ${
                  isDark ? "text-zinc-500" : "text-slate-400"
                } ${isUserMenuOpen ? "rotate-180" : ""}`}
              />
            </button>

            {/* User Dropdown Menu Popover (Layer 4) */}
            {isUserMenuOpen && (
              <div
                className={`absolute right-0 top-full mt-1.5 w-60 rounded-xl border shadow-2xl backdrop-blur-md z-50 overflow-hidden py-1 animate-in fade-in slide-in-from-top-2 ${
                  isDark
                    ? "bg-[#1D202F] border-white/[0.14] text-zinc-100 shadow-black/80"
                    : "bg-white border-slate-200 text-slate-900 shadow-xl"
                }`}
              >
                {/* User Info Header */}
                <div
                  className={`px-3.5 py-3 border-b flex items-center space-x-3 ${
                    isDark ? "border-white/[0.08] bg-[#161924]" : "border-slate-100 bg-slate-50/50"
                  }`}
                >
                  <div
                    className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold uppercase shrink-0 border ${
                      isDark
                        ? "bg-zinc-800 border-white/10 text-zinc-200"
                        : "bg-slate-200 border-slate-300 text-slate-700"
                    }`}
                  >
                    {user?.name?.[0] || user?.email?.[0] || "U"}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className={`text-xs font-semibold truncate ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                      {user?.name || "Enterprise User"}
                    </p>
                    <p className={`text-[10px] truncate font-mono ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
                      {user?.email || "user@enterprise.org"}
                    </p>
                  </div>
                </div>

                <div className="p-1 space-y-0.5 text-xs font-mono">
                  {!isDemo && (
                    <Link
                      href="/ide"
                      onClick={() => setIsUserMenuOpen(false)}
                      className={`w-full flex items-center space-x-2 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                        isDark
                          ? "hover:bg-white/[0.05] text-zinc-300 hover:text-white"
                          : "hover:bg-slate-100 text-slate-700 hover:text-slate-900"
                      }`}
                    >
                      <Layers className={`w-3.5 h-3.5 ${isDark ? "text-sky-400" : "text-[#2E65BF]"}`} />
                      <span>Circuit IDE</span>
                    </Link>
                  )}

                  <button
                    onClick={() => {
                      setIsUserMenuOpen(false);
                      onOpenProfileModal();
                    }}
                    className={`w-full flex items-center space-x-2 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                      isDark
                        ? "hover:bg-white/[0.05] text-zinc-300 hover:text-white"
                        : "hover:bg-slate-100 text-slate-700 hover:text-slate-900"
                    }`}
                  >
                    <UserIcon className={`w-3.5 h-3.5 ${isDark ? "text-sky-400" : "text-[#2E65BF]"}`} />
                    <span>Profile & account</span>
                  </button>

                  <button
                    onClick={() => {
                      setIsUserMenuOpen(false);
                      onOpenReportIssue();
                    }}
                    className={`w-full flex items-center space-x-2 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                      isDark
                        ? "hover:bg-white/[0.05] text-zinc-300 hover:text-white"
                        : "hover:bg-slate-100 text-slate-700 hover:text-slate-900"
                    }`}
                  >
                    <Bug className={`w-3.5 h-3.5 ${isDark ? "text-amber-400" : "text-amber-600"}`} />
                    <span>Report an issue</span>
                  </button>

                  {onLogout && (
                    <button
                      onClick={() => {
                        setIsUserMenuOpen(false);
                        onLogout();
                      }}
                      className={`w-full flex items-center space-x-2 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                        isDark
                          ? "hover:bg-rose-500/10 text-rose-400 hover:text-rose-300"
                          : "hover:bg-rose-50 text-rose-700 hover:text-rose-800"
                      }`}
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Sign out</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <Link
            href="/login"
            className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-md text-xs font-mono font-semibold shadow-xs transition-all cursor-pointer ${
              isDark
                ? "bg-zinc-200 hover:bg-white text-zinc-950"
                : "bg-[#0F172A] hover:bg-[#1E293B] text-white"
            }`}
          >
            <span>Sign in</span>
          </Link>
        )}
      </div>

      {/* ── QUANTUM GURU NAV-BAR BOTTOM PROGRESS & STATUS HAIRLINE ── */}
      {/* In Light Mode: clean #E2E8F0 border when idle/finished; 2px Indigo→Violet gliding beam ONLY while actively running */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden"
      >
        {activityStatus === "running" && (
          <div className={`relative h-full w-full ${isDark ? "bg-[#2E65BF]/20" : "bg-[#4F46E5]/15"}`}>
            <div
              style={{
                width: "32%",
                background: isDark
                  ? "linear-gradient(90deg, transparent 0%, #2E65BF 20%, #1BB0CE 62%, #38BDF8 90%, transparent 100%)"
                  : "linear-gradient(90deg, transparent 0%, #4F46E5 25%, #7C3AED 65%, #0891B2 92%, transparent 100%)",
                boxShadow: isDark
                  ? "0 0 12px rgba(27, 176, 206, 0.85)"
                  : "0 0 10px rgba(79, 70, 229, 0.45)",
              }}
              className="h-full qg-nav-beam-sweep"
            />
          </div>
        )}

        {isDark && activityStatus === "optimal" && (
          <div
            style={{
              background: "linear-gradient(90deg, #059669 0%, #10B981 50%, #34D399 100%)",
              boxShadow: isCompletionFlash ? "0 0 10px rgba(16, 185, 129, 0.7)" : "none",
              opacity: isCompletionFlash ? 1 : 0.42,
            }}
            className="h-full w-full transition-opacity duration-700"
          />
        )}

        {isDark && activityStatus === "warning" && (
          <div
            style={{
              background: "linear-gradient(90deg, #D97706 0%, #F59E0B 50%, #FBBF24 100%)",
              boxShadow: isCompletionFlash ? "0 0 10px rgba(245, 158, 11, 0.7)" : "none",
              opacity: isCompletionFlash ? 1 : isDark ? 0.5 : 0.65,
            }}
            className="h-full w-full transition-opacity duration-700"
          />
        )}

        {isDark && activityStatus === "error" && (
          <div
            style={{
              background: "linear-gradient(90deg, #E11D48 0%, #F43F5E 50%, #FB7185 100%)",
              boxShadow: isCompletionFlash ? "0 0 10px rgba(244, 63, 94, 0.75)" : "none",
              opacity: isCompletionFlash ? 1 : 0.55,
            }}
            className="h-full w-full transition-opacity duration-700"
          />
        )}
      </div>
    </header>
  );
}
