import { createHash, timingSafeEqual } from 'node:crypto';
import { brokerMarket } from './broker-market';
import { store } from '../../server/store.mjs';
import type { Market } from '../portfolio';

const slots = new Set(['morning', 'afternoon', 'evening']);
interface Dependencies {
  secret: () => string | undefined;
  readDatabase: () => Promise<unknown>;
  fetchMarket: () => Promise<Market>;
  now: () => Date;
  log: (report: CheckReport) => void;
}
interface CheckReport {
  event: 'scheduled-service-check'; slot: string; checkedAt: string; ok: boolean;
  database: { ok: boolean };
  market: { ok: boolean; priceUSD?: number; quoteAt?: string; historicalPoints?: number };
}
function authorized(request: Request, secret: string | undefined) {
  if (!secret || secret.length < 32) return false;
  const provided = request.headers.get('authorization') ?? '';
  return timingSafeEqual(createHash('sha256').update(provided).digest(), createHash('sha256').update(`Bearer ${secret}`).digest());
}
function response(data: unknown, status: number) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store, private', 'Vercel-CDN-Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export function createScheduledCheck(dependencies: Dependencies) {
  return async (request: Request, slot: string) => {
    if (!authorized(request, dependencies.secret())) return response({ error: 'Unauthorized' }, 401);
    if (!slots.has(slot)) return response({ error: 'Unknown schedule' }, 404);
    // Both checks run independently: a quote outage must not prevent a database query.
    const [database, quote] = await Promise.allSettled([dependencies.readDatabase(), dependencies.fetchMarket()]);
    const saved = database.status === 'fulfilled' ? database.value as { state?: unknown; version?: unknown } | null : null;
    const databaseOk = !!saved && typeof saved.version === 'number' && Number.isSafeInteger(saved.version) && saved.version >= 0 && saved.state != null;
    const marketOk = quote.status === 'fulfilled' && Number.isFinite(quote.value.price) && quote.value.price > 0 && Number.isFinite(Date.parse(quote.value.at));
    const report: CheckReport = {
      event: 'scheduled-service-check', slot, checkedAt: dependencies.now().toISOString(), ok: databaseOk && marketOk,
      database: { ok: databaseOk },
      market: marketOk && quote.status === 'fulfilled' ? { ok: true, priceUSD: quote.value.price, quoteAt: quote.value.at, historicalPoints: quote.value.marks.length } : { ok: false },
    };
    // Never log the portfolio, notes, cookies, environment variables or upstream error bodies.
    dependencies.log(report);
    return response(report, report.ok ? 200 : 503);
  };
}

export const scheduledCheck = createScheduledCheck({
  secret: () => process.env.CRON_SECRET,
  readDatabase: async () => {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Cloud database not configured');
    return store('state_get');
  },
  fetchMarket: async () => (await brokerMarket()).market({ symbol:'TQQQ', force:true }),
  now: () => new Date(),
  log: report => console.info(JSON.stringify(report)),
});
