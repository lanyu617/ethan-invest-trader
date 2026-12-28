import test from 'node:test';
import assert from 'node:assert/strict';
import {marketTime} from '../src/ai/market-clock.mjs';
import {readMarkets} from '../src/server/schwab-data.ts';
import {intradayReturn} from '../src/server/intraday-return.ts';
import {observedMarket,repairSymbols,missingSession,marketRequirements} from '../src/lib/market-pages.ts';

const day='2026-12-24',prior='2026-12-23';
const start=Date.parse(marketTime(day,9,30));
const iso=t=>new Date(t).toISOString();
const minute=n=>iso(start+n*60000);
const entry=(id,kind,at,shares,price,symbol='ABC')=>({id,kind,at,shares,price,symbol,fee:0,note:''});
const previous=marketTime(prior,16);
const entries=[entry('cash','cash',marketTime(prior,10),0,1000),entry('buy','buy',marketTime(prior,11),2,90)];
const source={
  account:'test',at:start,entries,
  daily:async()=>[{at:previous,close:100}],
  minutes:async(symbol,from,to,width)=>width===5?[{at:minute(0),close:104},{at:minute(10),close:999}]:
    [0,1,2,3,5,6,7,8,9,10,11].map(i=>({at:minute(i),close:101+i}))
};
test('a verified five-minute close prices only its own completed interval and never fills a missing minute',async()=>{
  const report=await intradayReturn(source,start+12*60000+1000);
  assert.equal(report.curve[4].n,null);
  assert.ok(report.curve[4].gapReason);
  assert.equal(report.curve.length,12);
  assert.deepEqual(report.fiveMinuteCurve,[{day:minute(5),n:8},{day:minute(10),n:20}]);
  assert.equal(report.curve[9].n,report.fiveMinuteCurve[1].n);
  assert.ok(!JSON.stringify(report).includes('ABC'));
  const empty=await intradayReturn({...source,minutes:async()=>[]},start+12*60000);
  assert.deepEqual(empty.fiveMinuteCurve.map(p=>p.n),[null,null]);
  assert.ok(empty.fiveMinuteCurve.every(p=>p.gapReason));
});
test('coarser bars are requested only for held assets missing a boundary, respecting fills and cash flows',async()=>{
  const extra=[];
  const result=await intradayReturn({...source,entries:[...entries,
    entry('other','buy',marketTime(prior,12),1,80,'DEF'),
    entry('fund','cash',minute(2),0,100),
    entry('exit','sell',minute(5),2,108)],
    minutes:async(s,from,to,width)=>{
      if(width===5)extra.push([s,to]);
      if(s==='DEF')return [{at:minute(4),close:101},{at:minute(9),close:102}];
      return source.minutes(s,from,to,width);
    },
  },start+12*60000);
  assert.deepEqual(extra,[['ABC',start+10*60000]]);
  assert.deepEqual(result.fiveMinuteCurve.map(p=>p.n),[9,18]);
  assert.equal(result.curve[4].n,null);
  assert.equal(result.curve[9].n,18);
});
test('Schwab five-minute candles require aligned and completed exchange windows',async()=>{
  const candle=i=>({datetime:Date.parse(minute(i)),open:6,high:7,low:5,close:6,volume:12});
  const api=readMarkets(async(path,params)=>{
    assert.equal(params.frequency,'5');
    return {symbol:'ABC',candles:[candle(0),candle(1),candle(5),{...candle(5),close:7},candle(10)]};
  });
  const bars=await api.holdingMinutes('ABC',start,start+12*60000,5);
  assert.deepEqual(bars.map(p=>p.at),[minute(0)]);
});
test('observe same-day round trips without live holdings and detect missing first and last required closes',()=>{
  const view=rows=>({authorized:100,snapshot:{accounts:[{id:'demo',positions:[],history:{entries:rows}}]}});
  const account=observedMarket(view([...entries,entry('exit','sell',minute(3),2,107)]));
  const extra=[entry('new','buy',minute(4),1,10,'XYZ'),entry('sold','sell',minute(7),1,11,'XYZ')];
  const changed=observedMarket(view([...account.entries,...extra]));
  assert.notEqual(account.key,changed.key);
  assert.deepEqual(account.active,changed.active);
  assert.equal(account.scope,changed.scope);
  const now=Date.parse(marketTime(day,14));
  const required=marketRequirements(changed.entries,now);
  assert.deepEqual(required.get('ABC'),[prior]);
  assert.deepEqual(required.get('XYZ'),[]);
  const q=days=>({marks:days.map(d=>({at:marketTime(d,d===day?13:16),price:100})),source:'嘉信历史收盘',dailySource:'Schwab'});
  const full=q(required.get('SPY'));
  const market={...full,assets:{SPY:full,QQQ:full,ABC:q([day])}};
  assert.deepEqual(repairSymbols(market,['XYZ'],now,required,changed.active),['ABC']);
  assert.match(missingSession(market.assets.ABC,now,required.get('ABC')),/2026-12-23/);
  market.assets.ABC=q(['2026-12-21']);
  assert.deepEqual(repairSymbols(market,[],now,required,changed.active),['ABC']);
  market.assets.ABC=q(['2026-12-21',prior]);
  assert.deepEqual(repairSymbols(market,[],now,required,changed.active),[]);
});
test('late ledger ignores pre-purchase gaps and still requests a missing live quote',()=>{
  const now=start+60000;
  const recent={source:'嘉信实时',dailySource:'Schwab',price:100,marks:[]};
  const required=new Map([['TQQQ',[]]]);
  assert.deepEqual(repairSymbols(recent,['TQQQ'],now),['TQQQ']);
  assert.deepEqual(repairSymbols(recent,['TQQQ'],now,required,['TQQQ']),[]);
  assert.deepEqual(repairSymbols({...recent,source:'嘉信历史收盘'},['TQQQ'],now,required,['TQQQ']),['TQQQ']);
  assert.deepEqual(repairSymbols(recent,['TQQQ'],now,new Map([['TQQQ',[prior]]]),['TQQQ']),['TQQQ']);
});
