import { config } from '../../../../../../../server/config.mjs';
import { store } from '../../../../../../../server/store.mjs';
import { publishResearch } from '@/server/research-api';
import { RESEARCH_PUBLIC_KEY } from '@/server/research-key';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(request: Request) {
  return publishResearch(request, {
    identity: config, now: Date.now, rpc: store,
    production: process.env.VERCEL_ENV === 'production',
    publicKey: RESEARCH_PUBLIC_KEY,
  });
}
