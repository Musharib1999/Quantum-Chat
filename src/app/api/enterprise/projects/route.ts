import { NextRequest, NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import EnterpriseProject from '@/models/EnterpriseProject';
import { resolveSession } from '@/lib/auth';
import { canAccessEnterprise, isDemoRole } from '@/lib/roles';

export const dynamic = 'force-dynamic';

function toMs(ms: unknown, fallback: unknown): number {
  if (typeof ms === 'number') return ms;
  const t = fallback ? new Date(fallback as any).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

function toFullProject(doc: any) {
  return {
    id: doc.projectId,
    title: doc.title || 'New optimization model',
    domain: doc.domain || 'Custom domain',
    createdAt: toMs(doc.createdAtMs, doc.createdAt),
    updatedAt: toMs(doc.updatedAtMs, doc.updatedAt),
    lastProblemText: doc.lastProblemText || '',
    messages: Array.isArray(doc.messages) ? doc.messages : [],
    runs: Array.isArray(doc.runs) ? doc.runs : [],
    activeRunId: doc.activeRunId ?? null,
    workspace: doc.workspace || {},
    libraryRef: doc.libraryRef ?? null,
  };
}

/** Sidebar-only metadata. Heavy fields (messages, runs, workspace) are fetched on demand via ?id=. */
function toStubProject(s: any) {
  return {
    id: s.projectId,
    title: s.title || 'New optimization model',
    domain: s.domain || 'Custom domain',
    createdAt: toMs(s.createdAtMs, s.createdAt),
    updatedAt: toMs(s.updatedAtMs, s.updatedAt),
    libraryRef: s.libraryRef ?? null,
    runsCount: typeof s.runsCount === 'number' ? s.runsCount : 0,
    isStub: true,
  };
}

/**
 * GET /api/enterprise/projects
 * Returns all Enterprise Optimization Studio projects persisted in MongoDB for the authenticated user.
 * Allowed for: enterprise, admin, demo_enterprise (read-only).
 */
export async function GET(req: NextRequest) {
  try {
    const identity = await resolveSession(req);
    if (!identity) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized — please sign in.' },
        { status: 401 }
      );
    }

    if (!canAccessEnterprise(identity.role)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden — Enterprise access required.' },
        { status: 403 }
      );
    }

    await dbConnect();
    const params = new URL(req.url).searchParams;
    const readOnly = isDemoRole(identity.role);

    // ── Mode 1: single full project (lazy-loaded when user opens it from the sidebar) ──
    const singleId = params.get('id');
    if (singleId) {
      const doc = await EnterpriseProject.findOne({ projectId: singleId, userEmail: identity.email }).lean();
      if (!doc) {
        return NextResponse.json({ success: false, error: 'Project not found.' }, { status: 404 });
      }
      return NextResponse.json({ success: true, readOnly, project: toFullProject(doc) });
    }

    // ── Mode 2: lightweight summaries for every project + ONE full active project ──
    if (params.get('summary') === '1') {
      const summaries: any[] = await EnterpriseProject.aggregate([
        { $match: { userEmail: identity.email } },
        { $sort: { updatedAtMs: -1 } },
        {
          $project: {
            projectId: 1,
            title: 1,
            domain: 1,
            createdAtMs: 1,
            updatedAtMs: 1,
            createdAt: 1,
            updatedAt: 1,
            libraryRef: 1,
            runsCount: { $size: { $ifNull: ['$runs', []] } },
          },
        },
      ]);

      if (summaries.length === 0) {
        return NextResponse.json({ success: true, readOnly, projects: [], activeProjectId: null });
      }

      const requestedActive = params.get('active');
      const activeId =
        requestedActive && summaries.some((s) => s.projectId === requestedActive)
          ? requestedActive
          : summaries[0].projectId;

      const activeDoc = await EnterpriseProject.findOne({ projectId: activeId, userEmail: identity.email }).lean();

      const projects = summaries.map((s) =>
        s.projectId === activeId && activeDoc ? toFullProject(activeDoc) : toStubProject(s)
      );

      return NextResponse.json({ success: true, readOnly, projects, activeProjectId: activeId });
    }

    // ── Mode 3 (legacy): every project in full ──
    const docs = await EnterpriseProject.find({ userEmail: identity.email })
      .sort({ updatedAtMs: -1 })
      .lean();

    return NextResponse.json({
      success: true,
      readOnly,
      projects: (docs || []).map(toFullProject),
    });
  } catch (error: any) {
    console.error('[GET /api/enterprise/projects] Error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to fetch enterprise projects' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/enterprise/projects
 * Upserts one or more Enterprise projects in MongoDB for the authenticated user.
 * Blocked for demo_enterprise (read-only) and non-enterprise roles.
 */
export async function POST(req: NextRequest) {
  try {
    const identity = await resolveSession(req);
    if (!identity) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized — please sign in.' },
        { status: 401 }
      );
    }

    if (!canAccessEnterprise(identity.role)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden — Enterprise access required.' },
        { status: 403 }
      );
    }

    if (isDemoRole(identity.role)) {
      return NextResponse.json(
        {
          success: false,
          code: 'DEMO_READ_ONLY',
          error: 'Demo accounts are view-only and cannot modify saved projects.',
        },
        { status: 403 }
      );
    }

    await dbConnect();
    const body = await req.json();
    const items: any[] = Array.isArray(body.projects)
      ? body.projects
      : body.project
      ? [body.project]
      : body.id
      ? [body]
      : [];

    if (items.length === 0) {
      return NextResponse.json(
        { success: false, error: 'No project payload provided.' },
        { status: 400 }
      );
    }

    const savedIds: string[] = [];
    for (const proj of items) {
      const projectId = String(proj.id || proj.projectId || '').trim();
      if (!projectId) continue;
      // Never let a sidebar-only stub overwrite the full stored project with empty data
      if (proj.isStub === true) continue;

      const now = Date.now();
      await EnterpriseProject.findOneAndUpdate(
        { projectId, userEmail: identity.email },
        {
          projectId,
          userEmail: identity.email,
          title: proj.title || 'New optimization model',
          domain: proj.domain || 'Custom domain',
          createdAtMs: typeof proj.createdAt === 'number' && proj.createdAt > 0 ? proj.createdAt : now,
          updatedAtMs: typeof proj.updatedAt === 'number' && proj.updatedAt > 0 ? proj.updatedAt : now,
          lastProblemText: proj.lastProblemText || '',
          messages: Array.isArray(proj.messages) ? proj.messages : [],
          runs: Array.isArray(proj.runs) ? proj.runs : [],
          activeRunId: proj.activeRunId ?? null,
          workspace: proj.workspace || {},
          libraryRef: proj.libraryRef ?? null,
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
      savedIds.push(projectId);
    }

    return NextResponse.json({ success: true, savedIds });
  } catch (error: any) {
    console.error('[POST /api/enterprise/projects] Error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to save enterprise project' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/enterprise/projects?projectId=...
 * Deletes a single Enterprise project belonging to the authenticated user.
 * Blocked for demo_enterprise (read-only) and non-enterprise roles.
 */
export async function DELETE(req: NextRequest) {
  try {
    const identity = await resolveSession(req);
    if (!identity) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized — please sign in.' },
        { status: 401 }
      );
    }

    if (!canAccessEnterprise(identity.role)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden — Enterprise access required.' },
        { status: 403 }
      );
    }

    if (isDemoRole(identity.role)) {
      return NextResponse.json(
        {
          success: false,
          code: 'DEMO_READ_ONLY',
          error: 'Demo accounts are view-only and cannot delete saved projects.',
        },
        { status: 403 }
      );
    }

    const projectId = new URL(req.url).searchParams.get('projectId');
    if (!projectId) {
      return NextResponse.json(
        { success: false, error: 'projectId is required.' },
        { status: 400 }
      );
    }

    await dbConnect();
    await EnterpriseProject.deleteOne({ projectId, userEmail: identity.email });

    return NextResponse.json({ success: true, deletedId: projectId });
  } catch (error: any) {
    console.error('[DELETE /api/enterprise/projects] Error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to delete enterprise project' },
      { status: 500 }
    );
  }
}
