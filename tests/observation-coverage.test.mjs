import test from 'node:test';
import assert from 'node:assert/strict';
import {marketTime} from '../src/ai/market-clock.mjs';
import {observationCoverage} from '../src/server/observation-coverage.ts';

const day='2026-12-18';
const at=(slot,date=day)=>marketTime(date,...slot.split(':').map(Number));
const leg=(note='',incomplete=true)=>({note,incomplete,fills:[],position:null});
const detail={
  day,closed:true,asOf:at('16:00'),anchor:null,signalAt:null,
  option:leg('缺少 09:32 QQQ 报价'),future:leg('缺少 09:32 QQQ 报价，未生成信号'),
};
const tick=slot=>({day,slot,now:Date.parse(at(slot)),minute:true,option:null,future:null});
const bar={at:at('09:31'),open:598,high:601,low:597,close:600,volume:10};

test('QQQ coverage requests exactly the preceding minute once, with Eastern time in both seasons',async()=>{
  for(const [date,slot,previous] of [['2026-12-18','09:32','09:31'],['2026-06-18','10:00','09:59']]){
    const row={...detail,day:date,asOf:at('16:00',date)};
    if(slot==='10:00'){
      row.anchor={price:598,at:at('09:32',date)};
      row.option=leg('缺少 10:00 QQQ 报价');
      row.future=leg('缺少 10:00 QQQ 报价，等待核对');
    }
    const calls=[],original=structuredClone(row);
    const report=await observationCoverage(row,[],async(start,end)=>{
      calls.push([start,end]);
      return [{...bar,at:at(slot,date),close:599},{...bar,at:at(previous,date)}];
    });
    assert.deepEqual(calls,[[Date.parse(at(previous,date)),Date.parse(at(slot,date))]]);
    assert.deepEqual(report,{day:date,missingQuotes:[],reference:{slot,price:600}});
    assert.deepEqual(row,original);
  }
});

test('ongoing sessions, idle origins, holidays, unrelated gaps and existing signals never query history',async()=>{
  let calls=0;
  const load=async()=>{calls++;return [bar];};
  for(const delta of [{closed:false},{waitingForOpen:true},{day:'2026-12-25'},{day:'bad'},
    {option:leg('',false),future:leg('缺少 09:32 QQQ 报价',false)},
    {option:leg('缺少 10:30 入场记录'),future:leg('持仓报价缺失，平仓待核对')},
    {anchor:{price:600,at:at('09:32')}},
    {anchor:{price:600,at:at('09:32')},signalAt:at('10:00'),option:leg('缺少 10:00 QQQ 报价')}]){
    const row={...detail,...delta};
    assert.deepEqual(await observationCoverage(row,[],load),{day:row.day,missingQuotes:[]});
  }
  assert.equal(calls,0);
});

test('no stale, untraded, invalid or conflicting bar is substituted for a missing signal',async()=>{
  for(const rows of [[],[{...bar,at:at('09:31','2026-12-17')}],[{...bar,at:at('09:30')}],
    [{...bar,volume:0}],[{...bar,volume:NaN}],[{...bar,close:-1}],[{...bar,close:Infinity}],
    [bar,{...bar,close:599}],null]){
    const result=await observationCoverage(detail,[],async()=>{
      if(!rows)throw Error('no feed');
      return rows;
    });
    assert.deepEqual(result.reference,{slot:'09:32',price:null});
  }
});

test('recorded nulls count once per incomplete leg within its own intraday fills, without mutating evidence',async()=>{
  const trade=(start,end)=>({...leg('定时平仓'),fills:[{action:'open',at:at(start)},{action:'close',at:at(end)}]});
  const row={...detail,option:trade('10:30','10:35'),future:trade('10:32','10:36')};
  const ticks=['10:10','10:30','10:35','10:31','10:33','10:33','10:37'].map(tick);
  ticks.push({...tick('10:32'),option:undefined},{...tick('10:34'),option:{},future:{}},
    {...tick('10:34'),day:'2026-12-17'},{...tick('10:34'),slot:'12:00'});
  const original=structuredClone({row,ticks});
  const option=[{kind:'option',slot:'10:31'},{kind:'option',slot:'10:33'}];
  const future=[{kind:'future',slot:'10:33'},{kind:'future',slot:'10:35'}];
  let calls=0;
  const load=async()=>{calls++;return [bar];};
  assert.deepEqual(await observationCoverage(row,ticks,load),{day,missingQuotes:[...option,...future]});
  assert.deepEqual(await observationCoverage({...row,future:{...row.future,incomplete:false}},ticks,load),
    {day,missingQuotes:option});
  assert.deepEqual({row,ticks},original);
  assert.equal(calls,0);
});

test('same-day open exposure includes the last sample, but a prior-day carry cannot establish today’s entry',async()=>{
  const held=openedAt=>({...leg('收盘待核对'),position:{openedAt}});
  const row={...detail,option:held(at('10:30')),future:held(at('10:30','2026-12-17'))};
  const result=await observationCoverage(row,[tick('10:00'),tick('16:00')],async()=>[]);
  assert.deepEqual(result,{day,missingQuotes:[{kind:'option',slot:'16:00'}]});
});
