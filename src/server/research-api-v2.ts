import { decodeResearchSnapshotV2, parseResearchSnapshotV2, researchFreshV2, snapshotSlotV2, V2_SYMBOLS } from '../research-contract-v2';
import { type Publisher, type Reader, TOLERANCE_SECONDS, verifyPublication, respond, isRecord,
  fromApp, invalid, failure, unauthorized, unavailable } from './research-api';

const probe = Buffer.from('{"kind":"probe","schemaVersion":2}');

export async function publishResearchV2(request: Request, deps: Publisher) {
  try {
    const verified = await verifyPublication(request, deps, 2);
    if (verified instanceof Response) return verified;
    const { bytes, hash, now, nonce, timestamp, accountKey } = verified;
    let snapshot;
    try {
      snapshot = probe.equals(bytes) ? null : decodeResearchSnapshotV2(bytes);
      if (snapshot && Date.parse(snapshot.computedAtUtc) > now + TOLERANCE_SECONDS * 1000) return invalid();
    } catch {
      return invalid();
    }
    const envelope = { p_nonce: nonce, p_sent_at: Number(timestamp) };
    const result = snapshot
      ? await deps.rpc('research_publish_v2', { ...envelope, p_owner: accountKey, p_hash: hash, p_snapshot: snapshot })
      : await deps.rpc('research_probe_v2', envelope);
    if (!isRecord(result)) return unavailable();
    const { status } = result;
    const ack = { schemaVersion: 2, hash, nonce };
    if (status === 'expired') return unauthorized();
    if (status === 'replay' || status === 'conflict') return respond({ ...ack, error: status }, 409);
    if (!snapshot && status === 'ok') return respond({ ...ack, status });
    if (snapshot && (status === 'published' || status === 'historical' || status === 'duplicate')) {
      return respond({ ...ack, status, slot: snapshotSlotV2(snapshot),
        asOfTradingDay: snapshot.asOfTradingDay, revision: snapshot.revision });
    }
    return unavailable();
  } catch {
    return unavailable();
  }
}

export async function latestResearchV2(request: Request, deps: Reader) {
  try {
    if (request.method !== 'GET') return failure(405, '请求方法不正确。');
    if (deps.disabled) return unavailable();
    if (!await deps.authenticated(request)) return failure(401, '请登录。');
    const { origin, accountKey } = deps.identity();
    if (!origin || !fromApp(request, origin)) return failure(403, '请从应用页面查看。');
    const url = new URL(request.url);
    if (url.pathname !== '/api/research/v2/latest') return invalid();
    const query = url.searchParams;
    const symbol = query.get('symbol'), capital = query.get('capital'), days = query.get('window');
    if (query.size !== 3 || !V2_SYMBOLS.some(id => id === symbol) ||
      !capital || !/^(500|2000|10000)$/.test(capital) || !days || !/^(21|63|126|252)$/.test(days)) return invalid();
    const result = await deps.rpc('research_latest_v2', {
      p_owner: accountKey, p_symbol: symbol, p_capital: Number(capital), p_window: Number(days),
    });
    if (!isRecord(result)) return unavailable();
    if (result.snapshot === null) return respond({ status: 'empty', snapshot: null });
    const snapshot = parseResearchSnapshotV2(result.snapshot);
    if (snapshot.symbol !== symbol || snapshot.initialCash !== Number(capital) || snapshot.window !== Number(days) ||
        Date.parse(snapshot.computedAtUtc) > deps.now() + TOLERANCE_SECONDS * 1000) return unavailable();
    return respond({ status: researchFreshV2(snapshot, deps.now()) ? 'ready' : 'stale', snapshot });
  } catch {
    return unavailable();
  }
}
