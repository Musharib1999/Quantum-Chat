import { NextRequest, NextResponse } from 'next/server';
import { getBackendUrl } from '@/lib/backend';
import { gatewayAuth } from '@/lib/gatewayAuth';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const authRes = await gatewayAuth(req, { allowedRoles: ['enterprise', 'admin', 'demo_enterprise'], allowDemo: true });
    if (!authRes.ok) return authRes.response;

    const payload = await req.json();
    const resp = await fetch(`${getBackendUrl()}/v3/enterprise/roster/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authRes.headers },
      body: JSON.stringify(payload),
    });
    const data = await resp.json();
    return NextResponse.json(data, { status: resp.status });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Roster export failed' }, { status: 500 });
  }
}
