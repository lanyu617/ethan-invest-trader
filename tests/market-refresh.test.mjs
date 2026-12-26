import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyCache } from '../src/server/daily-cache.ts';
import { marketPage } from '../src/server/endpoints.ts';
import { brokerClient } from '../src/server/schwab-client.ts';
import { schwabSource } from '../src/server/broker-market.ts';
import { loadMarketPages } from '../src/lib/market-pages.ts';
import { recordPerformance } from '../src/server/performance.ts';
import { runPaperMinute } from '../src/server/paper-minute.ts';
import { earlyClose, marketTime } from '../src/ai/market-clock.mjs';
import { isTradingDay, nextDay } from '../src/ai/market-session.ts';
import { runAnalysis } from '../src/server/ai.ts';
import { freshState } from '../src/core.ts';

const day='2026-12-24', open=Date.parse(marketTime(day,9,30)), bell=Date.parse(marketTime(day,13));
const candle=at=>({at,open:100,close:100,low:99,high:101,volume:200});
const previous=candle(marketTime('2026-12-23',16));
const daily=[];
for(let d=nextDay(day,-1);daily.length<65;d=nextDay(d,-1)){
  if(isTradingDay(d)) daily.unshift(candle(marketTime(d,earlyClose(d)?13:16)));
}

test('daily cache coalesces by scope and lookback, drops failures and turns over at the early bell',async()=>{
  let now=bell-60000,reads=0;
  const cached=dailyCache(()=>now);
  const load=async()=>{reads++;return [previous];};
  const get=(scope='a',years=2,force=false)=>cached(scope,'TQQQ',years,load,force);
  await Promise.all([get(),get(),get()]);
  assert.equal(reads,1);
  await get('b');await get('a',10);await get();
  assert.equal(reads,3);
  await get('a',2,true);
  assert.equal(reads,4);
  now=bell;
  await get();await get();
  assert.equal(reads,5);
  now+=60000;
  await get();
  assert.equal(reads,6,'a delayed closing candle must be retried');
  await assert.rejects(cached('c','TQQQ',2,async()=>{throw Error('offline');}));
  await cached('c','TQQQ',2,async()=>[]);
  await get('c');
  assert.equal(reads,7);
});

test('active quotes are batched without dropping holdings after the first fifty',async()=>{
  const requests=[];
  const client=brokerClient({},async(url,options)=>{
    assert.equal(options.method,'GET');
    const rows=new URL(url).searchParams.get('symbols').split(',');
    requests.push(rows);
    return Response.json(Object.fromEntries(rows.map(symbol=>[symbol,{symbol,quote:{lastPrice:12,tradeTime:Date.now()}}])));
  });
  const symbols=Array.from({length:72},(_,i)=>'A'+i);
  const prices=await client.quotes('test',symbols);
  assert.equal(Object.keys(prices).length,75);
  assert.deepEqual(requests.map(a=>a.length),[50,25]);
  await client.quotes('test',[],false);
  assert.equal(requests.length,2);
});

test('a long closed ledger loads in pages without requiring current quotes for inactive symbols',async()=>{
  const closed=Array.from({length:27},(_,i)=>'C'+i);
  const latest={price:103,realtime:true,at:new Date(open+60000).toISOString()};
  const prices={TQQQ:latest,QQQ:latest,SPY:latest,OPEN:latest};
  const entries=closed.map(symbol=>({symbol,kind:'buy'}));
  const view={snapshot:{at:open,accounts:[{positions:[{symbol:'OPEN'}],history:{entries}}]}};
  const source=schwabSource({view,prices,daily:async symbol=>{
    if(symbol==='C9') throw Error('unavailable');
    return [previous];
  }},()=>open+60000);
  const requests=[];
  const result=await loadMarketPages(offset=>{
    requests.push(offset);
    return marketPage(source,offset);
  },()=>true);
  assert.deepEqual(requests,[0,10,20,30]);
  assert.equal(result.market.price,103);
  assert.equal(result.market.assets.OPEN.price,103);
  assert.deepEqual(result.market.assets.C26.marks,[{at:previous.at,price:100}]);
  assert.equal(result.missing,1);
  assert.equal(result.market.assets.C9,undefined);
  assert.equal(result.market.assets.C26.bars,undefined);
  await assert.rejects(source.market({symbol:'C26'}));
});

