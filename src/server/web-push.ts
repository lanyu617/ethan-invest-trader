import { createECDH, createHmac, ECDH } from 'node:crypto';
import https from 'node:https';
import { generateRequestDetails, type PushSubscription } from 'web-push';
import { session } from '../../server/auth.mjs';
import { config, HttpError } from '../../server/config.mjs';
import { store } from '../../server/store.mjs';
import { body, endpoint, sameOrigin } from './http';

const curve = 'prime256v1';
function vapidDetails() {
  const secret = process.env.APP_SESSION_SECRET;
  if (!secret || secret.length < 64) throw new HttpError(503, '推送服务尚未配置。');
  const key = createECDH(curve);
  // Keep the signing key stable across deployments. Retry the rare scalar outside the P-256 group.
  for (let i = 0; i < 8; i++) {
    const bytes = createHmac('sha256', secret).update('ethan-trader/web-push/vapid/p256/v1/' + i).digest();
    try { key.setPrivateKey(bytes); } catch { continue; }
    return {
      subject: 'https://ethaninvesttrader.vercel.app',
      publicKey: key.getPublicKey().toString('base64url'),
      privateKey: bytes.toString('base64url'),
    };
  }
  throw new HttpError(503, '推送密钥不可用。');
}

function trustedTarget(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > 2048) return false;
  let url: URL;
  try { url = new URL(input); } catch { return false; }
  // Require canonical HTTPS with no port, userinfo, fragment or path normalization.
  if (url.protocol !== 'https:' || url.port || input !== url.origin + url.pathname + url.search) return false;
  if (/^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname)) {
    return url.pathname === '/w/' && /^\?token=(?:[a-zA-Z0-9_+=\/-]|%[0-9a-fA-F]{2})+$/.test(url.search);
  }
  if (url.search) return false;
  switch (url.hostname) {
    case 'web.push.apple.com': return /^\/[a-zA-Z0-9_-]+={0,2}$/.test(url.pathname);
    case 'fcm.googleapis.com': return /^\/(?:fcm\/send|wp)\/[a-zA-Z0-9_:-]+$/.test(url.pathname);
    case 'updates.push.services.mozilla.com': return /^\/wpush\/v[12]\/[a-zA-Z0-9_-]+={0,2}$/.test(url.pathname);
    default: return false;
  }
}

function validKey(input: unknown, size: number): input is string {
  if (typeof input !== 'string' || input.length !== Math.ceil(size * 4 / 3)) return false;
  const bytes = Buffer.from(input, 'base64url');
  return bytes.length === size && bytes.toString('base64url') === input;
}

function parseSubscription(input: unknown): PushSubscription | null {
  const sub = input as Partial<PushSubscription> | null;
  if (!sub || !trustedTarget(sub.endpoint) || !validKey(sub.keys?.auth, 16) || !validKey(sub.keys.p256dh, 65)) return null;
  const point = Buffer.from(sub.keys.p256dh, 'base64url');
  if (point[0] !== 4) return null;
  try { ECDH.convertKey(point, curve); } catch { return null; }
  const { endpoint, expirationTime, keys: { auth, p256dh } } = sub;
  if (expirationTime != null && (!Number.isFinite(expirationTime) || expirationTime <= 0)) return null;
  return { endpoint, expirationTime, keys: { auth, p256dh } };
}

type MarketMessage = { title: string; body: string; tag: string };
export async function sendMarketPush(subscription: PushSubscription, message: MarketMessage): Promise<'sent' | 'expired' | 'failed'> {
  try {
    const sub = parseSubscription(subscription);
    if (!sub) return 'failed';
    if (sub.expirationTime != null && sub.expirationTime <= Date.now()) return 'expired';
    const { title, body, tag } = message;
    const details = generateRequestDetails(sub, JSON.stringify({ title, body, tag }), {
      TTL: 600, vapidDetails: vapidDetails(),
    });
    // Bound the entire request, including DNS and TLS. Never follow redirects or log push URLs.
    const status = await new Promise<number>((resolve, reject) => {
      const req = https.request(details.endpoint, {
        method: details.method, headers: details.headers, signal: AbortSignal.timeout(6000),
      }, response => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      req.once('error', reject);
      req.end(details.body);
    });
    if (status === 404 || status === 410) return 'expired';
    return status >= 200 && status < 300 ? 'sent' : 'failed';
  } catch { return 'failed'; }
}

export const pushEndpoint = endpoint(async (request, headers) => {
  await session({ headers: { cookie: request.headers.get('cookie') || '' } });
  const { accountKey: owner, origin } = config();
  const save = (op: 'ready' | 'check' | 'subscribe' | 'remove', target = '', details: PushSubscription | Record<string, never> = {}) =>
    store('push', { op, owner, target, details });
  if (request.method === 'GET') {
    // Same-origin GET often omits Origin, unlike writes.
    const source = request.headers.get('origin'), site = request.headers.get('sec-fetch-site');
    if ((source !== null && source !== origin) || (site && site !== 'same-origin' && site !== 'none')) {
      throw new HttpError(403, '请从应用页面操作。');
    }
    const configured = await save('ready').catch(() => false);
    return { publicKey: vapidDetails().publicKey, configured: configured === true };
  }
  if (request.method !== 'POST' && request.method !== 'DELETE') {
    headers.set('Allow', 'GET, POST, DELETE');
    throw new HttpError(405, '不支持此操作。');
  }
  sameOrigin(request);
  const data = await body(request, 4096) as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 1) throw new HttpError(400, '推送请求无效。');
  if (request.method === 'DELETE') {
    if (!trustedTarget(data.endpoint)) throw new HttpError(400, '推送地址无效。');
    await save('remove', data.endpoint);
  } else if ('check' in data) {
    if (!trustedTarget(data.check)) throw new HttpError(400, '推送地址无效。');
    return { subscribed: await save('check', data.check) === true };
  } else {
    const sub = parseSubscription(data.subscription);
    if (!sub || (sub.expirationTime != null && sub.expirationTime <= Date.now())) throw new HttpError(400, '推送订阅无效。');
    if (await save('subscribe', sub.endpoint, sub) !== true) throw new HttpError(503, '未能保存推送订阅。');
  }
  return { ok: true };
});
