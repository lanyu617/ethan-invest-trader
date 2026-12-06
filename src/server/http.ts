import { config, HttpError } from '../../server/config.mjs';
export function sameOrigin(request: Request) {
  if (request.headers.get('origin') !== config().origin || request.headers.get('sec-fetch-site') === 'cross-site') throw new HttpError(403, '请从应用页面操作。');
}
export async function body(request: Request, max = 4_000_000): Promise<unknown> {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) throw new HttpError(415, '请求格式不正确。');
  if (Number(request.headers.get('content-length')) > max) throw new HttpError(413, '数据过大。');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, '请求格式不正确。');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > max) { await reader.cancel(); throw new HttpError(413, '数据过大。'); } chunks.push(value); }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, '请求格式不正确。'); }
}
export function endpoint(handler: (request: Request, headers: Headers) => Promise<unknown>) {
  return async (request: Request) => {
    const headers = new Headers({ 'Cache-Control': 'no-store, private', 'Vercel-CDN-Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Ethan-Ledger-Version': '2' });
    try { return Response.json(await handler(request, headers), { headers }); }
    catch (error) { return Response.json({ error: error instanceof HttpError ? error.message : '服务暂时不可用，请重试。' }, { status: error instanceof HttpError ? error.status : 500, headers }); }
  };
}
