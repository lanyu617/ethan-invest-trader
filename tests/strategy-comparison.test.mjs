import assert from 'node:assert/strict';
import test from 'node:test';
import { isTradingDay, nextDay } from '../src/ai/market-session.ts';
import { leaderboard, reviewWindow } from '../src/ai/strategy-comparison.ts';
import { labKeys } from '../src/ai/strategy-lab.ts';
import { minuteHealth } from '../src/server/minute-health.ts';

const names=['hold','rules','ai'];
const repeat=(keys,v)=>Object.fromEntries(keys.map(k=>[k,v]));
function fixture(n=4){
  const days=[];
  for(let day='2026-01-02';days.length<n;day=nextDay(day)) if(isTradingDay(day)) days.push(day);
  const data={initial:1000,points:[],details:[],derivatives:{points:[],details:[]},short:{points:[],details:[]}};
  for(const [i,day] of days.entries()){
    const value=i===1?900:1000+i*20;
    data.points.push({day,price:100+i*2,equity:{hold:value,rules:1000,ai:1000+i*5},closed:true,
      incomplete:false,trades:repeat(names,1),fees:repeat(names,.25),version:'v1',
      reviewCostMicros:1000000,reviewModel:'model A',reviewed:true,deferred:true,impact:i===1?-10:i?5:0,splitRatio:1,
      lab:{day,incomplete:false,closed:true,equity:repeat(labKeys,value),delta:repeat(labKeys,2),fill:50}});
    data.derivatives.points.push({day,closed:true,incomplete:{option:false,future:false},equity:{option:value,future:1300},
      trades:{option:0,future:0}});
    data.short.points.push({day,closed:true,gaps:{stock:false,option:false},equity:{stock:value,option:900}});
  }
  return data;
}
const byName=(rows,name)=>rows.find(r=>r.name===name);
const approx=(got,v)=>assert.ok(Math.abs(got-v)<1e-7,String(got)+' ≠ '+v);

test('all 13 accounts use the same prior close, realized trading costs and optional AI costs',()=>{
  const data=fixture();
  const {rows,days,skipped}=leaderboard(data,0,true);
  assert.equal(days.length,4);
  assert.equal(rows.length,13);assert.deepEqual(skipped,[]);
  const hold=byName(rows,'TQQQ 长持');
  approx(hold.gain,6);approx(hold.drawdown,-10);approx(hold.winRate,200/3);
  assert.equal(hold.trades,3);assert.equal(hold.fee,.75);
  const ai=byName(rows,'量化 + AI');
  approx(ai.gain,1.2);assert.equal(ai.aiFee,3);
  approx(byName(leaderboard(data,0,false).rows,'量化 + AI').gain,1.5);
  approx(byName(rows,'实验室长持').fee,.3);
  assert.equal(byName(rows,'强势股接力').fee,null);
  assert.equal(byName(rows,'强势股接力').trades,null);
  assert.equal(byName(rows,'微型期货').fee,0);
  assert.equal(byName(rows,'指数期权动量').gain,0);
});

test('common baseline respects delayed launches; holes, partial days and unpriced reviews never rank as complete',()=>{
  const data=fixture();
  data.points[0].lab=null;
  data.short.points[2].gaps.stock=true;
  data.derivatives.points[2].closed=false;
  data.points[3].reviewCostMicros=undefined;
  const {days,rows,skipped}=leaderboard(data,0,true);
  assert.equal(days[0],data.points[1].day);
  assert.equal(rows.length,9);
  assert.equal(byName(skipped,'量化 + AI').reason,'复核费记录不全');
  assert.equal(byName(skipped,'强势股接力').reason,'2 / 3 个收盘点');
  assert.equal(byName(leaderboard(data,0,false).rows,'量化 + AI').aiFee,null);
  assert.equal(leaderboard(fixture(1),0,false).rows.length,0);
  assert.equal(leaderboard(fixture(0),30,false).rows.length,0);
  const gap=fixture();
  for(const family of [gap,gap.short,gap.derivatives]) family.points.splice(1,1);
  assert.equal(leaderboard(gap,0,false).rows.length,0);
});

