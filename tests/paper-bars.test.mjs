import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPaperBars, parsePaperBars } from '../src/server/paper-bars.ts';

const winter='2026-12-11';
const start=Date.parse(winter+'T14:30:00Z');
const minute=60_000;
const price={open:50,high:51,low:49,close:50.5};
function fixture(times,stamp=times.at(-1)+minute) {
  const fields=Object.fromEntries(Object.entries(price).map(([k,v])=>[k,times.map(()=>v)]));
  return {chart:{error:null,result:[{
    meta:{symbol:'TQQQ',currency:'USD',dataGranularity:'1m',regularMarketTime:stamp/1000},
    timestamp:times.map(t=>t/1000),indicators:{quote:[fields]}
  }]}};
}

test('1m replay accepts only complete regular-session bars through the feed and local cutoffs',()=>{
  for(const [day,open,length] of [['2026-07-06','13:30',390],[winter,'14:30',390],['2026-11-27','14:30',210]]) {
    const first=Date.parse(day+'T'+open+'Z'), close=first+length*minute;
    const times=Array.from({length:length+2},(_,i)=>first+(i-1)*minute);
    const data=fixture(times,close+1000);
    data.chart.result[0].indicators.quote[0].volume=times.map(()=>0);
    const bars=parsePaperBars(data,day,close+minute);
    assert.equal(bars.length,length);
    assert.deepEqual(bars[0],{at:new Date(first).toISOString(),...price});
    assert.equal(bars.at(-1).at,new Date(close-minute).toISOString());
    assert.equal(parsePaperBars(data,day,first+minute-1).length,0);
    assert.equal(parsePaperBars(data,day,first+2*minute-1).length,1);
    assert.equal(parsePaperBars(data,day,first+2*minute).length,2);
    data.chart.result[0].meta.regularMarketTime=(first+2*minute-1000)/1000;
    assert.equal(parsePaperBars(data,day,close).length,1);
  }
});

test('minute gaps, zero/null/inconsistent prices, conflicting duplicates and trailing ticks stay out',()=>{
  const now=start+12*minute;
  const data=fixture([5,1,1,0,2,2,4,6,7,8,9,10.5].map(i=>start+i*minute),now);
  const q=data.chart.result[0].indicators.quote[0];
  q.open[0]=50.040000915527344;
  q.low[0]=48.99009704589844;
  q.close[5]=50.4;
  q.open[6]=null;
  q.low[7]=0;
  q.high[8]=49.99;
  q.low[9]=50.49;
  q.close[10]=NaN;
  const bars=parsePaperBars(data,winter,now);
  assert.deepEqual(bars.map(b=>Date.parse(b.at)),[start,start+minute,start+5*minute]);
  assert.equal(bars[2].open,50.04);
  assert.equal(bars[2].low,48.9901);
});

test('use original trading-day prices, excluding same-day or not yet effective splits',()=>{
  const data=fixture([start]);
  const later=Date.parse('2026-12-14T14:30:00Z');
  const splits={a:{date:start/1000,numerator:3,denominator:1},b:{date:later/1000,numerator:2,denominator:1}};
  data.chart.result[0].events={splits};
  assert.equal(parsePaperBars(data,winter,start+minute)[0].open,50);
  assert.equal(parsePaperBars(data,winter,later+minute)[0].open,100);
  splits.b.denominator=4;
  assert.equal(parsePaperBars(data,winter,later+minute)[0].open,25);
  splits.b.denominator=0;
  assert.throws(()=>parsePaperBars(data,winter,later+minute),/split/);
});

test('reject an unexpected symbol, currency, granularity and malformed data',()=>{
  for(const fields of [{symbol:'QQQ'},{currency:'GBP'},{dataGranularity:'5m'},{regularMarketTime:null}]) {
    const data=fixture([start]);
    Object.assign(data.chart.result[0].meta,fields);
    assert.throws(()=>parsePaperBars(data,winter,start+minute),/chart/);
  }
  assert.throws(()=>parsePaperBars(null,winter,start+minute),/chart/);
});

test('fetch skips non-sessions and uses a read-only second source after partial or unavailable first data',async t=>{
  const requests=[];
  let missing=false;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests.push({url:new URL(url),options});
    if(missing) return new Response(null,{status:429});
    return Response.json(fixture(requests.length===1?[start]:[start,start+minute]));
  });
  for(const day of ['2026-12-25','2026-12-12','2026-02-31','invalid']) {
    assert.deepEqual(await fetchPaperBars(day,Date.parse('2026-12-25T16:00Z')),[]);
  }
  assert.deepEqual(await fetchPaperBars(winter,start+minute-1),[]);
  assert.equal(requests.length,0);
  assert.equal((await fetchPaperBars(winter,start+2*minute)).length,2);
  assert.deepEqual(requests.map(r=>r.url.hostname),['query1.finance.yahoo.com','query2.finance.yahoo.com']);
  for(const {url,options} of requests) {
    assert.equal(url.pathname,'/v8/finance/chart/TQQQ');
    assert.equal(url.searchParams.get('interval'),'1m');
    assert.equal(url.searchParams.get('events'),'splits');
    assert.equal(url.searchParams.get('period1'),String(start/1000));
    assert.equal(url.searchParams.get('period2'),String((start+2*minute)/1000));
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
  }
  missing=true;
  await assert.rejects(fetchPaperBars(winter,start+2*minute),/行情暂不可用/);
});
