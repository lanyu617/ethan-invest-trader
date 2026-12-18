import { validSymbol } from '../portfolio';
import type { Prices } from '../lib/broker-portfolio';
import type { LivePrice } from './schwab-client';

export type StreamEvent =
  | {type:'quote';symbol:string;quote:LivePrice}
  | {type:'activity';label:string}
  | {type:'connected';quotes:boolean;orders:boolean}
  | {type:'ping'|'renew'};

const finite=(x:unknown):x is number=>typeof x==='number' && Number.isFinite(x);
const allowed='wss://streamer-api.schwab.com';
type Fields=Record<string,unknown>;
export function quoteUpdate(row:Fields, prior?:LivePrice,now=Date.now()):LivePrice|null {
  const stamp=row['35']??(prior && Date.parse(prior.at));
  const price=row['3']??prior?.price;
  if(!finite(stamp)||stamp<1e12||stamp>now+60000 || (prior && stamp<Date.parse(prior.at)) ||
     !finite(price)||price<=0 || (row['3']!=null && row['35']==null && price!==prior?.price)) return null;
  const field=(key:string,last?:number|null)=>finite(row[key])?row[key]:last??null;
  return {price,at:new Date(stamp).toISOString(),bid:field('1',prior?.bid),ask:field('2',prior?.ask),
    volume:field('8',prior?.volume),close:field('12',prior?.close),
    realtime:typeof row.delayed==='boolean'?!row.delayed:prior?.realtime===true};
}

export function activityLabel(type:unknown) {
  if(typeof type!=='string' || /^(SUBSCRIBED|ERROR|MESSAGE|HEARTBEAT)$/i.test(type)) return null;
  if(/partial/i.test(type)) return '部分成交';
  if(/cancel/i.test(type)) return '撤单动态';
  if(/reject/i.test(type)) return '拒单动态';
  if(/fill|execution/i.test(type)) return '成交动态';
  if(/accept|order/i.test(type)) return '委托动态';
  return '账户动态';
}

// The downstream stream contains only whitelisted symbols, numeric fields and
// generic status labels. Never forward raw account messages or upstream errors.
export function relay(info:Fields,access:string,held:string[],signal:AbortSignal,
  connect=(url:string)=>new WebSocket(url), lifetime=230000) {
  const prop=(name:string)=>{
    const v=info[name];
    if(typeof v!=='string'||!v) throw Error('Missing stream settings');
    return v;
  };
  const url=new URL(prop('streamerSocketUrl'));
  if(url.origin!==allowed || url.username || url.password || url.search || url.hash) throw Error('Bad stream origin');
  const customer=prop('schwabClientCustomerId'),correl=prop('schwabClientCorrelId');
  const channel=prop('schwabClientChannel'),fn=prop('schwabClientFunctionId');
  const symbols=new Set([...new Set(['TQQQ','QQQ','SPY',...held.filter(validSymbol)])].slice(0,50));
  const prices:Prices={};
  const encoder=new TextEncoder();
  let stop=()=>{};
  return new ReadableStream<Uint8Array>({
    cancel(){stop();},
    start(controller){
      const ws=connect(url.href);
      let ended=false, id=0, last=Date.now(), logged=false, quotes=false, orders=false;
      function emit(event:StreamEvent) {
        if(!ended) controller.enqueue(encoder.encode(JSON.stringify(event)+'\n'));
      }
      const tick=setInterval(()=>{
        if(Date.now()-last>(logged?35000:15000)) stop();
        else emit({type:'ping'});
      },10000);
      const end=setTimeout(()=>{emit({type:'renew'});stop();},lifetime);
      stop=()=>{
        if(ended) return;
        ended=true;clearInterval(tick);clearTimeout(end);
        signal.removeEventListener('abort',stop);
        try {ws.close();} catch {}
        try {controller.close();} catch {}
      };
      signal.addEventListener('abort',stop,{once:true});
      function send(service:string,command:string,parameters:Fields) {
        ws.send(JSON.stringify({requests:[{service,command,requestid:String(++id),
          SchwabClientCustomerId:customer,SchwabClientCorrelId:correl,parameters}]}));
      }
      ws.onopen=()=>{
        if(ended) return;
        try {send('ADMIN','LOGIN',{Authorization:access,SchwabClientChannel:channel,SchwabClientFunctionId:fn});}
        catch {stop();}
      };
      ws.onerror=ws.onclose=stop;
      ws.onmessage=e=>{
        if(ended) return;
        try {
          if(typeof e.data!=='string'||e.data.length>2000000) return stop();
          last=Date.now();
          const packet=JSON.parse(e.data);
          for(const r of packet.response??[]) {
            const ok=r.content?.code===0;
            if(r.service==='ADMIN' && r.command==='LOGIN') {
              if(!ok||logged) return stop();
              logged=true;
              send('LEVELONE_EQUITIES','SUBS',{keys:[...symbols].join(','),fields:'0,1,2,3,8,12,35'});
              send('ACCT_ACTIVITY','SUBS',{keys:correl,fields:'0,1,2,3'});
            } else if(r.command==='SUBS') {
              if(r.service==='LEVELONE_EQUITIES') quotes=ok;
              if(r.service==='ACCT_ACTIVITY') orders=ok;
              emit({type:'connected',quotes,orders});
            }
          }
          for(const d of packet.data??[]) for(const item of d.content??[]) {
            if(d.service==='LEVELONE_EQUITIES' && quotes && symbols.has(item.key)) {
              const symbol=item.key as string,quote=quoteUpdate(item,prices[symbol]);
              if(quote) {prices[symbol]=quote;emit({type:'quote',symbol,quote});}
            } else if(d.service==='ACCT_ACTIVITY' && orders) {
              if(item['2']==='ERROR'){orders=false;emit({type:'connected',quotes,orders});continue;}
              const label=activityLabel(item['2']);
              if(label) emit({type:'activity',label});
            }
          }
        } catch {stop();}
      };
      if(signal.aborted) stop();
      else emit({type:'ping'});
    }
  });
}