test('a changed broker snapshot discards partial pages and leaving the workspace cancels pagination',async()=>{
  const queue=[{snapshotAt:1,next:10,price:1},{snapshotAt:2,assets:{BAD:{price:2}}},
    {snapshotAt:2,next:10,price:4},{snapshotAt:2,assets:{OK:{price:3}}}];
  const result=await loadMarketPages(async()=>queue.shift(),()=>true);
  assert.deepEqual(result.market,{price:4,assets:{OK:{price:3}}});
  let calls=0;
  assert.equal(await loadMarketPages(async()=>{calls++;return {next:10};},()=>false),null);
  assert.equal(calls,1);
  await assert.rejects(loadMarketPages(async offset=>offset?{assets:{},missing:['CLOSED']}:
    {price:0,assets:{},next:10,missing:['TQQQ']},()=>true),/暂不可用/);
});

test('cloud AI previews request held positions and benchmarks only, missing held quotes block plans',async t=>{
  const now=open+3600000;
  t.mock.method(Date,'now',()=>now);
  const entries=[{id:'cash',kind:'cash',price:10000,shares:0,fee:0,note:'',at:marketTime('2026-12-10',10)}];
  function add(symbol,kind) {
    const n=entries.length;
    entries.push({id:'entry'+n,kind,symbol,shares:1,price:100,fee:0,note:'',at:marketTime('2026-12-11',10,n)});
  }
  for(let i=0;i<25;i++){add('C'+i,'buy');add('C'+i,'sell');}
  add('OPEN','buy');
  const account={id:'private',cash:9900,available:9900,liquidation:10000,orders:[],history:{entries},
    positions:[{symbol:'OPEN',long:1,short:0}],type:'CASH'};
  const broker={status:'connected',snapshot:{at:now,accounts:[account]}};
  const requested=[];
  const quote={price:100,at:new Date(now).toISOString(),source:'嘉信实时',splits:[],bars:daily,
    marks:daily.map(b=>({at:b.at,price:b.close})),session:{start:marketTime(day,9,30),end:marketTime(day,13)}};
  const result=await runAnalysis({mode:'short',news:false,requestId:'preview',preview:true,
    risk:{research:true,maxPositionPct:100,maxLossPct:30,reserveCash:0}},{
    broker,store:async action=>{assert.equal(action,'state_get');return {state:freshState()};},
    fetch:async()=>assert.fail('a preview cannot call an AI provider'),
    market:async({symbol})=>{requested.push(symbol);if(symbol==='OPEN') throw Error('Missing held ticker');return quote;}
  });
  assert.deepEqual(requested,['TQQQ','QQQ','SPY','OPEN']);
  assert.equal(result.research.status,'blocked');
  assert.equal(result.research.buyShares,0);
});

test('minute worker resumes the first missing bar, skips daily reads after signals and rechecks at close',async()=>{
  let now=open,stored={revision:0,state:null},dailyCalls=0;
  const requests=[];
  const db=async(op,payload)=>{
    if(op==='read') return structuredClone(stored);
    assert.equal(op,'save');
    stored={revision:stored.revision+1,state:structuredClone(payload.state)};
    return true;
  };
  const deps={
    now:()=>now,readOrigin:async()=>null,short:async()=> 'idle',derivatives:async()=> 'idle',
    paper:(id,t,_,read,seed)=>recordPerformance(id,t,db,read,seed),
    feed:async()=>{
      const quote={price:100,at:new Date(now).toISOString(),realtime:true};
      return {prices:{TQQQ:quote,QQQ:quote},view:{status:'login'},daily:async()=>{
        dailyCalls++;return now<bell?daily:[...daily,candle(marketTime(day,13))];
      },minutes:async(symbol,start,end)=>{
        assert.equal(symbol,'TQQQ');
        requests.push(start);
        const bars=[];
        for(let at=start;at+60000<=end;at+=60000){
          if(requests.length===1 && at===open+60000) continue;
          const row=candle(new Date(at).toISOString());
          if(requests.length>1 && at===open) row.close=99;
          bars.push(row);
        }
        return bars;
      }};
    }
  };
  async function run(offset) {
    now=open+offset*60000;
    return (await runPaperMinute('test',now,deps)).paper;
  }
  assert.equal(await run(3),'partial');
  assert.equal(await run(4),'saved');
  assert.equal(await run(5),'saved');
  assert.equal(dailyCalls,2);
  assert.deepEqual(requests,[open,open+60000,open+4*60000]);
  assert.equal(await run(210),'saved');
  assert.equal(requests.at(-1),open);
  assert.equal(dailyCalls,4);
  assert.equal(stored.state.frame.bars.length,210);
  assert.equal(stored.state.frame.bars[0].close,100);
  assert.equal(stored.state.frame.official,100);
});
