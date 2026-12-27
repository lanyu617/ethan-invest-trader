import { createHash, createPublicKey, verify } from 'node:crypto';
import { parseResearchSnapshot, researchFresh, type ResearchSnapshot } from '../research-contract';

const ORIGIN = 'https://ethaninvesttrader.vercel.app';

const MAX_BYTES = 256 * 1024;
export const TOLERANCE_SECONDS = 180;
type Action = 'research_probe_v1' | 'research_publish_v1' | 'research_latest_v1' |
  'research_probe_v2' | 'research_publish_v2' | 'research_latest_v2';
type Service = {
  now: () => number;
  identity: () => { origin?: string; accountKey: string };
  rpc: (action: Action, params: object) => Promise<unknown>;
};
export type Publisher = Service & { production: boolean; publicKey: string };
export type Reader = Service & { disabled: boolean; authenticated: (request: Request) => Promise<boolean> };

export function respond(body: object, status = 200) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'private, no-store', 'Vercel-CDN-Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
    'Vary': 'Cookie, Origin, Sec-Fetch-Site',
  } });
}
export const failure = (status: number, error: string) => respond({ error }, status);
export const unavailable = () => failure(503, '研究服务暂不可用。');
export const unauthorized = () => failure(401, '请求认证失败。');
export const invalid = () => failure(400, '研究摘要格式不正确。');
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

// Hash the received octets, never a parsed and re-serialized JSON value.
async function readBody(request: Request) {
  const declared = request.headers.get('content-length');
  if (declared !== null && !/^\d+$/.test(declared)) return invalid();
  if (Number(declared) > MAX_BYTES) return failure(413, '摘要过大。');
  const reader = request.body?.getReader();
  if (!reader) return invalid();
  const bytes = Buffer.alloc(MAX_BYTES);
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_BYTES - length) {
        void reader.cancel().catch(() => {});
        return failure(413, '摘要过大。');
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
  } catch {
    return invalid();
  } finally {
    reader.releaseLock();
  }
  if (!length || (declared !== null && length !== Number(declared))) return invalid();
  return bytes.subarray(0, length);
}

export async function verifyPublication(request: Request, deps: Publisher, version: 1 | 2) {
  const TARGET = ORIGIN + '/api/internal/research/v' + version + '/snapshots';
  try {
    if (request.method !== 'POST') return failure(405, '请求方法不正确。');
    const h = request.headers;
    const { accountKey, origin } = deps.identity();
    if (!deps.production || origin !== ORIGIN || request.url !== TARGET ||
        (h.has('host') && h.get('host') !== new URL(TARGET).host) ||
        h.has('cookie') || h.has('authorization') || h.has('origin') || h.has('sec-fetch-site')) {
      return failure(403, '仅允许指定的服务来源。');
    }
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h.get('content-type') ?? '') ||
        h.has('content-encoding')) return failure(415, '仅接受未压缩的 JSON。');

    const timestamp = h.get('x-research-timestamp') ?? '';
    const nonce = h.get('x-research-nonce') ?? '';
    const signature = h.get('x-research-signature') ?? '';
    const now = deps.now();
    if (!/^\d{10}$/.test(timestamp) || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > TOLERANCE_SECONDS ||
        !/^[a-f0-9]{32}$/.test(nonce) || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return unauthorized();
    const signatureBytes = Buffer.from(signature, 'base64url');
    if (signatureBytes.toString('base64url') !== signature) return unauthorized();
    if (!deps.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')) return unavailable();
    const key = createPublicKey(deps.publicKey);
    if (key.asymmetricKeyType !== 'ed25519') return unavailable();
    const bytes = await readBody(request);
    if (bytes instanceof Response) return bytes;
    const hash = createHash('sha256').update(bytes).digest('hex');
    const message = ['invest-research-v' + version, 'POST', TARGET, timestamp, nonce, hash].join('\n');
    if (!verify(null, Buffer.from(message), key, signatureBytes)) return unauthorized();

    return { bytes, hash, now, nonce, timestamp, accountKey };
  } catch {
    return unavailable();
  }
}

export async function publishResearch(request: Request, deps: Publisher) {
  try {
    const envelopeData = await verifyPublication(request, deps, 1);
    if (envelopeData instanceof Response) return envelopeData;
    const { bytes, hash, now, nonce, timestamp, accountKey } = envelopeData;
    let snapshot: ResearchSnapshot | null;
    try {
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
      const probe = isRecord(value) && value.kind === 'probe' &&
        value.schemaVersion === 1 && Object.keys(value).length === 2;
      snapshot = probe ? null : parseResearchSnapshot(value);
      if (snapshot && Date.parse(snapshot.computedAtUtc) > now + TOLERANCE_SECONDS * 1000) return invalid();
    } catch {
      return invalid();
    }
    const envelope = { p_nonce: nonce, p_sent_at: Number(timestamp) };
    const result = snapshot
      ? await deps.rpc('research_publish_v1', { ...envelope, p_owner: accountKey, p_hash: hash, p_snapshot: snapshot })
      : await deps.rpc('research_probe_v1', envelope);
    if (!isRecord(result)) return unavailable();
    const status = result.status;
    if (status === 'expired') return unauthorized();
    if (status === 'replay' || status === 'conflict') return failure(409, status);
    if (!snapshot && status === 'ok') return respond({ status });
    if (snapshot && (status === 'published' || status === 'duplicate' || status === 'historical')) {
      return respond({ status, hash });
    }
    return unavailable();
  } catch {
    return unavailable();
  }
}

// A same-origin browser GET normally omits Origin. Fetch metadata or a
// same-origin referrer can supply the missing signal. Reject conflicting ones.
export function fromApp(request: Request, origin: string) {
  const url = new URL(request.url);
  const site = request.headers.get('sec-fetch-site');
  const source = request.headers.get('origin');
  const referrer = request.headers.get('referer');
  if (url.origin !== origin || (site !== null && site !== 'same-origin') ||
      (source !== null && source !== origin)) return false;
  if (referrer !== null && URL.parse(referrer)?.origin !== origin) return false;
  return Boolean(site || source || referrer);
}

export async function latestResearch(request: Request, deps: Reader) {
  try {
    if (request.method !== 'GET') return failure(405, '请求方法不正确。');
    if (deps.disabled) return unavailable();
    if (!await deps.authenticated(request)) return failure(401, '请登录。');
    const { accountKey, origin } = deps.identity();
    if (!origin || !fromApp(request, origin)) return failure(403, '请从应用页面查看。');
    const match = /^\?window=(21|63|126|252)$/.exec(new URL(request.url).search);
    if (!match) return failure(400, '请选择支持的研究窗口。');
    const days = Number(match[1]);
    const result = await deps.rpc('research_latest_v1', { p_owner: accountKey, p_window: days });
    if (!isRecord(result)) return unavailable();
    if (result.snapshot === null) return respond({ status: 'empty', snapshot: null });
    const snapshot = parseResearchSnapshot(result.snapshot);
    if (snapshot.window !== days) return unavailable();
    return respond({ status: researchFresh(snapshot, deps.now()) ? 'ready' : 'stale', snapshot });
  } catch {
    return unavailable();
  }
}