test('review breakdown counts only non-neutral, attributable, closed decisions and accounts for model cost',()=>{
  const data=fixture();
  data.points[1].version='v2';
  data.points[1].reviewModel='model B';
  data.points[2].splitRatio=.5;
  data.points[3].deferred=false;
  const report=reviewWindow(data,30);
  assert.deepEqual(report.total,{reviews:4,wins:1,losses:1,avoided:5,missed:10,impact:-5});
  assert.equal(report.difference,15);assert.equal(report.cost,4);assert.equal(report.net,11);
  assert.equal(report.split.regime.get('下跌').wins,1);
  assert.equal(report.split.version.get('v2').losses,1);
  assert.equal(report.split.model.get('model B').reviews,1);
  data.points[3].closed=false;
  data.points[1].incomplete=true;
  data.points[2].reviewCostMicros=undefined;
  const incomplete=reviewWindow(data,30);
  assert.equal(incomplete.total.reviews,2);
  assert.equal(incomplete.gaps,1);assert.equal(incomplete.unknown,1);
  assert.equal(incomplete.difference,null);assert.equal(incomplete.net,null);
  assert.equal(reviewWindow(fixture(0),0),null);
});

test('30/60/90 day windows subtract prior P&L, mark a missing baseline, and count exchange holidays correctly',()=>{
  for(const n of [30,60,90]){
    const data=fixture(100);
    assert.equal(leaderboard(data,n,true).days.length,n+1);
    const review=reviewWindow(data,n);
    assert.equal(review.total.reviews,n);assert.equal(review.cost,n);
    assert.equal(review.net,4*n);
    data.points.splice(100-n-1,1);
    const broken=reviewWindow(data,n);
    assert.ok(broken.initialMissing);assert.equal(broken.net,null);
  }
});

test('recover costs, version and model from recent older details without treating absent records as free',()=>{
  const data=fixture(2),p=data.points[1];
  delete p.reviewCostMicros;delete p.reviewModel;delete p.fees;delete p.version;
  data.details=[{day:p.day,version:'v0',decision:{model:'archive',costMicros:350000},
    orders:[{account:'ai',fill:{fee:.05}}]}];
  const review=reviewWindow(data,30);
  assert.equal(review.split.model.get('archive').reviews,1);
  assert.equal(review.split.version.get('v0').reviews,1);
  approx(review.net,3.65);
  const rows=leaderboard(data,0,true).rows;
  assert.equal(byName(rows,'量化 + AI').fee,.05);assert.equal(byName(rows,'纯量化').fee,null);
});

test('minute status allows only six groups and known codes, handles old RPC and does not count late or duplicate slots twice',()=>{
  const at='2026-12-14T14:33:05Z',slot=Math.floor(Date.parse(at)/60000);
  const raw={at,status:'partial',enabled:true,ticket:'hidden',summary:{paper:'saved',short:'hidden',extra:'hidden'},
    lastSuccess:{portfolio:'2026-12-14T14:32:05Z',short:'hidden',another:at},completed:[slot,slot-1,slot-1,1,slot+1]};
  const result=minuteHealth(raw,Date.parse(at));
  assert.deepEqual(result.summary,{paper:'saved'});
  assert.deepEqual(result.lastSuccess,{paper:at,portfolio:raw.lastSuccess.portfolio});
  assert.deepEqual(result.coverage,{day:'2026-12-14',expected:4,completed:2});
  assert(!JSON.stringify(result).includes('hidden'));
  assert.equal(minuteHealth({...raw,completed:undefined}).coverage,undefined);
  assert.equal(minuteHealth(null),null);
  const early=minuteHealth({...raw,at:'2026-12-24T18:00:05Z'},Date.parse('2026-12-26T19:00:00Z'));
  assert.equal(early.coverage.expected,211);
});
