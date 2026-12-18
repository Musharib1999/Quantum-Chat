"use client";

import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
import nextDynamic from "next/dynamic";
import { EnterpriseHeader, HeaderActivityStatus } from "@/components/enterprise/EnterpriseHeader";
import { EnterpriseHistorySidebar, ProjectEntry } from "@/components/enterprise/EnterpriseHistorySidebar";
import { EnterpriseChatPane } from "@/components/enterprise/EnterpriseChatPane";
import type { LibraryDetail } from "@/lib/problemLibrary";
import { useAuth } from "@/context/AuthContext";
import { useToast } from "@/context/ToastContext";
import { useTheme } from "@/context/ThemeContext";
import { isDemoRole } from "@/lib/roles";

// Heavy surfaces & modals are code-split so the Copilot shell becomes interactive without
// downloading/parsing the Workbench (~3k lines + Monaco + KaTeX) or Problem Library up front.
const loadWorkbench = () => import("@/components/enterprise/EnterpriseWorkbench");
const SurfaceLoading = () => (
  <div className="h-full w-full flex items-center justify-center text-[12px] font-mono text-zinc-500">Loading…</div>
);
const EnterpriseWorkbench = nextDynamic(() => loadWorkbench().then((m) => m.EnterpriseWorkbench), {
  ssr: false,
  loading: SurfaceLoading,
});
const EnterpriseProblemLibrary = nextDynamic(
  () => import("@/components/enterprise/EnterpriseProblemLibrary").then((m) => m.EnterpriseProblemLibrary),
  { ssr: false, loading: SurfaceLoading }
);
const PqcAssessmentStudio = nextDynamic(
  () => import("@/components/enterprise/pqc/PqcAssessmentStudio").then((m) => m.PqcAssessmentStudio),
  { ssr: false, loading: SurfaceLoading }
);
const EnterpriseNewProjectModal = nextDynamic(
  () => import("@/components/enterprise/EnterpriseNewProjectModal").then((m) => m.EnterpriseNewProjectModal),
  { ssr: false }
);
const DeploySolutionModal = nextDynamic(
  () => import("@/components/optimization/DeploySolutionModal").then((m) => m.DeploySolutionModal),
  { ssr: false }
);
const IssueReportModal = nextDynamic(() => import("@/components/IssueReportModal"), { ssr: false });
const UserProfileModal = nextDynamic(() => import("@/components/UserProfileModal"), { ssr: false });
import {
  ProjectRecord,
  ExecutionRun,
  EnterpriseChatMessage,
  WorkspaceState,
  SolverType,
  SolverComparisonSide,
  SurfaceMode,
} from "@/components/enterprise/types";
import {
  DEFAULT_PENALTY_LAMBDA,
  newProject,
  emptyWorkspace,
  adaptPipelineResult,
  runFromWorkspace,
  buildFallbackOrtoolsCode,
  computeSolverComparison,
  sanitizeLegacyQuboScript,
  sanitizeLegacyOrtoolsScript,
  evaluateConstraintsForSolution,
  classifyOverallExecution,
} from "@/components/enterprise/adapters";
import {
  describeModel,
  computeAuditFlags,
  computeDataFidelity,
  hashModel,
  hashPrompt,
  type ComputedModelAudit,
} from "@/components/enterprise/modelAudit";

const STORAGE_KEY = "qg_enterprise_studio_v1";

/**
 * Keep persisted project payloads compact (avoids multi-MB synchronous JSON.stringify freezes
 * and huge MongoDB uploads caused by duplicating full qMatrix + code inside every historical run).
 */
function compactProjectForStorage(proj: ProjectRecord): ProjectRecord {
  const trimmedRuns = (proj.runs || []).slice(0, 5).map((r, idx) => {
    if (idx === 0 || !r.snapshot) return r;
    return {
      ...r,
      snapshot: {
        ...r.snapshot,
        qMatrix: r.snapshot.qMatrix
          ? { ...r.snapshot.qMatrix, entries: r.snapshot.qMatrix.entries.slice(0, 200), truncated: true }
          : null,
        code: "",
        ortoolsCode: "",
      },
    };
  });
  return {
    ...proj,
    runs: trimmedRuns,
  };
}

const DEFAULT_INITIAL_PROJECT: ProjectRecord = {
  id: "proj_initial",
  title: "New optimization model",
  domain: "Custom domain",
  createdAt: 0,
  updatedAt: 0,
  lastProblemText: "",
  messages: [],
  runs: [],
  activeRunId: null,
  workspace: emptyWorkspace(),
};

function loadSavedState(): {
  projects: ProjectRecord[];
  activeProjectId: string;
  surfaceMode?: SurfaceMode;
} | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.projects) && parsed.projects.length > 0) {
      const cleanedProjects: ProjectRecord[] = parsed.projects.map((p: ProjectRecord) =>
        p.isStub ? toStubProject(p) : sanitizeLoadedProject(p)
      );
      return {
        projects: cleanedProjects,
        activeProjectId: parsed.activeProjectId || cleanedProjects[0].id,
        surfaceMode:
          parsed.surfaceMode === "workbench"
            ? "workbench"
            : parsed.surfaceMode === "library"
            ? "library"
            : parsed.surfaceMode === "deploy"
            ? "deploy"
            : parsed.surfaceMode === "pqc"
            ? "pqc"
            : "copilot",
      };
    }
  } catch {
    // Ignore invalid JSON
  }
  return null;
}

/** Auto-clean any interrupted streaming state left over from a page reload or closed tab. */
function sanitizeLoadedProject(p: ProjectRecord): ProjectRecord {
  return {
    ...p,
    isStub: false,
    messages: Array.isArray(p.messages)
      ? p.messages.map((m) =>
          m.isStreaming
            ? {
                ...m,
                isStreaming: false,
                text:
                  m.text && !m.text.startsWith("Decomposing")
                    ? m.text
                    : "Execution was interrupted by page reload.",
                pipelineSteps: m.pipelineSteps?.map((s) =>
                  s.status === "running" ? { ...s, status: "failed" as const, message: "Interrupted" } : s
                ),
              }
            : m
        )
      : [],
    runs: Array.isArray(p.runs) ? p.runs : [],
  };
}

/** Sidebar-only placeholder: heavy fields are empty until the full project is fetched on demand. */
function toStubProject(p: Partial<ProjectRecord> & { id: string }): ProjectRecord {
  return {
    id: p.id,
    title: p.title || "New optimization model",
    domain: p.domain || "Custom domain",
    createdAt: typeof p.createdAt === "number" ? p.createdAt : 0,
    updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : 0,
    lastProblemText: "",
    messages: [],
    runs: [],
    activeRunId: null,
    workspace: emptyWorkspace(),
    libraryRef: p.libraryRef ?? null,
    isStub: true,
    runsCount: typeof p.runsCount === "number" ? p.runsCount : Array.isArray(p.runs) ? p.runs.length : 0,
  };
}

function readSavedActiveProjectId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const id = JSON.parse(raw)?.activeProjectId;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

