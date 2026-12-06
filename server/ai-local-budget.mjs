// Development-only counterpart to supabase/ai.sql. Called under store's disk lock.
export function localAiBudget(db, action, args, now = Date.now()) {
  db.aiUsage ??= [];
  const month = new Date(now + 8 * 3600000).toISOString().slice(0, 7);
  const rows = db.aiUsage;
  if (action === 'ai_status') {
    const current = rows.filter(r => r.month === month);
    const spent = current.reduce((n, r) => n + (r.charged ?? 0), 0);
    const reserved = current.reduce((n, r) => n + (r.charged === null ? r.reserved : 0), 0);
    return { month, spent, reserved, remaining: Math.max(0, 99000000 - spent - reserved), limit: 100000000,
      recent: [...rows].reverse().slice(0, 20).map(r => ({ id: r.id, at: r.at, status: r.status === 'pending' && Date.parse(r.at) < now - 300000 ? 'uncertain' : r.status, amount: r.charged ?? r.reserved })) };
  }
  if (action === 'ai_reserve') {
    if (![200000, 9000000].includes(args.amount)) throw Error('Invalid reservation');
    if (rows.some(r => r.id === args.request_id)) return { ok: false, reason: 'duplicate' };
    if (rows.some(r => r.status === 'pending' && Date.parse(r.at) > now - 300000)) return { ok: false, reason: 'busy' };
    if (rows.filter(r => r.month === month).reduce((n, r) => n + (r.charged ?? r.reserved), 0) + args.amount > 99000000) return { ok: false, reason: 'budget' };
    rows.push({ id: args.request_id, month, at: new Date(now).toISOString(), reserved: args.amount, charged: null, status: 'pending' });
    return { ok: true };
  }
  if (action === 'ai_settle') {
    const row = rows.find(r => r.id === args.request_id && ['pending', 'uncertain'].includes(r.status));
    if (!row) return false;
    if (!['complete', 'failed', 'uncertain'].includes(args.outcome) || !Number.isSafeInteger(args.amount) || args.amount < 0) throw Error('Invalid settlement');
    row.charged = args.outcome === 'uncertain' ? null : args.amount; row.status = args.outcome;
    row.usage = { inputTokens: args.counts?.inputTokens, outputTokens: args.counts?.outputTokens, searches: args.counts?.searches };
    return true;
  }
  throw Error('Unknown budget action');
}
