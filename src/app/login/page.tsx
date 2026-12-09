"use client";

import React, { useState, useEffect, Suspense } from "react";
import { Mail, Lock, ArrowRight, Eye, EyeOff, Sun, Moon } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useToast } from "@/context/ToastContext";
import { useRouter, useSearchParams } from "next/navigation";
import {
  canAccessEnterprise,
  canAccessIde,
  getDefaultRouteForRole,
  normalizeRole,
} from "@/lib/roles";
import { LatexMath } from "@/components/optimization/LatexMath";

const HERO_HAMILTONIAN_LATEX =
  "\\min_{\\mathbf{x} \\in \\{0,1\\}^{n}} \\;\\; \\mathcal{H}_{\\text{obj}}(\\mathbf{x}) + \\lambda \\sum_{k=1}^{m} P_k(\\mathbf{x})";

const ALLOWED_REDIRECT_PREFIXES = ["/enterprise", "/ide", "/admin", "/industry"];

function sanitizeRedirectPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "/";
  const trimmed = raw.trim();
  // Reject protocol-relative, backslash, encoded-slash/backslash, or control chars
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    /[\\]|%2f|%5c|[\u0000-\u001f]/i.test(trimmed)
  ) {
    return "/";
  }
  try {
    if (typeof window !== "undefined") {
      const parsed = new URL(trimmed, window.location.origin);
      if (parsed.origin !== window.location.origin) return "/";
      const path = parsed.pathname;
      if (
        path === "/" ||
        ALLOWED_REDIRECT_PREFIXES.some(
          (prefix) => path === prefix || path.startsWith(`${prefix}/`)
        )
      ) {
        return `${parsed.pathname}${parsed.search}${parsed.hash}`;
      }
      return "/";
    }
  } catch {
    return "/";
  }
  return "/";
}

