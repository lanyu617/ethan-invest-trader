import { config } from '../../../../../../../server/config.mjs';
import { store } from '../../../../../../../server/store.mjs';
import { publishResearchV2 } from '@/server/research-api-v2';
import { RESEARCH_PUBLIC_KEY } from '@/server/research-key';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(request: Request) {
  return publishResearchV2(request, {
    identity: config, now: Date.now, rpc: store,
    production: process.env.VERCEL_ENV === 'production',
    publicKey: RESEARCH_PUBLIC_KEY,
  });
}
