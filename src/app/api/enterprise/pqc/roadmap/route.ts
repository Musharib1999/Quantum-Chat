import { NextRequest, NextResponse } from 'next/server';
import { getBackendUrl } from '@/lib/backend';
import { gatewayAuth } from '@/lib/gatewayAuth';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const authRes = await gatewayAuth(req, { allowedRoles: ['enterprise', 'admin'] });
    if (!authRes.ok) return authRes.response;

    const payload = await req.json();
    const resp = await fetch(`${getBackendUrl()}/v3/enterprise/pqc/roadmap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authRes.headers },
      body: JSON.stringify(payload),
    });
    const data = await resp.json();
    return NextResponse.json(data, { status: resp.status });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'PQC roadmap optimization failed' }, { status: 500 });
  }
}