function LoginForm() {
  const { login } = useAuth();
  const { showToast } = useToast();
  const [isDark, setIsDark] = useState(true);
  const toggleTheme = () => setIsDark((prev) => !prev);
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirect = searchParams.get("redirect") || "/";
  const initialMode = searchParams.get("mode") === "signup" ? "signup" : "login";

  const [mode, setMode] = useState<"login" | "signup">(initialMode);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [company, setCompany] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [loading, setLoading] = useState(false);
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [slowNetworkHint, setSlowNetworkHint] = useState(false);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // Align document background with active theme to eliminate overscroll flash
  useEffect(() => {
    if (typeof document !== "undefined") {
      const bg = isDark ? "#090A0D" : "#F4F6F9";
      document.documentElement.style.backgroundColor = bg;
      document.body.style.backgroundColor = bg;
    }
  }, [isDark]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || isRedirecting) return;
    setError("");
    setSuccessMsg("");
    setSlowNetworkHint(false);
    setLoading(true);

    if (mode === "login" && (!email.trim() || !password)) {
      setError("Please enter your email and password.");
      setLoading(false);
      return;
    }

    if (mode === "signup" && (!firstName.trim() || !lastName.trim() || !email.trim())) {
      setError("Please provide your first name, last name, and email.");
      setLoading(false);
      return;
    }

    const slowTimer = setTimeout(() => setSlowNetworkHint(true), 3000);
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 20000);
    let navigating = false;

    try {
      const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const bodyPayload =
        mode === "login"
          ? { email: email.trim(), password }
          : {
              firstName: firstName.trim(),
              lastName: lastName.trim(),
              company: company.trim(),
              email: email.trim(),
            };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify(bodyPayload),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(
          data.error || `${mode === "login" ? "Sign in" : "Access request"} failed`
        );
      }

      if (mode === "login") {
        login(data);
        showToast("Login Successful", "success");

        const params =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search)
            : null;
        const rawRedirect = params?.get("redirect") || redirect;
        const activeRedirect = sanitizeRedirectPath(rawRedirect);

        const userRole = normalizeRole(data.role ?? data.user?.role);
        let targetRedirect = getDefaultRouteForRole(userRole);
        if (activeRedirect !== "/" && activeRedirect !== "/industry") {
          if (activeRedirect.startsWith("/enterprise")) {
            if (canAccessEnterprise(userRole)) targetRedirect = activeRedirect;
          } else if (activeRedirect.startsWith("/ide")) {
            if (canAccessIde(userRole)) targetRedirect = activeRedirect;
          } else if (activeRedirect.startsWith("/admin")) {
            if (userRole === "admin") targetRedirect = activeRedirect;
          } else {
            targetRedirect = activeRedirect;
          }
        }

        // Hard navigation guarantees middleware sees the fresh HttpOnly user_session cookie
        // and bypasses any pre-login 307 redirect cached in Next.js Client Router Cache.
        navigating = true;
        setIsRedirecting(true);
        if (typeof window !== "undefined") {
          window.location.assign(targetRedirect);
        } else {
          router.replace(targetRedirect);
        }
      } else {
        setSuccessMsg(
          data.message ||
            "Access request submitted. Our team will review your request and share your credentials once approved."
        );
        setMode("login");
        setPassword("");
      }
    } catch (err: any) {
      if (err?.name === "AbortError") {
        setError("Sign-in request timed out. Please check your connection and try again.");
      } else {
        setError(
          err.message || "Authentication failed. Please check your connection."
        );
      }
    } finally {
      clearTimeout(slowTimer);
      clearTimeout(abortTimer);
      if (!navigating) {
        setLoading(false);
        setSlowNetworkHint(false);
      }
    }
  };

  const isPendingApproval = error.toLowerCase().includes("pending admin approval");

  const inputClass = isDark
    ? "w-full border border-white/[0.12] focus:border-white/[0.3] rounded-lg py-3 px-3.5 text-[13px] font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none transition-colors"
    : "w-full bg-[#F8FAFC] focus:bg-white border border-[#CBD5E1] hover:border-[#94A3B8] focus:border-[#4F46E5] focus:ring-2 focus:ring-[#4F46E5]/20 rounded-lg py-3 px-3.5 text-[13px] font-mono text-[#1E293B] placeholder:text-[#94A3B8] focus:outline-none transition-all shadow-[0_1px_2px_rgba(15,23,42,0.04)]";

  return (
    <div
      style={{ backgroundColor: isDark ? "#090A0D" : "#F4F6F9" }}
      className={`min-h-screen w-full flex flex-col lg:flex-row relative overflow-hidden font-sans transition-colors ${
        isDark ? "text-zinc-100 selection:bg-white/20" : "text-slate-900 selection:bg-[#2E65BF]/15"
      }`}
    >
      {/* ── LEFT 55%: Layered Brand Showcase Canvas ── */}
      <section
        style={{
          background: isDark
            ? "linear-gradient(155deg, #0B101C 0%, #090A0D 48%, #07080A 100%)"
            : "linear-gradient(155deg, #EEF3FA 0%, #F4F6F9 48%, #EAF0F8 100%)",
        }}
        className="hidden lg:flex lg:w-[55%] flex-col justify-between pt-6 px-8 pb-10 xl:pb-14 relative overflow-hidden shrink-0"
      >
        {/* Layer 2: Crisp Subtle Dotted Grid */}
        <div
          aria-hidden="true"
          style={{
            backgroundImage: isDark
              ? "radial-gradient(rgba(255,255,255,0.075) 1px, transparent 1px)"
              : "radial-gradient(rgba(15,23,42,0.09) 1px, transparent 1px)",
            backgroundSize: "24px 24px",
          }}
          className="pointer-events-none absolute inset-0"
        />

        {/* Layer 3: Soft Ambient Quantum Guru Blue Depth Behind Hero & Equation Card */}
        <div
          aria-hidden="true"
          style={{
            background: isDark
              ? "radial-gradient(620px circle at 28% 50%, rgba(46, 101, 191, 0.14), transparent 72%)"
              : "radial-gradient(620px circle at 28% 50%, rgba(46, 101, 191, 0.10), transparent 72%)",
          }}
          className="pointer-events-none absolute inset-0"
        />

        {/* Top-Left Brand Lockup (matches quantumcomputers.guru: boxless QG mark + 2-line stacked QUANTUM / GURU) */}
        <div className="relative z-10 min-h-[32px] flex items-center">
          <a
            href="https://www.quantumcomputers.guru/"
            className="inline-flex items-center gap-2 select-none group"
          >
            <img
              src={isDark ? "/qg-logo-mark-dark.png" : "/qg-logo-mark.png"}
              alt="Quantum Guru"
              className="h-[28px] w-auto object-contain shrink-0 transition-transform group-hover:scale-[1.03]"
            />
            <span
              className={`flex flex-col justify-center font-brand font-extrabold text-[14px] leading-[0.95] tracking-[0.03em] uppercase ${
                isDark ? "text-white" : "text-[#1E293B]"
              }`}
            >
              <span>QUANTUM</span>
              <span>GURU</span>
            </span>
          </a>
        </div>

        {/* Center: Optically Lifted Hero Headline + Live-Feeling KaTeX QUBO Card */}
        <div className="relative z-10 max-w-[540px] space-y-7 my-auto pb-6">
          <div className="space-y-3">
            <div className={`text-[11px] font-mono tracking-[0.16em] uppercase ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
              Quantum IDE &middot; Enterprise Optimization
            </div>
            <h1 className={`text-[34px] xl:text-[38px] font-semibold tracking-tight leading-[1.12] text-balance ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
              A Unified Workspace for Quantum &amp; Optimization.
            </h1>
          </div>

          {/* Live-Feeling KaTeX QUBO Hamiltonian Preview Card */}
          <div
            style={{ backgroundColor: isDark ? "rgba(14, 15, 19, 0.92)" : "rgba(255, 255, 255, 0.96)" }}
            className={`rounded-xl p-5 sm:p-6 space-y-5 backdrop-blur-xs animate-in fade-in duration-500 ${
              isDark
                ? "border border-white/[0.09] shadow-[0_18px_50px_-20px_rgba(0,0,0,0.75)]"
                : "border border-slate-200/90 shadow-[0_20px_48px_-18px_rgba(15,23,42,0.14),0_2px_8px_-2px_rgba(15,23,42,0.05)]"
            }`}
          >
            <div className={`flex items-center justify-between gap-2 pb-3 border-b text-[11px] font-mono ${isDark ? "border-white/[0.07]" : "border-slate-200/80"}`}>
              <span className={isDark ? "text-zinc-400" : "text-slate-500"}>QUBO Hamiltonian Formulation</span>
              <span
                className={`inline-flex items-center gap-2 px-2.5 py-0.5 rounded-md border ${
                  isDark
                    ? "bg-white/[0.04] border-white/[0.1] text-zinc-200"
                    : "bg-emerald-50 border-emerald-200 text-emerald-800"
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full animate-pulse shrink-0 ${isDark ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" : "bg-emerald-500"}`} />
                <span>Verified Equivalence</span>
              </span>
            </div>

            <div className={`py-1.5 overflow-x-auto custom-scrollbar ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
              <LatexMath
                math={HERO_HAMILTONIAN_LATEX}
                inline={false}
                isDark={isDark}
                className="text-left text-xl"
              />
            </div>

            <div className={`grid grid-cols-2 gap-3 pt-3 border-t font-mono ${isDark ? "border-white/[0.07]" : "border-slate-200/80"}`}>
              <div
                style={{ backgroundColor: isDark ? "#090A0D" : "#F8FAFC" }}
                className={`px-3.5 py-2.5 rounded-lg border space-y-0.5 ${isDark ? "border-white/[0.08]" : "border-slate-200"}`}
              >
                <div className={`text-[10.5px] ${isDark ? "text-zinc-400" : "text-slate-500"}`}>Annealing Engine</div>
                <div className={`text-xs font-medium ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                  D-Wave SA (QUBO)
                </div>
              </div>
              <div
                style={{ backgroundColor: isDark ? "#090A0D" : "#F8FAFC" }}
                className={`px-3.5 py-2.5 rounded-lg border space-y-0.5 ${isDark ? "border-white/[0.08]" : "border-slate-200"}`}
              >
                <div className={`text-[10.5px] ${isDark ? "text-zinc-400" : "text-slate-500"}`}>Exact Baseline</div>
                <div className={`text-xs font-medium ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                  Google OR-Tools CP-SAT
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom: Structured 3-Metric Technical Credibility Strip */}
        <div className={`relative z-10 flex items-center gap-8 pt-4 border-t max-w-[540px] ${isDark ? "border-white/[0.06]" : "border-slate-300/70"}`}>
          <div className="space-y-0.5">
            <div className={`text-base font-mono font-semibold tabular-nums ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
              48
            </div>
            <div className={`text-[11px] font-mono ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
              Verified benchmarks
            </div>
          </div>
          <div className={`h-7 w-[1px] ${isDark ? "bg-white/[0.08]" : "bg-slate-300/80"}`} aria-hidden="true" />
          <div className="space-y-0.5">
            <div className={`text-base font-mono font-semibold tabular-nums ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
              16
            </div>
            <div className={`text-[11px] font-mono ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
              Problem families
            </div>
          </div>
          <div className={`h-7 w-[1px] ${isDark ? "bg-white/[0.08]" : "bg-slate-300/80"}`} aria-hidden="true" />
          <div className="space-y-0.5">
            <div className={`text-base font-mono font-semibold tabular-nums ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
              3
            </div>
            <div className={`text-[11px] font-mono ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
              Solver engines
            </div>
          </div>
        </div>
      </section>

      {/* ── RIGHT 45%: Borderless Auth Pane (aligned top baseline + optical centering) ── */}
      <main
        style={{ backgroundColor: isDark ? "#0E0F13" : "#FFFFFF" }}
        className={`relative flex-1 lg:w-[45%] min-h-screen flex flex-col justify-between pt-5 px-6 md:pt-6 md:px-8 pb-10 xl:pb-14 lg:border-l ${
          isDark ? "border-white/[0.08]" : "border-slate-200"
        }`}
      >
        {/* Signature 2px Quantum Guru Top Progress & Status Hairline */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[2px] overflow-hidden"
        >
          {loading && (
            <div className="relative h-full w-full bg-[#2E65BF]/20">
              <div
                style={{
                  width: "36%",
                  background:
                    "linear-gradient(90deg, transparent 0%, #2E65BF 20%, #1BB0CE 62%, #38BDF8 90%, transparent 100%)",
                  boxShadow: "0 0 12px rgba(27, 176, 206, 0.85)",
                }}
                className="h-full qg-nav-beam-sweep"
              />
            </div>
          )}
          {!loading && successMsg && (
            <div
              style={{
                background:
                  "linear-gradient(90deg, #059669 0%, #10B981 50%, #34D399 100%)",
              }}
              className="h-full w-full opacity-80"
            />
          )}
          {!loading && error && (
            <div
              style={{
                background:
                  "linear-gradient(90deg, #D97706 0%, #F59E0B 50%, #FBBF24 100%)",
              }}
              className="h-full w-full opacity-80"
            />
          )}
        </div>

        {/* Top Bar: Mobile Logo (left) + Theme Toggle & Invite-only Access Pill (right) */}
        <div className="min-h-[36px] flex items-center justify-between lg:justify-end gap-2.5">
          <a
            href="https://www.quantumcomputers.guru/"
            className="lg:hidden inline-flex items-center gap-2 select-none"
          >
            <img
              src={isDark ? "/qg-logo-mark-dark.png" : "/qg-logo-mark.png"}
              alt="Quantum Guru"
              className="h-[26px] w-auto object-contain shrink-0"
            />
            <span
              className={`flex flex-col justify-center font-brand font-extrabold text-[13px] leading-[0.95] tracking-[0.03em] uppercase ${
                isDark ? "text-white" : "text-[#1E293B]"
              }`}
            >
              <span>QUANTUM</span>
              <span>GURU</span>
            </span>
          </a>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? "Switch to Light Theme" : "Switch to Dark Theme"}
              aria-label={isDark ? "Switch to Light Theme" : "Switch to Dark Theme"}
              className={`inline-flex items-center justify-center w-8 h-8 rounded-md border transition-colors cursor-pointer ${
                isDark
                  ? "bg-white/[0.04] border-white/[0.1] text-zinc-300 hover:bg-white/[0.08] hover:text-white"
                  : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
              }`}
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>

            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono border select-none ${
                isDark
                  ? "text-zinc-300 bg-white/[0.04] border-white/[0.1]"
                  : "text-slate-600 bg-slate-100 border-slate-200"
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${isDark ? "bg-zinc-400" : "bg-slate-500"}`} />
              <span>Invite-only access</span>
            </span>
          </div>
        </div>

        {/* Optically Centered Borderless Auth Form */}
        <div className="w-full max-w-[380px] mx-auto my-auto pb-8 space-y-7">
          <div className="space-y-1.5">
            <h2 className={`text-2xl font-semibold tracking-tight font-sans ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
              {mode === "login"
                ? "Sign in"
                : "Request workspace access"}
            </h2>
            <p className={`text-sm font-sans leading-relaxed ${isDark ? "text-zinc-400" : "text-slate-600"}`}>
              {mode === "login"
                ? "Enter your credentials to open your workspace."
                : "Submit your details below. An administrator will provision your account once approved."}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "signup" && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className={`block text-xs font-mono ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                      First name
                    </label>
                    <input
                      type="text"
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      style={isDark ? { backgroundColor: "#090A0D" } : undefined}
                      className={inputClass}
                      placeholder="Jane"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className={`block text-xs font-mono ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                      Last name
                    </label>
                    <input
                      type="text"
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      style={isDark ? { backgroundColor: "#090A0D" } : undefined}
                      className={inputClass}
                      placeholder="Doe"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className={`block text-xs font-mono ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                    Organization / University
                  </label>
                  <input
                    type="text"
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                    style={isDark ? { backgroundColor: "#090A0D" } : undefined}
                    className={inputClass}
                    placeholder="Institution or company"
                  />
                </div>
              </>
            )}

            <div className="space-y-1.5">
              <label className={`block text-xs font-mono ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                Email
              </label>
              <div className="relative group">
                <Mail className={`w-4 h-4 transition-colors pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 ${
                  isDark ? "text-zinc-500 group-focus-within:text-zinc-300" : "text-slate-400 group-focus-within:text-[#2E65BF]"
                }`} />
                <input
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  style={isDark ? { backgroundColor: "#090A0D" } : undefined}
                  className={`${inputClass} !pl-10`}
                  placeholder="name@example.com"
                />
              </div>
            </div>

            {mode === "login" && (
              <div className="space-y-1.5">
                <label className={`block text-xs font-mono ${isDark ? "text-zinc-300" : "text-slate-700"}`}>
                  Password
                </label>
                <div className="relative group">
                  <Lock className={`w-4 h-4 transition-colors pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 ${
                    isDark ? "text-zinc-500 group-focus-within:text-zinc-300" : "text-slate-400 group-focus-within:text-[#2E65BF]"
                  }`} />
                  <input
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    style={isDark ? { backgroundColor: "#090A0D" } : undefined}
                    className={`${inputClass} !pl-10 !pr-10`}
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className={`transition-colors cursor-pointer absolute right-3.5 top-1/2 -translate-y-1/2 ${
                      isDark ? "text-zinc-500 hover:text-zinc-200" : "text-slate-400 hover:text-slate-700"
                    }`}
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            )}

            {error && (
              <div
                className={`p-3 rounded-lg text-xs font-sans border leading-relaxed ${
                  isPendingApproval
                    ? isDark
                      ? "bg-amber-500/10 border-amber-500/25 text-amber-200"
                      : "bg-amber-50 border-amber-200 text-amber-900"
                    : isDark
                    ? "bg-rose-500/10 border-rose-500/25 text-rose-300"
                    : "bg-rose-50 border-rose-200 text-rose-800"
                }`}
              >
                {isPendingApproval ? (
                  <div className="space-y-1">
                    <p className={`font-semibold ${isDark ? "text-amber-200" : "text-amber-900"}`}>
                      Account pending admin approval
                    </p>
                    <p className={`text-xs ${isDark ? "text-amber-200/85" : "text-amber-800"}`}>
                      Your request was received and is awaiting administrator
                      review. You can sign in once activated.
                    </p>
                  </div>
                ) : (
                  error
                )}
              </div>
            )}

            {successMsg && (
              <div
                className={`p-3 rounded-lg text-xs font-sans border leading-relaxed ${
                  isDark
                    ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-300"
                    : "bg-emerald-50 border-emerald-200 text-emerald-800"
                }`}
              >
                {successMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || isRedirecting}
              className={`w-full py-3 mt-2 rounded-lg text-sm font-sans font-semibold tracking-tight transition-all active:scale-[0.98] shadow-xs flex items-center justify-center gap-2 group cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                isDark
                  ? "bg-zinc-200 hover:bg-white text-zinc-950"
                  : "bg-[#0F172A] hover:bg-[#1E293B] text-white"
              }`}
            >
              {isRedirecting ? (
                <span>Redirecting to workspace...</span>
              ) : loading ? (
                <span>
                  {slowNetworkHint
                    ? "Waking up server — please wait..."
                    : mode === "login"
                    ? "Signing in..."
                    : "Submitting request..."}
                </span>
              ) : (
                <>
                  <span>
                    {mode === "login" ? "Sign in" : "Request access"}
                  </span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                </>
              )}
            </button>
          </form>

          {/* Quiet Footer Mode Switch */}
          <div className={`pt-5 border-t text-center text-sm font-sans ${isDark ? "border-white/[0.08] text-zinc-400" : "border-slate-200 text-slate-600"}`}>
            {mode === "login" ? (
              <>
                No account yet?{" "}
                <button
                  type="button"
                  onClick={() => {
                    setMode("signup");
                    setError("");
                    setSuccessMsg("");
                  }}
                  className={`font-medium underline underline-offset-4 transition-colors cursor-pointer ${
                    isDark
                      ? "text-zinc-100 hover:text-white decoration-white/30 hover:decoration-white"
                      : "text-slate-900 hover:text-[#2E65BF] decoration-slate-300 hover:decoration-[#2E65BF]"
                  }`}
                >
                  Request access
                </button>
              </>
            ) : (
              <>
                Already have an account?{" "}
                <button
                  type="button"
                  onClick={() => {
                    setMode("login");
                    setError("");
                    setSuccessMsg("");
                  }}
                  className={`font-medium underline underline-offset-4 transition-colors cursor-pointer ${
                    isDark
                      ? "text-zinc-100 hover:text-white decoration-white/30 hover:decoration-white"
                      : "text-slate-900 hover:text-[#2E65BF] decoration-slate-300 hover:decoration-[#2E65BF]"
                  }`}
                >
                  Sign in
                </button>
              </>
            )}
          </div>
        </div>

        {/* Empty balancing spacer so optical centering stays exact */}
        <div className="hidden lg:block h-4" aria-hidden="true" />
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