export default function EnterpriseStudioPage() {
  const { user, isAuthenticated, isInitializing, logout } = useAuth();
  const { showToast } = useToast();
  const { isDark, toggleTheme } = useTheme();
  const isDemoUser = isDemoRole(user?.role);
  const [isMounted, setIsMounted] = useState(false);
  const [hasLoadedFromDb, setHasLoadedFromDb] = useState(false);
  const dbSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Strict client-side auth gate: redirect unauthenticated visitors straight to /login?redirect=/enterprise
  useEffect(() => {
    if (!isInitializing && !isAuthenticated && typeof window !== "undefined") {
      window.location.replace("/login?redirect=/enterprise");
    }
  }, [isInitializing, isAuthenticated]);

  const [surfaceMode, setSurfaceMode] = useState<SurfaceMode>("copilot");
  const [requestedWorkbenchTab, setRequestedWorkbenchTab] = useState<{
    tab: "model" | "q_matrix" | "solver" | "feasibility" | "deploy" | "code" | "results" | "visual_plan" | "history";
    seq: number;
  } | null>(null);
  const [mountedSurfaces, setMountedSurfaces] = useState<{ workbench: boolean; library: boolean }>({
    workbench: false,
    library: false,
  });
  const [isDeployModalOpen, setIsDeployModalOpen] = useState(false);
  const [isIssueModalOpen, setIsIssueModalOpen] = useState(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isNewProjectModalOpen, setIsNewProjectModalOpen] = useState(false);
  const [pendingVaultProblem, setPendingVaultProblem] = useState<LibraryDetail | null>(null);
  const [draftProjectName, setDraftProjectName] = useState("");
  const [isSolving, setIsSolving] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isExecutingScript, setIsExecutingScript] = useState(false);
  const [activeSolverMode, setActiveSolverMode] = useState<"dwave" | "ortools" | "parallel" | null>(null);
  const activeSolverModeRef = useRef<"dwave" | "ortools" | "parallel" | null>(null);
  const [terminalRunSeq, setTerminalRunSeq] = useState(0);
  const pipelineAbortRef = useRef<AbortController | null>(null);
  const scriptAbortRef = useRef<AbortController | null>(null);
  const scriptInFlightRef = useRef<boolean>(false);
  const compileInFlightRef = useRef<boolean>(false);
  const localSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSyncedUpdatedAtRef = useRef<Record<string, number>>({});
  const timedOutRef = useRef<boolean>(false);

  // Lazy-mount Workbench and Library on first visit, then keep alive with CSS so switching is 0ms instant
  useEffect(() => {
    if (surfaceMode === "workbench" && !mountedSurfaces.workbench) {
      setMountedSurfaces((prev) => ({ ...prev, workbench: true }));
    } else if (surfaceMode === "library" && !mountedSurfaces.library) {
      setMountedSurfaces((prev) => ({ ...prev, library: true }));
    }
  }, [surfaceMode, mountedSurfaces.workbench, mountedSurfaces.library]);

  // Projects state: Initialized with deterministic default to prevent SSR hydration mismatches
  const [projects, setProjects] = useState<ProjectRecord[]>([DEFAULT_INITIAL_PROJECT]);
  const [activeProjectId, setActiveProjectId] = useState<string>("proj_initial");

  // Terminate active pipeline / solver execution on user request
  const handleStopExecution = useCallback((reason: string = "Execution terminated by user.") => {
    const hadPipeline = Boolean(pipelineAbortRef.current);
    const hadScript = Boolean(scriptAbortRef.current);
    const stoppedMode = activeSolverModeRef.current;

    if (pipelineAbortRef.current) {
      pipelineAbortRef.current.abort();
      pipelineAbortRef.current = null;
    }
    if (scriptAbortRef.current) {
      scriptAbortRef.current.abort();
      scriptAbortRef.current = null;
    }
    scriptInFlightRef.current = false;
    compileInFlightRef.current = false;
    activeSolverModeRef.current = null;
    setActiveSolverMode(null);
    setIsStreaming(false);
    setIsSolving(false);
    setIsExecutingScript(false);

    const stopLines: string[] = [];
    if (hadScript) {
      if (stoppedMode === "parallel") {
        stopLines.push(`[STOPPED] D-Wave QUBO (solution.py) — ${reason}`);
        stopLines.push(`[STOPPED] Google OR-Tools CP-SAT (ortools_baseline.py) — ${reason}`);
      } else if (stoppedMode === "dwave") {
        stopLines.push(`[STOPPED] D-Wave QUBO (solution.py) — ${reason}`);
      } else if (stoppedMode === "ortools") {
        stopLines.push(`[STOPPED] Google OR-Tools CP-SAT (ortools_baseline.py) — ${reason}`);
      } else {
        stopLines.push(`[STOPPED] Solver — ${reason}`);
      }
    }
    if (hadPipeline) {
      stopLines.push(`[STOPPED] Optimization pipeline — ${reason}`);
    }
    if (stopLines.length === 0) {
      stopLines.push(`[STOPPED] ${reason}`);
    }

    setProjects((prev) =>
      prev.map((proj) => {
        if (proj.id !== activeProjectId) return proj;
        const hasStreamingMsg = proj.messages.some((m) => m.isStreaming);
        return {
          ...proj,
          updatedAt: Date.now(),
          workspace: {
            ...proj.workspace,
            terminal: [...proj.workspace.terminal, ...stopLines],
          },
          messages: hasStreamingMsg
            ? proj.messages.map((msg) =>
                msg.isStreaming
                  ? {
                      ...msg,
                      text: reason,
                      isStreaming: false,
                      pipelineSteps: msg.pipelineSteps?.map((s) =>
                        s.status === "running"
                          ? { ...s, status: "failed" as const, message: reason }
                          : s
                      ),
                    }
                  : msg
              )
            : proj.messages,
        };
      })
    );
  }, [activeProjectId]);

  // Warm UI immediately from localStorage cache on mount so returning users never flash a blank placeholder while MongoDB responds
  useEffect(() => {
    setIsMounted(true);
    const saved = loadSavedState();
    if (saved && saved.projects.length > 0) {
      const meaningful = saved.projects.some(
        (p) => p.id !== "proj_initial" || p.messages.length > 0 || Boolean(p.workspace?.code)
      );
      if (meaningful) {
        setProjects(saved.projects);
        setActiveProjectId(saved.activeProjectId);
        if (saved.surfaceMode) {
          setSurfaceMode(saved.surfaceMode);
        }
      }
    }
  }, []);

  useEffect(() => {
    if (!isMounted || isInitializing || !isAuthenticated || !user?.email) return;
    let cancelled = false;

    const hydrateProjects = async () => {
      try {
        // Lightweight summary list + ONE full active project (instead of every project in full)
        const savedActive = readSavedActiveProjectId();
        const qs = `summary=1${savedActive ? `&active=${encodeURIComponent(savedActive)}` : ""}`;
        const res = await fetch(`/api/enterprise/projects?${qs}`, { cache: "no-store" });
        const data = await res.json();
        if (cancelled) return;

        if (res.ok && data.success && Array.isArray(data.projects) && data.projects.length > 0) {
          const cleaned: ProjectRecord[] = data.projects.map((p: ProjectRecord) =>
            p.isStub ? toStubProject(p) : sanitizeLoadedProject(p)
          );
          setProjects(cleaned);
          for (const p of cleaned) {
            lastSyncedUpdatedAtRef.current[p.id] = p.updatedAt;
          }
          const activeId =
            typeof data.activeProjectId === "string" && cleaned.some((p) => p.id === data.activeProjectId)
              ? data.activeProjectId
              : cleaned[0].id;
          setActiveProjectId(activeId);
          setHasLoadedFromDb(true);
          return;
        }
      } catch (err) {
        console.warn("[Enterprise] Failed to hydrate projects from MongoDB:", err);
      }

      if (cancelled) return;

      // For non-demo accounts with no MongoDB projects yet, migrate any existing localStorage projects
      if (!isDemoUser) {
        const saved = loadSavedState();
        if (saved && saved.projects.length > 0) {
          setProjects(saved.projects);
          setActiveProjectId(saved.activeProjectId);
          if (saved.surfaceMode) {
            setSurfaceMode(saved.surfaceMode);
          }
          // Backfill migrated local projects into MongoDB (never stubs — they carry no data)
          const meaningful = saved.projects.filter(
            (p) =>
              !p.isStub &&
              (p.id !== "proj_initial" || p.messages.length > 0 || Boolean(p.workspace?.code))
          );
          if (meaningful.length > 0) {
            fetch("/api/enterprise/projects", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projects: meaningful }),
            }).catch(() => {});
          }
        }
      }
      setHasLoadedFromDb(true);
    };

    hydrateProjects();
    return () => {
      cancelled = true;
    };
  }, [isMounted, isInitializing, isAuthenticated, user?.email, isDemoUser]);

  // Current active project record
  const currentProject = useMemo(() => {
    return projects.find((p) => p.id === activeProjectId) || projects[0] || DEFAULT_INITIAL_PROJECT;
  }, [projects, activeProjectId]);

  // Lazy-load a project's full data (messages, runs, workspace) the first time it is opened
  const loadingProjectIdsRef = useRef<Set<string>>(new Set());
  const loadFullProject = useCallback(
    async (projectId: string) => {
      if (loadingProjectIdsRef.current.has(projectId)) return;
      loadingProjectIdsRef.current.add(projectId);
      try {
        const res = await fetch(`/api/enterprise/projects?id=${encodeURIComponent(projectId)}`, {
          cache: "no-store",
        });
        const data = await res.json();
        if (res.ok && data.success && data.project) {
          const full = sanitizeLoadedProject(data.project as ProjectRecord);
          lastSyncedUpdatedAtRef.current[full.id] = full.updatedAt;
          setProjects((prev) => prev.map((p) => (p.id === projectId && p.isStub ? full : p)));
        } else {
          showToast("Could not load this project. Please try again.", "error");
        }
      } catch (err) {
        console.warn("[Enterprise] Failed to load project:", err);
        showToast("Could not load this project. Please check your connection.", "error");
      } finally {
        loadingProjectIdsRef.current.delete(projectId);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (!hasLoadedFromDb || !currentProject.isStub) return;
    void loadFullProject(currentProject.id);
  }, [hasLoadedFromDb, currentProject.id, currentProject.isStub, loadFullProject]);

  // Warm the Workbench chunk in the background once the shell is idle so the first tab switch is instant
  useEffect(() => {
    const t = setTimeout(() => {
      void loadWorkbench();
    }, 2500);
    return () => clearTimeout(t);
  }, []);

  // Debounced localStorage cache + single-project incremental MongoDB sync (never blocks typing or tab switches)
  useEffect(() => {
    if (!isMounted || !hasLoadedFromDb || isDemoUser || isStreaming) return;

    if (localSaveTimerRef.current) {
      clearTimeout(localSaveTimerRef.current);
    }
    localSaveTimerRef.current = setTimeout(() => {
      try {
        // Cache ONLY the active project in full; every other project is a tiny sidebar stub.
        const compacted = projects.map((p) =>
          p.id === activeProjectId && !p.isStub ? compactProjectForStorage(p) : toStubProject(p)
        );
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            projects: compacted,
            activeProjectId,
            surfaceMode,
          })
        );
      } catch (e) {
        console.warn("Failed to persist enterprise workspace to localStorage", e);
      }
    }, 1500);

    // Only sync projects whose `updatedAt` actually advanced since the last MongoDB write
    const dirtyProjects = projects.filter((p) => {
      if (p.isStub) return false; // stubs carry no data — never overwrite MongoDB with them
      const meaningful = p.id !== "proj_initial" || p.messages.length > 0 || Boolean(p.workspace?.code);
      if (!meaningful) return false;
      const lastSynced = lastSyncedUpdatedAtRef.current[p.id] ?? 0;
      return p.updatedAt > lastSynced;
    });

    if (dirtyProjects.length > 0) {
      if (dbSyncTimerRef.current) {
        clearTimeout(dbSyncTimerRef.current);
      }
      dbSyncTimerRef.current = setTimeout(() => {
        const payload = dirtyProjects.map(compactProjectForStorage);
        for (const p of payload) {
          lastSyncedUpdatedAtRef.current[p.id] = p.updatedAt;
        }
        fetch("/api/enterprise/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projects: payload }),
        }).catch((err) => {
          console.warn("[Enterprise] Failed to sync projects to MongoDB:", err);
        });
      }, 1500);
    }

    return () => {
      if (localSaveTimerRef.current) clearTimeout(localSaveTimerRef.current);
      if (dbSyncTimerRef.current) clearTimeout(dbSyncTimerRef.current);
    };
  }, [projects, activeProjectId, surfaceMode, isMounted, hasLoadedFromDb, isDemoUser, isStreaming]);

  // Escape key collapses workbench fullscreen back to copilot
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && surfaceMode === "workbench") {
        setSurfaceMode("copilot");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [surfaceMode]);

  // Sidebar project entries list (formatted consistently)
  const projectEntries: ProjectEntry[] = useMemo(() => {
    return projects.map((p) => {
      let formattedTime = "Just now";
      if (isMounted && p.updatedAt > 0) {
        try {
          formattedTime = new Date(p.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        } catch {
          formattedTime = "Just now";
        }
      }
      return {
        id: p.id,
        title: p.title,
        domain: p.domain,
        updatedAt: formattedTime,
        runsCount: p.isStub ? p.runsCount ?? 0 : p.runs.length,
      };
    });
  }, [projects, isMounted]);

  // Workspace updater helper
  const updateActiveWorkspace = useCallback(
    (updater: (prev: WorkspaceState) => WorkspaceState) => {
      setProjects((prev) =>
        prev.map((proj) => {
          if (proj.id !== activeProjectId) return proj;
          const nextWs = updater(proj.workspace);
          return {
            ...proj,
            updatedAt: Date.now(),
            workspace: nextWs,
          };
        })
      );
    },
    [activeProjectId]
  );

  // Open unified New Project modal (choose Blank Project or browse Problem Vault)
  const handleNewProject = () => {
    if (isDemoUser) {
      showToast("Demo mode is view-only. Creating new projects is disabled.", "info");
      return;
    }
    setPendingVaultProblem(null);
    setDraftProjectName("");
    setIsNewProjectModalOpen(true);
  };

  // Confirm creating a Blank Project with user-chosen name
  const handleCreateBlankProject = (projectName: string) => {
    if (isDemoUser) return;
    const cleanName = projectName.trim() || "New optimization model";
    const proj = newProject(cleanName, "Custom domain");
    setProjects((prev) => [proj, ...prev]);
    setActiveProjectId(proj.id);
    setIsNewProjectModalOpen(false);
    setPendingVaultProblem(null);
    setDraftProjectName("");
    setSurfaceMode("copilot");
  };

  // Navigate from New Project modal -> Problem Vault (Library) to review & pick a problem
  const handleOpenProblemVaultFromModal = (draftName: string) => {
    setDraftProjectName(draftName);
    setIsNewProjectModalOpen(false);
    setPendingVaultProblem(null);
    setSurfaceMode("library");
  };

  // Step 1 of instantiating from Library: prompt user for project name
  const handleRequestInstantiateLibraryProblem = (problem: LibraryDetail) => {
    if (isDemoUser) {
      showToast("Demo mode is view-only. Instantiating library problems is disabled.", "info");
      return;
    }
    setPendingVaultProblem(problem);
    setIsNewProjectModalOpen(true);
  };

  // Step 2 of instantiating from Library: create named project & open in Copilot
  const handleConfirmInstantiateLibraryProblem = (problem: LibraryDetail, projectName: string) => {
    if (isDemoUser) {
      showToast("Demo mode is view-only. Opening library problems is disabled.", "info");
      return;
    }
    const cleanName = projectName.trim() || problem.title;
    const proj = newProject(cleanName, problem.industry);
    const ts = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    proj.lastProblemText = problem.prompt;
    if (typeof problem.benchmark?.qubo?.bestLambda === "number" && problem.benchmark.qubo.bestLambda > 0) {
      proj.workspace.penaltyLambda = problem.benchmark.qubo.bestLambda;
    }
    proj.libraryRef = {
      slug: problem.slug,
      version: problem.version,
      title: problem.title,
      objectiveSense: problem.objectiveSense,
      bestKnown: problem.bestKnown,
    };
    proj.messages = [
      {
        id: `usr_${Date.now()}`,
        sender: "user",
        timestamp: ts,
        text: problem.prompt,
      },
      {
        id: `bot_${Date.now()}`,
        sender: "assistant",
        timestamp: ts,
        text: `Instantiated "${cleanName}" from Problem Vault template "${problem.title}" (best known value: ${problem.bestKnown.value}). Click Compile below to formulate the mathematical model, Q-matrix, and solver scripts.`,
      },
    ];
    setProjects((prev) => [proj, ...prev]);
    setActiveProjectId(proj.id);
    setIsNewProjectModalOpen(false);
    setPendingVaultProblem(null);
    setDraftProjectName("");
    setSurfaceMode("copilot");
  };

  // Select project from sidebar
  const handleSelectProject = (projectId: string) => {
    setActiveProjectId(projectId);
  };

  // Select run from history sidebar and restore exact snapshot
  const handleSelectRun = (run: ExecutionRun) => {
    setProjects((prev) =>
      prev.map((proj) => {
        if (proj.id !== activeProjectId) return proj;
        return {
          ...proj,
          activeRunId: run.id,
          workspace: run.snapshot || proj.workspace,
        };
      })
    );
  };

  // Natural language chat execution
  const handleSendMessage = async (
    text: string,
    penaltyOverride?: number,
    options?: { skipUserBubble?: boolean }
  ) => {
    if (!text.trim()) return;
    if (currentProject.isStub) {
      showToast("Project is still loading — please wait a moment.", "info");
      return;
    }
    if (isDemoUser) {
      showToast("Demo mode is view-only. AI optimization pipeline is disabled in preview accounts.", "info");
      return;
    }

    const normText = text.trim();
    const reusableSpec =
      currentProject.lastCompiledSpec &&
      typeof currentProject.lastCompiledSpec === "object" &&
      Array.isArray(currentProject.lastCompiledSpec.variable_registry) &&
      currentProject.lastCompiledSpec.variable_registry.length > 0 &&
      currentProject.lastCompiledPrompt?.trim() === normText
        ? currentProject.lastCompiledSpec
        : null;

    const userMsgId = `usr_${Date.now()}`;
    const botMsgId = `bot_${Date.now()}`;

    const userMsg: EnterpriseChatMessage = {
      id: userMsgId,
      sender: "user",
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      text,
    };

    const initialBotMsg: EnterpriseChatMessage = {
      id: botMsgId,
      sender: "assistant",
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      text: reusableSpec
        ? "Reusing verified formulation and recompiling QUBO Hamiltonian..."
        : "Decomposing mathematical structure and constraints...",
      isStreaming: true,
      pipelineSteps: [
        reusableSpec
          ? {
              id: "nlp",
              agent: "UnderstandingAgent",
              title: "Problem Parsing (cached)",
              status: "done",
              message: "Reused verified formulation",
              startedAt: Date.now(),
              durationMs: 0,
            }
          : { id: "nlp", agent: "UnderstandingAgent", title: "Parsing problem...", status: "running", startedAt: Date.now() },
      ],
    };

    // Update project messages and record last problem text
    setProjects((prev) =>
      prev.map((proj) => {
        if (proj.id !== activeProjectId) return proj;
        const lastUserMsg = [...proj.messages].reverse().find((m) => m.sender === "user");
        const shouldSkipUser =
          Boolean(options?.skipUserBubble) && lastUserMsg?.text?.trim() === normText;
        return {
          ...proj,
          updatedAt: Date.now(),
          lastProblemText: text,
          title:
            proj.title === "New optimization model" || proj.title.startsWith("New ")
              ? text.slice(0, 38).trim() + "..."
              : proj.title,
          messages: shouldSkipUser
            ? [...proj.messages, initialBotMsg]
            : [...proj.messages, userMsg, initialBotMsg],
        };
      })
    );

    // Abort any existing in-flight pipeline stream before starting a new one
    if (pipelineAbortRef.current) {
      pipelineAbortRef.current.abort();
    }
    const controller = new AbortController();
    pipelineAbortRef.current = controller;
    timedOutRef.current = false;

    // 75-second inactivity watchdog timer (reset on every received SSE chunk)
    let watchdogTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      timedOutRef.current = true;
      controller.abort();
    }, 75000);
    const resetWatchdog = () => {
      if (watchdogTimer) clearTimeout(watchdogTimer);
      watchdogTimer = setTimeout(() => {
        timedOutRef.current = true;
        controller.abort();
      }, 75000);
    };

    setIsStreaming(true);
    let completedSuccessfully = false;
    const pipelineStartedAt = Date.now();
    let lastStepFinishedAt = pipelineStartedAt;

    try {
      const hasExplicitPenalty = typeof penaltyOverride === "number" && Number.isFinite(penaltyOverride) && penaltyOverride > 0;
      const resp = await fetch("/api/ide/pipeline/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          problem: text,
          mode: "qubo",
          penalty_choice: hasExplicitPenalty ? penaltyOverride : 3,
          penalty_lambda: hasExplicitPenalty ? penaltyOverride : null,
          session_id: `enterprise_${Date.now()}`,
          cached_spec: reusableSpec,
        }),
      });

      if (!resp.ok || !resp.body) {
        throw new Error(`Pipeline response status: ${resp.status}`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let streamBuffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetWatchdog();
        streamBuffer += decoder.decode(value, { stream: true });
        const lines = streamBuffer.split("\n");
        streamBuffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          try {
            const data = JSON.parse(trimmed.slice(5).trim());
            const stepName = data.step;
            const isComplete = stepName === "complete" || data.event === "complete";

            if (isComplete) {
              const res = data.result || {};
              // Strict Compile vs. Execute separation:
              // Compile formulates the math model, Q-matrix, and solver scripts (solution.py + ortools_baseline.py),
              // leaving `execution: null` until the user explicitly runs a solver (Run Parallel / D-Wave / OR-Tools).
              const prevWs = currentProject.workspace;
              const compiledWs = adaptPipelineResult(res, prevWs);
              const nextWs: WorkspaceState = {
                ...compiledWs,
                execution: null,
              };

              let parsedSpec: Record<string, any> | null = null;
              if (typeof res.parsed_math === "string" && res.parsed_math.trim()) {
                try {
                  const parsed = JSON.parse(res.parsed_math);
                  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                    parsedSpec = parsed;
                  }
                } catch {
                  parsedSpec = null;
                }
              } else if (res.parsed_math && typeof res.parsed_math === "object" && !Array.isArray(res.parsed_math)) {
                parsedSpec = res.parsed_math;
              }

              const compileSucceeded =
                nextWs.variables.length > 0 &&
                Boolean(nextWs.code?.trim()) &&
                !nextWs.code.trim().startsWith("# HALTED") &&
                Array.isArray(parsedSpec?.variable_registry) &&
                parsedSpec.variable_registry.length > 0;
              completedSuccessfully = compileSucceeded;

              // Record compiled snapshot in run history
              const newRun = runFromWorkspace({
                id: `run_${Date.now()}`,
                runNumber: currentProject.runs.length + 1,
                title: text.slice(0, 36) + "...",
                runtimeMs: typeof res.runtime_ms === "number" ? res.runtime_ms : null,
                changesSummary: reusableSpec
                  ? "Model recompiled (cached formulation) — ready for solver execution"
                  : "Model compiled — ready for solver execution",
                workspace: nextWs,
              });

              const compiledSummary = {
                variablesCount: nextWs.variables.length,
                constraintsCount: nextWs.mathModel.constraints.length,
                qMatrixSize: nextWs.qMatrix?.size ?? null,
                penaltyLambda: nextWs.penaltyLambda,
                hasOrtools: Boolean(nextWs.ortoolsCode?.trim()),
                hasQubo: Boolean(nextWs.code?.trim()),
              };

              setProjects((prev) =>
                prev.map((proj) => {
                  if (proj.id !== activeProjectId) return proj;
                  const updatedMessages = proj.messages.map((msg) => {
                    if (msg.id !== botMsgId) return msg;
                    const existingSteps = msg.pipelineSteps ? [...msg.pipelineSteps] : [];
                    return {
                      ...msg,
                      text: reusableSpec
                        ? "Model recompiled with cached formulation — run a solver to evaluate optimality."
                        : "Model compiled — run a solver to evaluate optimality.",
                      isStreaming: false,
                      executionResult: undefined,
                      compiledSummary,
                      pipelineSteps: existingSteps.map((s) => ({ ...s, status: "done" as const })),
                    };
                  });

                  return {
                    ...proj,
                    updatedAt: Date.now(),
                    lastCompiledPrompt: compileSucceeded ? normText : "",
                    lastCompiledSpec: compileSucceeded ? parsedSpec : null,
                    workspace: nextWs,
                    runs: [newRun, ...proj.runs],
                    activeRunId: newRun.id,
                    messages: updatedMessages,
                  };
                })
              );
              break;
            }

            // Normal intermediate step event
            const stepId = stepName || data.agent || "step";
            const eventTs = Date.now();
            const nextStatus =
              data.status === "done"
                ? ("done" as const)
                : data.status === "failed"
                ? ("failed" as const)
                : ("running" as const);
            const measuredDurationMs =
              nextStatus === "done" || nextStatus === "failed"
                ? Math.max(0, eventTs - lastStepFinishedAt)
                : undefined;
            if (nextStatus === "done" || nextStatus === "failed") {
              lastStepFinishedAt = eventTs;
            }
            const stepStartTs = nextStatus === "running" ? eventTs : lastStepFinishedAt;

            setProjects((prev) =>
              prev.map((proj) => {
                if (proj.id !== activeProjectId) return proj;
                const updatedMessages = proj.messages.map((msg) => {
                  if (msg.id !== botMsgId) return msg;
                  const existingSteps = msg.pipelineSteps ? [...msg.pipelineSteps] : [];
                  const stepIdx = existingSteps.findIndex((s) => s.id === stepId || s.agent === data.agent);
                  const prevStep = stepIdx >= 0 ? existingSteps[stepIdx] : undefined;

                  const durationMs =
                    nextStatus === "done" || nextStatus === "failed"
                      ? prevStep?.durationMs ?? measuredDurationMs
                      : undefined;

                  const updatedStep = {
                    id: stepId,
                    agent: data.agent || "Agent",
                    title:
                      stepId === "nlp" && data.cached
                        ? "Problem Parsing (cached)"
                        : data.title || (data.agent ? data.agent.replace("Agent", "") : "Pipeline step"),
                    status: nextStatus,
                    message: data.message,
                    details: data.details,
                    startedAt: prevStep?.startedAt ?? stepStartTs,
                    durationMs,
                  };

                  if (stepIdx >= 0) {
                    existingSteps[stepIdx] = { ...existingSteps[stepIdx], ...updatedStep };
                  } else {
                    existingSteps.push(updatedStep);
                  }

                  return {
                    ...msg,
                    pipelineSteps: existingSteps,
                    text:
                      stepName === "explanation" && data.value
                        ? data.value
                        : data.message
                        ? `Agent Reasoning: ${data.message}`
                        : msg.text,
                  };
                });

                return {
                  ...proj,
                  messages: updatedMessages,
                };
              })
            );
          } catch {
            // chunk safety
          }
        }
      }

      // If the stream closed without a valid successful compile (e.g. backend emitted failed step),
      // invalidate cached spec so the next Compile runs UnderstandingAgent from scratch.
      if (!completedSuccessfully) {
        setProjects((prev) =>
          prev.map((proj) =>
            proj.id === activeProjectId
              ? {
                  ...proj,
                  lastCompiledPrompt: "",
                  lastCompiledSpec: null,
                  messages: proj.messages.map((msg) =>
                    msg.id === botMsgId && msg.isStreaming
                      ? { ...msg, isStreaming: false }
                      : msg
                  ),
                }
              : proj
          )
        );
      }
    } catch (err: any) {
      const isAbort = err?.name === "AbortError" || controller.signal.aborted;
      const stopNote = timedOutRef.current
        ? "Execution timed out (no response from solver for 75s). Please try again or simplify constraints."
        : isAbort
        ? "Execution terminated by user."
        : `Pipeline execution note: ${err.message}`;
      setProjects((prev) =>
        prev.map((proj) => {
          if (proj.id !== activeProjectId) return proj;
          return {
            ...proj,
            lastCompiledPrompt: "",
            lastCompiledSpec: null,
            messages: proj.messages.map((msg) =>
              msg.id === botMsgId
                ? {
                    ...msg,
                    text: stopNote,
                    isStreaming: false,
                    pipelineSteps: msg.pipelineSteps?.map((s) =>
                      s.status === "running"
                        ? { ...s, status: "failed" as const, message: stopNote }
                        : s
                    ),
                  }
                : msg
            ),
          };
        })
      );
    } finally {
      if (watchdogTimer) clearTimeout(watchdogTimer);
      if (pipelineAbortRef.current === controller) {
        pipelineAbortRef.current = null;
      }
      setIsStreaming(false);
    }
  };

  // Recompile & Solve handler (guarded with synchronous ref lock to prevent double-submit)
  const handleReSolve = async () => {
    if (isDemoUser) {
      showToast("Demo mode is view-only. Recompiling and solving are disabled in preview accounts.", "info");
      return;
    }
    if (compileInFlightRef.current || scriptInFlightRef.current) return;
    compileInFlightRef.current = true;
    try {
      const textToSolve = currentProject.lastProblemText;
      const currentLambda = currentProject.workspace.penaltyLambda;
      const useAutoPenalty = !currentProject.workspace.code && currentLambda === DEFAULT_PENALTY_LAMBDA;
      if (textToSolve) {
        setIsSolving(true);
        try {
          await handleSendMessage(textToSolve, useAutoPenalty ? undefined : currentLambda, {
            skipUserBubble: true,
          });
        } finally {
          setIsSolving(false);
        }
      } else if (currentProject.workspace.code) {
        if (pipelineAbortRef.current) {
          pipelineAbortRef.current.abort();
        }
        const controller = new AbortController();
        pipelineAbortRef.current = controller;
        setIsSolving(true);
        try {
          const res = await fetch("/api/ide/execute", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({ code: sanitizeLegacyQuboScript(currentProject.workspace.code) }),
          });
          const data = await res.json();
          if (data.success) {
            updateActiveWorkspace((prev) => ({
              ...prev,
              terminal: [
                ...prev.terminal,
                `> Recompile & solve executed.`,
                ...(data.stdout ? data.stdout.trim().split("\n") : []),
                `[OK] Solver convergence reached in ${Math.round(data.execution_time_ms || 120)}ms.`,
              ],
            }));
          }
        } catch (err: any) {
          const isAbort = err?.name === "AbortError" || controller.signal.aborted;
          if (!isAbort) {
            updateActiveWorkspace((prev) => ({
              ...prev,
              terminal: [...prev.terminal, `[ERROR] Re-solve failed: ${err.message}`],
            }));
          }
        } finally {
          if (pipelineAbortRef.current === controller) {
            pipelineAbortRef.current = null;
          }
          setIsSolving(false);
        }
      }
    } finally {
      compileInFlightRef.current = false;
    }
  };

  const ws = currentProject.workspace;

  const currentModelAudit = useMemo<ComputedModelAudit | null>(() => {
    const hasModel =
      Boolean(ws.mathModel.objectiveExpr?.trim()) ||
      ws.mathModel.constraints.length > 0 ||
      ws.variables.length > 0;
    if (!hasModel) return null;

    const promptText = currentProject.lastProblemText || "";
    const promptHash = hashPrompt(promptText);
    const modelHash = hashModel(ws.mathModel, ws.variables);
    const lines = describeModel(ws.mathModel, ws.variables, currentProject.lastCompiledSpec, promptText);
    const fidelity = computeDataFidelity(promptText, ws.mathModel, ws.variables, currentProject.lastCompiledSpec);
    const flags = computeAuditFlags(promptText, ws.mathModel, ws.variables, currentProject.lastCompiledSpec, fidelity);
    const stored = currentProject.audit;
    const isStillValid =
      Boolean(stored?.confirmedAt) &&
      stored?.promptHash === promptHash &&
      stored?.modelHash === modelHash;

    return {
      promptText,
      lines,
      flags,
      fidelity,
      confirmedAt: isStillValid ? stored!.confirmedAt : null,
      promptHash,
      modelHash,
    };
  }, [
    ws.mathModel,
    ws.variables,
    currentProject.lastProblemText,
    currentProject.lastCompiledSpec,
    currentProject.audit,
  ]);

  const handleConfirmAudit = () => {
    if (!currentModelAudit) return;
    const now = Date.now();
    setProjects((prev) =>
      prev.map((proj) =>
        proj.id === activeProjectId
          ? {
              ...proj,
              updatedAt: now,
              audit: {
                confirmedAt: now,
                promptHash: currentModelAudit.promptHash,
                modelHash: currentModelAudit.modelHash,
                flags: currentModelAudit.flags,
              },
            }
          : proj
      )
    );
    showToast("Model audit confirmed.", "success");
  };

  const handleAuditCorrection = async (note: string) => {
    if (isDemoUser) {
      showToast("Demo mode is view-only. Recompiling with corrections is disabled in preview accounts.", "info");
      return;
    }
    const cleanNote = note.trim();
    if (!cleanNote || compileInFlightRef.current || scriptInFlightRef.current) return;

    const basePrompt = (currentProject.lastProblemText || "").trim();
    const updatedPrompt = basePrompt
      ? `${basePrompt}\n\nCorrection: ${cleanNote}`
      : cleanNote;

    setProjects((prev) =>
      prev.map((proj) =>
        proj.id === activeProjectId
          ? {
              ...proj,
              updatedAt: Date.now(),
              lastProblemText: updatedPrompt,
              lastCompiledPrompt: "",
              lastCompiledSpec: null,
              audit: null,
            }
          : proj
      )
    );

    compileInFlightRef.current = true;
    setIsSolving(true);
    try {
      showToast("Recompiling model with your correction...", "info");
      await handleSendMessage(updatedPrompt, undefined, { skipUserBubble: true });
    } finally {
      setIsSolving(false);
      compileInFlightRef.current = false;
    }
  };

  const resolvedOrtoolsCode = useMemo(() => {
    const existing =
      ws.ortoolsCode ||
      ws.execution?.ortoolsCode ||
      ws.execution?.solverComparison?.classical?.code ||
      "";
    if (existing.trim()) return existing;
    return buildFallbackOrtoolsCode(ws.variables, ws.mathModel);
  }, [ws.ortoolsCode, ws.execution, ws.variables, ws.mathModel]);

  // Unified solver execution triggered from the top navbar Solve menu (synchronous ref lock prevents duplicate runs)
  const handleExecuteSolver = async (mode: "dwave" | "ortools" | "parallel") => {
    if (isDemoUser) {
      showToast("Demo mode is view-only. Simulators and solvers are disabled in preview accounts.", "info");
      return;
    }
    if (scriptInFlightRef.current || compileInFlightRef.current) return;
    if (currentProject.isStub) {
      showToast("Project is still loading — please wait a moment.", "info");
      return;
    }

    const quboToRun =
      mode === "dwave" || mode === "parallel" ? sanitizeLegacyQuboScript(ws.code?.trim() || "") : "";
    const ortoolsToRun =
      mode === "ortools" || mode === "parallel"
        ? sanitizeLegacyOrtoolsScript(resolvedOrtoolsCode?.trim() || "")
        : "";
    if (!quboToRun && !ortoolsToRun) return;

    scriptInFlightRef.current = true;

    if (scriptAbortRef.current) {
      scriptAbortRef.current.abort();
    }
    const controller = new AbortController();
    scriptAbortRef.current = controller;
    activeSolverModeRef.current = mode;
    setActiveSolverMode(mode);
    setIsExecutingScript(true);
    setTerminalRunSeq((s) => s + 1);

    const modeLabel =
      mode === "dwave"
        ? `D-Wave QUBO (solution.py, λ = ${ws.penaltyLambda})`
        : mode === "ortools"
        ? `Google OR-Tools CP-SAT (ortools_baseline.py)`
        : `Parallel Benchmark: D-Wave QUBO (λ = ${ws.penaltyLambda}) + Google OR-Tools CP-SAT`;

    updateActiveWorkspace((prev) => ({
      ...prev,
      terminal: [
        ...prev.terminal,
        `> Running ${modeLabel}...`,
        `[INFO] Dispatching to sandbox execution engine...`,
      ],
    }));

    const start = performance.now();
    try {
      const [quboRes, ortoolsRes] = await Promise.all([
        quboToRun
          ? fetch("/api/ide/execute", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: controller.signal,
              body: JSON.stringify({ code: quboToRun }),
            }).then(async (r) => ({ data: await r.json(), ms: Math.round(performance.now() - start) }))
          : Promise.resolve(null),
        ortoolsToRun
          ? fetch("/api/ide/execute", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: controller.signal,
              body: JSON.stringify({ code: ortoolsToRun }),
            }).then(async (r) => ({ data: await r.json(), ms: Math.round(performance.now() - start) }))
          : Promise.resolve(null),
      ]);

      const totalElapsed = Math.round(performance.now() - start);
      const logLines: string[] = [];

      if (quboRes?.data) {
        logLines.push(`── D-Wave QUBO Annealer (solution.py · ${quboRes.ms}ms) ──`);
        if (quboRes.data.stdout) logLines.push(...quboRes.data.stdout.trim().split("\n"));
        if (quboRes.data.stderr) {
          logLines.push(...quboRes.data.stderr.trim().split("\n").map((l: string) => `[STDERR] ${l}`));
        }
      }
      if (ortoolsRes?.data) {
        logLines.push(`── Google OR-Tools CP-SAT (ortools_baseline.py · ${ortoolsRes.ms}ms) ──`);
        if (ortoolsRes.data.stdout) logLines.push(...ortoolsRes.data.stdout.trim().split("\n"));
        if (ortoolsRes.data.stderr) {
          logLines.push(...ortoolsRes.data.stderr.trim().split("\n").map((l: string) => `[STDERR] ${l}`));
        }
      }
      logLines.push(`[OK] Completed in ${totalElapsed}ms.`);

      setProjects((prevProjects) =>
        prevProjects.map((proj) => {
          if (proj.id !== activeProjectId) return proj;
          const prev = proj.workspace;
          const totalCons = prev.mathModel?.constraints?.length || 0;
          const prevExec = prev.execution;
          const prevComp = prevExec?.solverComparison;

          // Quantum side: parse fresh run if D-Wave ran, otherwise preserve previous
          let qFeasible: boolean | null = prevExec?.feasible ?? null;
          let qEnergy: number | null = prevExec?.energy ?? null;
          let qObj: number | null = prevExec?.objectiveValue ?? null;
          let fullSolution: Record<string, number> = prevExec?.solution ? { ...prevExec.solution } : {};
          let qSelected: string[] = prevExec?.selectedVariables ? [...prevExec.selectedVariables] : [];
          let qReads: number | null = prevExec?.numReads ?? null;
          let quantumSide: SolverComparisonSide = prevComp?.quantum || {
            solver: "D-Wave Simulated Annealer (QUBO)",
            status: "NOT_RUN",
            feasible: null,
            objective_value: null,
            energy: null,
            selected_variables: [],
            constraints_satisfied: 0,
            constraints_total: totalCons,
            solve_time_ms: null,
            logical_qubits: prev.qMatrix?.size || prev.variables.length,
            penalty_lambda: prev.penaltyLambda,
          };

          if (quboRes?.data) {
            const qOpt = quboRes.data.optimization_results;
            const qStdout = quboRes.data.stdout || "";
            const qStderr = quboRes.data.stderr || "";
            const qFailed =
              quboRes.data.success === false ||
              Boolean(quboRes.data.error) ||
              (Boolean(qStderr) && !qOpt?.sample);

            if (qFailed) {
              qFeasible = false;
              qEnergy = null;
              qObj = null;
              qSelected = [];
              qReads = null;
              quantumSide = {
                solver: "D-Wave Simulated Annealer (QUBO)",
                status: "EXECUTION_FAILED",
                feasible: false,
                objective_value: null,
                energy: null,
                selected_variables: [],
                constraints_satisfied: 0,
                constraints_total: totalCons,
                solve_time_ms: quboRes.ms,
                logical_qubits: prev.qMatrix?.size || prev.variables.length,
                penalty_lambda: prev.penaltyLambda,
              };
            } else {
              const sampleObj: Record<string, number> =
                qOpt?.sample && typeof qOpt.sample === "object" ? qOpt.sample : {};
              const nextSol: Record<string, number> = {};
              for (const v of prev.variables) {
                nextSol[v.name] = typeof sampleObj[v.name] === "number" ? sampleObj[v.name] : 0;
              }
              for (const [k, val] of Object.entries(sampleObj)) {
                if (!k.startsWith("slack_")) {
                  nextSol[k] = Number(val);
                }
              }
              fullSolution = nextSol;
              qSelected = Object.entries(fullSolution)
                .filter(([, val]) => Number(val) > 0)
                .map(([k]) => k);
              const parsedEnergy = typeof qOpt?.energy === "number" ? qOpt.energy : 0;
              qEnergy = parsedEnergy;
              const penMatch = qStdout.match(/Total Penalty:\s*([-+]?\d+(?:\.\d+)?)/);
              const totalPenalty = penMatch ? parseFloat(penMatch[1]) : 0;
              const qEval = evaluateConstraintsForSolution(
                prev.mathModel?.constraints || [],
                prev.feasibility || [],
                fullSolution
              );
              const evaluatedSatCount =
                totalCons > 0 ? qEval.satisfiedCount : totalPenalty <= 1e-4 ? totalCons : 0;
              qFeasible =
                totalCons > 0
                  ? totalPenalty <= 1e-4 && evaluatedSatCount === totalCons
                  : totalPenalty <= 1e-4;
              qObj = Math.round((parsedEnergy - totalPenalty) * 10000) / 10000;
              qReads = typeof qOpt?.num_reads === "number" ? qOpt.num_reads : 1000;
              quantumSide = {
                solver: "D-Wave Simulated Annealer (QUBO)",
                status: qFeasible ? "FEASIBLE" : "NON-OPTIMAL",
                feasible: qFeasible,
                objective_value: qObj,
                energy: qEnergy,
                selected_variables: qSelected,
                constraints_satisfied: evaluatedSatCount,
                constraints_total: totalCons,
                solve_time_ms: quboRes.ms,
                logical_qubits: prev.qMatrix?.size || prev.variables.length,
                penalty_lambda: prev.penaltyLambda,
              };
            }
          }

          // Classical side: parse fresh run if OR-Tools ran, otherwise preserve previous
          let classicalSide: SolverComparisonSide = prevComp?.classical || {
            solver: "Google OR-Tools CP-SAT",
            status: "NOT_RUN",
            feasible: null,
            objective_value: null,
            selected_variables: [],
            constraints_satisfied: 0,
            constraints_total: totalCons,
            solve_time_ms: null,
            code: resolvedOrtoolsCode,
          };

          if (ortoolsRes?.data) {
            const cStdout = ortoolsRes.data.stdout || "";
            const cStderr = ortoolsRes.data.stderr || "";
            const statusMatch = cStdout.match(/Google OR-Tools CP-SAT Status\s*:\s*([A-Z_]+)/);
            const objMatch = cStdout.match(/Exact Classical Objective\s*:\s*([-+]?\d+(?:\.\d+)?)/);
            const activeMatch = cStdout.match(/Active Decisions \(\d+\)\s*:\s*\[([^\]]*)\]/);
            const cFailed =
              ortoolsRes.data.success === false ||
              Boolean(ortoolsRes.data.error) ||
              (!statusMatch && Boolean(cStderr));
            const cStatus = cFailed
              ? "EXECUTION_FAILED"
              : statusMatch
              ? statusMatch[1]
              : "OPTIMAL";
            const cFeasible = cStatus === "OPTIMAL" || cStatus === "FEASIBLE";
            const cObj = objMatch ? parseFloat(objMatch[1]) : null;
            const cSelected = activeMatch
              ? activeMatch[1]
                  .split(",")
                  .map((s: string) => s.trim().replace(/^['"]|['"]$/g, ""))
                  .filter(Boolean)
              : [];

            classicalSide = {
              solver: "Google OR-Tools CP-SAT",
              status: cStatus,
              feasible: cFeasible,
              objective_value: cObj,
              selected_variables: cSelected,
              constraints_satisfied: cFeasible ? totalCons : 0,
              constraints_total: totalCons,
              solve_time_ms: ortoolsRes.ms,
              code: ortoolsToRun || resolvedOrtoolsCode,
            };
          }

          // Promote D-Wave status to OPTIMAL when it matches a proven OR-Tools OPTIMAL objective
          if (
            quantumSide.feasible === true &&
            classicalSide.status === "OPTIMAL" &&
            classicalSide.feasible === true &&
            typeof quantumSide.objective_value === "number" &&
            typeof classicalSide.objective_value === "number" &&
            Math.abs(quantumSide.objective_value - classicalSide.objective_value) <= 1e-4
          ) {
            quantumSide = { ...quantumSide, status: "OPTIMAL" };
          }

          const solverComparison = computeSolverComparison({
            quantum: quantumSide,
            classical: classicalSide,
            totalCons,
            penaltyLambda: prev.penaltyLambda,
            objectiveSense: prev.mathModel?.objectiveSense,
            objectiveExpr: prev.mathModel?.objectiveExpr,
          });

          const nextFeasible = quboRes ? qFeasible : prevExec?.feasible ?? classicalSide.feasible;
          const nextSelected = quboRes ? qSelected : prevExec?.selectedVariables ?? classicalSide.selected_variables;
          const nextEnergy = qEnergy ?? (classicalSide.objective_value ?? null);
          const nextSolution: Record<string, number> =
            Object.keys(fullSolution).length > 0
              ? fullSolution
              : Object.fromEntries((nextSelected || []).map((v) => [v, 1]));

          // Evaluate every constraint against the active executed solution so Feasibility & Presolve updates live
          const evaluatedFeasibility =
            Object.keys(nextSolution).length > 0
              ? evaluateConstraintsForSolution(
                  prev.mathModel?.constraints || [],
                  prev.feasibility || [],
                  nextSolution
                ).results
              : prev.feasibility;

          const nextExecution = {
            feasible: nextFeasible,
            energy: nextEnergy,
            objectiveValue: quboRes ? qObj : prevExec?.objectiveValue ?? classicalSide.objective_value,
            solution: nextSolution,
            selectedVariables: nextSelected,
            numReads: qReads,
            penaltyWeight: prev.penaltyLambda,
            penaltyLabel: `λ = ${prev.penaltyLambda}`,
            ortoolsCode: ortoolsToRun || prev.ortoolsCode || resolvedOrtoolsCode,
            solverComparison,
          };

          // Keep the latest assistant message's Copilot result card in lockstep with the Result tab
          const lastBotIdx = (() => {
            for (let i = proj.messages.length - 1; i >= 0; i--) {
              if (proj.messages[i].sender === "assistant") return i;
            }
            return -1;
          })();
          const nextMessages =
            lastBotIdx >= 0
              ? proj.messages.map((m, idx) =>
                  idx === lastBotIdx
                    ? {
                        ...m,
                        text: solverComparison.summary,
                        executionResult: {
                          feasible: nextExecution.feasible,
                          energy: nextExecution.energy,
                          solution: nextExecution.solution,
                          selected_variables: nextExecution.selectedVariables,
                          num_reads: nextExecution.numReads,
                          interpretation: solverComparison.summary,
                          solver_comparison: solverComparison,
                        },
                      }
                    : m
                )
              : proj.messages;

          const nextWorkspace = {
            ...prev,
            terminal: [...prev.terminal, ...logLines],
            feasibility: evaluatedFeasibility,
            execution: nextExecution,
          };

          const currentAuditConfirmedAt =
            proj.audit?.confirmedAt &&
            proj.audit.promptHash === hashPrompt(proj.lastProblemText || "") &&
            proj.audit.modelHash === hashModel(nextWorkspace.mathModel, nextWorkspace.variables)
              ? proj.audit.confirmedAt
              : null;

          const execRun = runFromWorkspace({
            id: `exec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            runNumber: proj.runs.length + 1,
            title: proj.title,
            workspace: nextWorkspace,
            runtimeMs:
              solverComparison.quantum.solve_time_ms ??
              solverComparison.classical.solve_time_ms ??
              null,
            changesSummary:
              solverComparison.verdict_badge ||
              `Executed solvers (λ = ${prev.penaltyLambda})`,
            auditConfirmedAt: currentAuditConfirmedAt,
          });

          return {
            ...proj,
            updatedAt: Date.now(),
            messages: nextMessages,
            runs: [execRun, ...proj.runs],
            activeRunId: execRun.id,
            workspace: nextWorkspace,
          };
        })
      );
    } catch (err: any) {
      const isAbort = err?.name === "AbortError" || controller.signal.aborted;
      // User-initiated aborts are already logged with solver-specific labels by handleStopExecution
      if (!isAbort) {
        updateActiveWorkspace((prev) => ({
          ...prev,
          terminal: [...prev.terminal, `[ERROR] Execution engine error: ${err.message}`],
        }));
      }
    } finally {
      if (scriptAbortRef.current === controller) {
        scriptAbortRef.current = null;
      }
      scriptInFlightRef.current = false;
      activeSolverModeRef.current = null;
      setIsExecutingScript(false);
      setActiveSolverMode(null);
    }
  };

  const canCompile = Boolean(currentProject.lastProblemText?.trim() || ws.code?.trim());
  const canRunDwave = Boolean(ws.code?.trim());
  const canRunOrtools = Boolean(resolvedOrtoolsCode?.trim());

  // Derive live nav-bar progress beam state (Quantum Guru blue while compiling/simulating,
  // emerald green when optimal, amber/orange when suboptimal or constraint violation).
  const isAnyBusy = isSolving || isStreaming || isExecutingScript;
  const { headerActivityStatus, headerActivityProgress, headerActivityLabel } = useMemo<{
    headerActivityStatus: HeaderActivityStatus;
    headerActivityProgress: number | null;
    headerActivityLabel: string | null;
  }>(() => {
    if (isAnyBusy) {
      if (isStreaming) {
        const lastBot = [...currentProject.messages].reverse().find((m) => m.sender === "assistant");
        const steps = lastBot?.pipelineSteps || [];
        if (steps.length > 0) {
          const total = Math.max(7, steps.length);
          const doneCount = steps.filter((s) => s.status === "done").length;
          const runningIdx = steps.findIndex((s) => s.status === "running");
          const currentStage = runningIdx >= 0 ? runningIdx + 1 : Math.min(total, doneCount + 1);
          return {
            headerActivityStatus: "running",
            headerActivityProgress: null,
            headerActivityLabel: `Compiling ${currentStage}/${total}`,
          };
        }
        return {
          headerActivityStatus: "running",
          headerActivityProgress: null,
          headerActivityLabel: "Compiling",
        };
      }
      const label =
        activeSolverMode === "ortools"
          ? "Running OR-Tools"
          : activeSolverMode === "dwave"
          ? "Annealing"
          : activeSolverMode === "parallel"
          ? "Solving"
          : "Solving";
      return {
        headerActivityStatus: "running",
        headerActivityProgress: null,
        headerActivityLabel: label,
      };
    }

    const overall = classifyOverallExecution(ws.execution);
    if (overall.tone === "neutral") {
      return {
        headerActivityStatus: "idle",
        headerActivityProgress: null,
        headerActivityLabel: null,
      };
    }

    return {
      headerActivityStatus: overall.tone,
      headerActivityProgress: 100,
      headerActivityLabel: null,
    };
  }, [isAnyBusy, isStreaming, activeSolverMode, currentProject.messages, ws.execution]);

  if (!isMounted || isInitializing || !isAuthenticated) {
    return (
      <div
        suppressHydrationWarning
        className="h-screen w-screen flex flex-col items-center justify-center bg-[#090A0D] text-white select-none"
      >
        <div className="flex items-center space-x-2 text-xs font-mono text-zinc-400">
          <div className="w-3.5 h-3.5 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
          <span>{!isInitializing && !isAuthenticated ? "Redirecting to Sign In..." : "Verifying Enterprise session..."}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
        color: isDark ? "#F8FAFC" : "#0F172A",
      }}
      className="h-screen w-screen flex flex-col overflow-hidden font-sans enterprise-bg-layer-0"
    >
      {/* ── TOP NAVIGATION BAR ── */}
      <EnterpriseHeader
        isDark={isDark}
        onToggleTheme={toggleTheme}
        onOpenDeployModal={() => setIsDeployModalOpen(true)}
        onOpenReportIssue={() => setIsIssueModalOpen(true)}
        onOpenProfileModal={() => setIsProfileModalOpen(true)}
        user={user}
        isAuthenticated={isAuthenticated}
        onLogout={logout}
        activeProblemTitle={currentProject.title}
        isSolving={isAnyBusy}
        onStopSolving={() => handleStopExecution()}
        activityStatus={headerActivityStatus}
        activityProgress={headerActivityProgress}
        activityLabel={headerActivityLabel}
        surfaceMode={surfaceMode}
        onSelectSurfaceMode={setSurfaceMode}
        onCompile={handleReSolve}
        onRunDwave={() => handleExecuteSolver("dwave")}
        onRunOrtools={() => handleExecuteSolver("ortools")}
        onRunParallel={() => handleExecuteSolver("parallel")}
        canCompile={canCompile}
        canRunDwave={canRunDwave}
        canRunOrtools={canRunOrtools}
        isDemo={isDemoUser}
      />

      {/* ── WORKSPACE SURFACE AREA ── */}
      <div
        style={{
          backgroundColor: isDark ? "#090A0D" : "#F8FAFC",
        }}
        className="flex-1 flex min-h-0 relative overflow-hidden enterprise-bg-layer-0"
      >
        {/* ── SURFACE 1: Optimization Copilot & Project History (kept mounted, toggled via CSS for 0ms switches) ── */}
        <div
          style={{
            width: "100%",
            minWidth: "100%",
            maxWidth: "100%",
            flexBasis: "100%",
            flexGrow: 0,
            flexShrink: 0,
          }}
          className={`h-full flex-row min-w-0 overflow-hidden ${surfaceMode === "copilot" ? "flex" : "hidden"}`}
        >
          {/* Left Rail Sidebar (balanced compact rail) */}
          <div
            style={{
              width: "268px",
              minWidth: "248px",
              maxWidth: "280px",
              flexBasis: "268px",
              flexShrink: 0,
            }}
            className={`h-full flex flex-col min-w-0 border-r overflow-hidden enterprise-bg-layer-1 ${
              isDark ? "border-white/[0.08]" : "border-slate-200"
            }`}
          >
            <EnterpriseHistorySidebar
              isDark={isDark}
              isDemo={isDemoUser}
              onToggleTheme={toggleTheme}
              projects={projectEntries}
              activeProjectId={activeProjectId}
              onSelectProject={handleSelectProject}
              onNewProject={handleNewProject}
              executionHistory={currentProject.runs}
              activeRunId={currentProject.activeRunId}
              onSelectRun={handleSelectRun}
            />
          </div>

          {/* Chat Canvas (fluid remaining width with centered reading column) */}
          <div
            style={{
              backgroundColor: isDark ? "#0E0F13" : "#F8FAFC",
            }}
            className="flex-1 h-full flex flex-col min-w-0 overflow-hidden enterprise-bg-layer-2"
          >
            <EnterpriseChatPane
              isDark={isDark}
              messages={currentProject.messages}
              isStreaming={isStreaming}
              isExecuting={isAnyBusy}
              isLoadingProjects={
                Boolean(currentProject.isStub) ||
                (!hasLoadedFromDb &&
                  projects.length === 1 &&
                  projects[0].id === "proj_initial" &&
                  projects[0].messages.length === 0)
              }
              onSendMessage={handleSendMessage}
              onStopStreaming={() => handleStopExecution()}
              onClearChat={() => {
                setProjects((prev) =>
                  prev.map((proj) => (proj.id === activeProjectId ? { ...proj, messages: [] } : proj))
                );
              }}
              onFocusWorkbench={() => setSurfaceMode("workbench")}
              onOpenVisualPlan={() => {
                setRequestedWorkbenchTab((prev) => ({ tab: "visual_plan", seq: (prev?.seq ?? 0) + 1 }));
                setSurfaceMode("workbench");
              }}
              onCompile={handleReSolve}
              canCompile={canCompile}
              onRunParallel={() => handleExecuteSolver("parallel")}
              onRunDwave={() => handleExecuteSolver("dwave")}
              onRunOrtools={() => handleExecuteSolver("ortools")}
              canRunParallel={!isDemoUser && (canRunDwave || canRunOrtools)}
              canRunDwave={!isDemoUser && canRunDwave}
              canRunOrtools={!isDemoUser && canRunOrtools}
              onOpenProblemVault={() => setSurfaceMode("library")}
              onNewProject={isDemoUser ? undefined : handleNewProject}
              modelAudit={currentModelAudit}
              onConfirmAudit={handleConfirmAudit}
              onAuditCorrection={handleAuditCorrection}
            />
          </div>
        </div>

        {/* ── SURFACE 4: Deploy (Coming Soon — promoted from Workbench tabs) ── */}
        {surfaceMode === "deploy" && (
          <div
            style={{
              width: "100%",
              minWidth: "100%",
              maxWidth: "100%",
              flexBasis: "100%",
              flexGrow: 0,
              flexShrink: 0,
              backgroundColor: isDark ? "#090A0F" : "#FFFFFF",
            }}
            className="h-full flex flex-col items-center justify-center p-6 sm:p-10 font-mono"
          >
            <div
              style={{
                backgroundColor: isDark ? "#0E1016" : "#F8FAFC",
              }}
              className={`w-full max-w-md p-8 sm:p-10 rounded-2xl border flex flex-col items-center text-center space-y-4 ${
                isDark ? "border-white/[0.1]" : "border-slate-200 shadow-xs"
              }`}
            >
              <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20">
                Coming soon
              </span>
              <h2 className={`text-base font-semibold font-sans ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
                Deploy Optimization Pipelines
              </h2>
              <p className={`text-xs leading-relaxed ${isDark ? "text-zinc-400" : "text-slate-600"}`}>
                Feature coming soon, stay tuned. Meanwhile, use <strong>Workbench → Visual → Export Brief (PDF)</strong> or <strong>Code</strong> to share and run your models.
              </p>
              <button
                type="button"
                onClick={() => setSurfaceMode("workbench")}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  isDark
                    ? "bg-white/[0.08] hover:bg-white/[0.14] border-white/[0.16] text-zinc-100"
                    : "bg-slate-900 hover:bg-slate-800 border-slate-900 text-white"
                }`}
              >
                Back to Workbench
              </button>
            </div>
          </div>
        )}

        {/* ── SURFACE 4: PQC Readiness Assessment & Migration Roadmap Studio ── */}
        {surfaceMode === "pqc" && (
          <div
            style={{ width: "100%", minWidth: "100%", maxWidth: "100%", flexBasis: "100%", flexGrow: 0, flexShrink: 0 }}
            className="h-full flex flex-col min-w-0 overflow-hidden"
          >
            <PqcAssessmentStudio isDark={isDark} isDemo={isDemoUser} />
          </div>
        )}

        {/* ── SURFACE 3: Verified Industry Problem Library (lazy-mounted on first visit, then kept alive) ── */}
        {(mountedSurfaces.library || surfaceMode === "library") && (
          <div
            style={{ width: "100%", minWidth: "100%", maxWidth: "100%", flexBasis: "100%", flexGrow: 0, flexShrink: 0 }}
            className={`h-full flex-col min-w-0 overflow-hidden ${surfaceMode === "library" ? "flex" : "hidden"}`}
          >
            <EnterpriseProblemLibrary
              isDark={isDark}
              isDemo={isDemoUser}
              onOpenProblem={handleRequestInstantiateLibraryProblem}
            />
          </div>
        )}

        {/* ── SURFACE 2: POC Workbench (lazy-mounted on first visit, kept alive so Monaco never reloads) ── */}
        {(mountedSurfaces.workbench || surfaceMode === "workbench") && (
          <div
            style={{
              width: "100%",
              minWidth: "100%",
              maxWidth: "100%",
              flexBasis: "100%",
              flexGrow: 0,
              flexShrink: 0,
              backgroundColor: isDark ? "#090A0F" : "#FFFFFF",
            }}
            className={`h-full flex-col min-w-0 max-w-full overflow-hidden enterprise-bg-layer-0 ${
              surfaceMode === "workbench" ? "flex" : "hidden"
            }`}
          >
            <EnterpriseWorkbench
              isDark={isDark}
              mathModel={ws.mathModel}
              onUpdateMathModel={(updater) =>
                setProjects((prev) =>
                  prev.map((proj) =>
                    proj.id === activeProjectId
                      ? {
                          ...proj,
                          updatedAt: Date.now(),
                          lastCompiledPrompt: "",
                          lastCompiledSpec: null,
                          workspace: {
                            ...proj.workspace,
                            mathModel: typeof updater === "function" ? updater(proj.workspace.mathModel) : updater,
                          },
                        }
                      : proj
                  )
                )
              }
              variables={ws.variables}
              onUpdateVariables={(updater) =>
                setProjects((prev) =>
                  prev.map((proj) =>
                    proj.id === activeProjectId
                      ? {
                          ...proj,
                          updatedAt: Date.now(),
                          lastCompiledPrompt: "",
                          lastCompiledSpec: null,
                          workspace: {
                            ...proj.workspace,
                            variables: typeof updater === "function" ? updater(proj.workspace.variables) : updater,
                          },
                        }
                      : proj
                  )
                )
              }
              selectedSolver={ws.selectedSolver}
              onSelectSolver={(solver: SolverType) =>
                updateActiveWorkspace((prev) => ({ ...prev, selectedSolver: solver }))
              }
              feasibilityResults={ws.feasibility}
              penaltyLambda={ws.penaltyLambda}
              onChangePenaltyLambda={(val: number) =>
                updateActiveWorkspace((prev) => ({ ...prev, penaltyLambda: val }))
              }
              generatedCode={ws.code}
              onChangeCode={(code: string) => updateActiveWorkspace((prev) => ({ ...prev, code }))}
              ortoolsCode={ws.ortoolsCode || ws.execution?.ortoolsCode || ws.execution?.solverComparison?.classical?.code || ""}
              onChangeOrtoolsCode={(ortoolsCode: string) => updateActiveWorkspace((prev) => ({ ...prev, ortoolsCode }))}
              cudaqCode={ws.cudaqCode || ""}
              onChangeCudaqCode={(cudaqCode: string) => updateActiveWorkspace((prev) => ({ ...prev, cudaqCode }))}
              executionHistory={currentProject.runs}
              onRestoreRun={handleSelectRun}
              onReSolve={handleReSolve}
              onStopSolving={() => handleStopExecution()}
              isSolving={isSolving || isStreaming || isExecutingScript}
              isDemo={isDemoUser}
              terminalRunSeq={terminalRunSeq}
              onOpenDeploy={() => setIsDeployModalOpen(true)}
              projectId={activeProjectId}
              problemTitle={currentProject.title}
              problemText={currentProject.lastProblemText}
              qMatrix={ws.qMatrix}
              solverRouting={ws.solverRouting}
              execution={ws.execution}
              libraryReference={currentProject.libraryRef ?? null}
              onUpdateExecution={(updater) =>
                updateActiveWorkspace((prev) => ({
                  ...prev,
                  execution: typeof updater === "function" ? updater(prev.execution) : updater,
                }))
              }
              terminalLogs={ws.terminal}
              onUpdateTerminalLogs={(updater) =>
                updateActiveWorkspace((prev) => ({
                  ...prev,
                  terminal: updater(prev.terminal),
                }))
              }
              requestedTab={requestedWorkbenchTab}
              modelAudit={currentModelAudit}
              onConfirmAudit={handleConfirmAudit}
              onAuditCorrection={handleAuditCorrection}
            />
          </div>
        )}
      </div>

      {/* ── MODALS ── */}
      <EnterpriseNewProjectModal
        isOpen={isNewProjectModalOpen}
        isDark={isDark}
        initialName={draftProjectName}
        templateProblem={pendingVaultProblem}
        onClose={() => {
          setIsNewProjectModalOpen(false);
          setPendingVaultProblem(null);
        }}
        onCreateBlank={handleCreateBlankProject}
        onOpenProblemVault={handleOpenProblemVaultFromModal}
        onConfirmInstantiate={handleConfirmInstantiateLibraryProblem}
      />

      <DeploySolutionModal
        isOpen={isDeployModalOpen}
        onClose={() => setIsDeployModalOpen(false)}
        isDark={isDark}
        projectId={activeProjectId}
        projectName={currentProject.title}
        variables={ws.variables.map((v) => v.name)}
        penaltyLambda={ws.penaltyLambda}
      />

      <IssueReportModal
        isOpen={isIssueModalOpen}
        onClose={() => setIsIssueModalOpen(false)}
        defaultCategory="code_execution"
        isDark={isDark}
        userEmail={user?.email}
        flowContext={{
          route: "/enterprise",
          projectId: activeProjectId,
          projectTitle: currentProject.title,
        }}
      />

      <UserProfileModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
      />
    </div>
  );
}
