import { marketWatch } from '@/server/market-watch';
import { body } from '@/server/http';

export const runtime='nodejs';
export const dynamic='force-dynamic';
// The scheduled news lookup and analysis can each take up to 95 seconds.
export const maxDuration=270;

export async function POST(request:Request) {
  let status=401;
  try {
    const data=await body(request,128) as {ticket?:unknown};
    if(typeof data?.ticket==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.ticket)) {
      status=await marketWatch(data.ticket).catch(()=>503);
    }
  } catch { /* Do not disclose dispatch information. */ }
  return Response.json({ok:status===200},{status,headers:{'Cache-Control':'private, no-store'}});
}
