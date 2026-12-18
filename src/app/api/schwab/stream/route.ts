import { session } from '../../../../../server/auth.mjs';
import { config, HttpError } from '../../../../../server/config.mjs';
import { sameOrigin } from '@/server/http';
import { cloudSchwab } from '@/server/schwab';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=270;

export async function POST(request:Request) {
  const headers={'Cache-Control':'no-store, private, no-transform','X-Content-Type-Options':'nosniff'};
  try {
    sameOrigin(request);
    const {origin}=config();
    if(!origin || request.headers.get('host')!==new URL(origin).host) throw new HttpError(403,'');
    await session({headers:{cookie:request.headers.get('cookie')||''}});
    if(!process.env.SUPABASE_URL) throw new HttpError(409,'');
    const stream=await cloudSchwab().stream(request.signal);
    return new Response(stream,{headers:{...headers,'Content-Type':'application/x-ndjson; charset=utf-8'}});
  } catch(e) {return new Response(null,{headers,status:e instanceof HttpError?e.status:503});}
}
