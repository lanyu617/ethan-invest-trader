import { session } from '../../../../../../server/auth.mjs';
import { config, HttpError } from '../../../../../../server/config.mjs';
import { store } from '../../../../../../server/store.mjs';
import { latestResearch } from '@/server/research-api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return latestResearch(request, {
    identity: config, now: Date.now, rpc: store,
    disabled: process.env.RESEARCH_READ_DISABLED === '1',
    async authenticated(req) {
      try {
        await session({ headers: { cookie: req.headers.get('cookie') ?? '' } });
        return true;
      } catch (error) {
        if (error instanceof HttpError && error.status === 401) return false;
        throw error;
      }
    },
  });
}
