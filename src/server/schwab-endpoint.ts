import { session } from '../../server/auth.mjs';
import { config, HttpError } from '../../server/config.mjs';
import { body, endpoint, sameOrigin } from './http';
import { cloudSchwab } from './schwab';

export const schwabEndpoint = endpoint(async request => {
  sameOrigin(request);
  const c = config();
  if (!c.origin || request.headers.get('host') !== new URL(c.origin).host) throw new HttpError(403, '请从应用页面操作。');
  await session({ headers: { cookie: request.headers.get('cookie') || '' } });
  const data = await body(request, 256) as { mode?: unknown; limits?: unknown; previous?:unknown } | null;
  const mode = data?.mode;
  if (mode === 'limits' && process.env.SUPABASE_URL) return cloudSchwab().setLimits(data?.limits,data?.previous);
  if (mode === 'quotes' && process.env.SUPABASE_URL) return (await cloudSchwab().feed()).prices;
  if (mode !== 'auto' && mode !== 'refresh' && mode !== 'disconnect') throw new HttpError(400, '不支持此操作。');
  if (!process.env.SUPABASE_URL) return { status: 'setup' };
  return cloudSchwab().sync(mode);
});
