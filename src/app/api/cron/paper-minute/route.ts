import { config } from '../../../../../server/config.mjs';
import { store } from '../../../../../server/store.mjs';
import { runPaperMinute } from '@/server/paper-minute';
import { cloudSchwab } from '@/server/schwab';
import { runWatchAlerts } from '@/server/watch-alerts';
import { paperMinuteRequest } from './handler';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=50;

export async function POST(request:Request) {
  return paperMinuteRequest(request,token=>{
    const owner=config().accountKey;
    return {
      work:(op,payload={})=>store('paper_minute',{owner,token,op,payload}),
      async ready(){
        const [paper,schwab]=await Promise.all([
          store('performance',{op:'ready',owner,payload:{}}).catch(()=>false),
          cloudSchwab().ready().catch(()=>false)
        ]);
        return {paperReady:paper===true,schwabReady:schwab===true};
      },
      async run(now) {
        const [result]=await Promise.all([
          runPaperMinute(owner,now,undefined,token),
          runWatchAlerts(owner,token,now).catch(()=>undefined)
        ]);
        return result;
      },
    };
  });
}
