import { body } from '@/server/http';
import { cloudSchwab } from '@/server/schwab';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(request: Request) {
  let status = 401;
  try {
    const data = await body(request, 128) as { ticket?: unknown };
    if (typeof data?.ticket === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.ticket))
      status = await cloudSchwab().run(data.ticket).catch(() => 503);
  } catch { /* No broker details in scheduler responses. */ }
  return Response.json({ ok: status === 200 }, { status, headers: { 'Cache-Control': 'no-store, private' } });
}
