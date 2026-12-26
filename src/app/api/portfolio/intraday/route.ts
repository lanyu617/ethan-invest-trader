import { session } from '../../../../../server/auth.mjs';
import { endpoint } from '@/server/http';
import { cloudSchwab } from '@/server/schwab';
import { intradayReturn } from '@/server/intraday-return';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
export const GET=endpoint(async request=>{
  await session({headers:{cookie:request.headers.get('cookie')||''}});
  return intradayReturn(await cloudSchwab().sessionPortfolio());
});
