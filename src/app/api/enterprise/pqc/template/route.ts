import { NextRequest, NextResponse } from 'next/server';
import { getBackendUrl } from '@/lib/backend';
import { gatewayAuth } from '@/lib/gatewayAuth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const authRes = await gatewayAuth(req, { allowedRoles: ['enterprise', 'admin', 'demo_enterprise'], allowDemo: true });
    if (!authRes.ok) return authRes.response;

    const resp = await fetch(`${getBackendUrl()}/v3/enterprise/pqc/template`, {
      method: 'GET',
      headers: { ...authRes.headers },
    });
    const data = await resp.json();
    return NextResponse.json(data, { status: resp.status });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'PQC template fetch failed' }, { status: 500 });
  }
}
