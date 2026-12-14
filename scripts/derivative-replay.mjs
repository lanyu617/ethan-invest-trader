// Offline diagnostic for the first MNQ experiment. Supply public chart
// captures as {q:chart.result[0]}. No account, network or model access.
// node --import tsx scripts/derivative-replay.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {stepDerivatives} from '../src/ai/derivative-engine.ts';
import {marketTime} from '../src/ai/market-clock.mjs';
import {isTradingDay,nextDay} from '../src/ai/market-session.ts';

const dir='.local-data/ai/';
function prices(symbol,interval,field){
  const out=new Map();
  for(const name of fs.readdirSync(dir).filter(n=>n.startsWith('replay-'+symbol+'-') || (n==='intraday-'+symbol+'.json' && symbol!=='QQQ') ||
    (symbol==='MNQZ26.CME' && n==='intraday-MNQZ26.json'))){
    const {q}=JSON.parse(fs.readFileSync(dir+name,'utf8'));
    assert.equal(q.meta.symbol,symbol);
    assert.equal(q.meta.dataGranularity,interval);
    const p=q.indicators.quote[0];
    for(const [i,ts] of q.timestamp.entries()){
      const value=p[field][i];
      if(value>0 && p.volume[i]>0 && ts%60===0) out.set(ts*1000,value);
    }
  }
  assert(out.size,'Missing '+symbol+' '+interval);
  return out;
}
const qqq=prices('QQQ','1m','close');
const earlier=JSON.parse(fs.readFileSync(dir+'intraday-QQQ.json','utf8')).q;
assert.equal(earlier.meta.dataGranularity,'5m');
assert.equal(earlier.meta.symbol,'QQQ');
const dec=prices('MNQZ26.CME','5m','open'),mar=prices('MNQH27.CME','5m','open');
// Only the last day has both unexpired option series. Never infer old
// premium changes from the underlying. Preserve the actual minute close.
const options=['C','P'].map(right=>prices('QQQ261215'+right+'00647000','1m','close'));
const minute=60000;
function replay(lag,reverse,anchor='09:32'){
  let s=null,peak=10000,worst=0,sessions=0;
  const trades=[];
  const recent=anchor==='09:32';
  const from=recent?'2026-11-17':'2026-10-19',to=recent?'2026-12-14':'2026-11-16';
  for(let day=from;day<=to;day=nextDay(day)){
    if(!isTradingDay(day))continue;
    sessions++;
    const roll=day>='2026-12-11';
    const contract=roll?{symbol:'MNQH27.CME',expiry:'2027-03-19'}:{symbol:'MNQZ26.CME',expiry:'2026-12-18'};
    for(const slot of ['09:32','10:00','10:30','11:00','11:30','12:00']){
      const when=Date.parse(marketTime(day,...slot.split(':').map(Number)));
      const at=when-lag*minute;
      const price=(roll?mar:dec).get(at);
      let option=null;
      if(day==='2026-12-14' && slot>='10:30' && s.direction){
        const call=s.direction==='long';
        const bars=options[call?0:1];
        // Find the latest complete minute with volume available at this lag.
        const ts=[1,2,3,4].map(i=>at-i*minute).find(t=>bars.has(t));
        if(ts)option={kind:'option',symbol:'QQQ261215'+(call?'C':'P')+'00647000',strike:647,
          expiry:'2026-12-15',right:call?'call':'put',at:new Date(ts+59000).toISOString(),
          last:Math.round(100*bars.get(ts))/100};
      }
      // The last completed QQQ minute sets the signal. Only MNQ bar opens
      // at the sampled instant enter this replay, never a bar high or low.
      let underlying=qqq.get(when-minute);
      if(!recent && slot<='10:00'){
        // Five-minute archives have no 09:32 observation. Substitute the
        // first open or close only in this separate sensitivity comparison.
        const first=slot==='09:32';
        const i=earlier.timestamp.indexOf(Date.parse(marketTime(day,9,first?30:55))/1000);
        underlying=earlier.indicators.quote[0][first && anchor==='09:30'?'open':'close'][i];
      }
      const tick={day,slot,now:when+3000,option,
        qqq:slot<='10:00'?{at:new Date(when-1000).toISOString(),price:underlying}:null,
        future:price && slot>='10:30'?{kind:'future',...contract,price,at:new Date(at).toISOString()}:null};
      s=stepDerivatives(s,tick);
      if(slot==='10:00' && reverse && s.direction) s={...s,direction:s.direction==='long'?'short':'long'};
      assert(!s.future.incomplete,day+' '+slot+' '+s.future.note);
    }
    assert(!s.future.position);
    const close=s.future.fills.find(f=>f.action==='close');
    if(close) trades.push({day,contract:close.symbol,direction:s.direction,pnl:close.pnl});
    peak=Math.max(peak,s.future.equity);
    worst=Math.min(worst,100*(s.future.equity/peak-1));
  }
  if(recent) assert(!s.option.incomplete && !s.option.position);
  console.log(JSON.stringify({from,to,anchor,lag,reverse,sessions,roundTrips:trades.length,wins:trades.filter(t=>t.pnl>0).length,
    equity:s.future.equity,drawdownPct:+worst.toFixed(2),...(recent?{optionDay:s.day,optionNet:s.option.fills.at(-1)?.pnl}:{}),
    ...(process.argv.includes('--details')?{trades,optionOrders:s.option.fills}:{})}));
}
for(const anchor of ['09:32','09:30','09:35']) for(const lag of [0,10,15])
  for(const reverse of [false,true]) replay(lag,reverse,anchor);
