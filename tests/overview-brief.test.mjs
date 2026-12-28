import test from 'node:test';
import assert from 'node:assert/strict';
import {briefStatus} from '../src/components/portfolio/daily-brief.tsx';

const now=Date.parse('2026-12-15T15:00:00Z');
const latest={day:'2026-12-15',expiresAt:'2026-12-15T16:00:00Z',orders:[]};
const summary={latest,scheduled:true,stale:false};
const base={summary,masked:false};

test('overview promotes actionable plans and keeps routine reviews after the chart',()=>{
  const idle=briefStatus(base,now);
  assert.equal(idle.priority,false);
  assert.ok(idle.next);
  assert.equal(briefStatus({...base,summary:{...summary,stale:true}},now).priority,true);
  assert.equal(briefStatus({...base,summary:{...summary,latest:{...latest,orders:[{}]}}},now).priority,true);
  const closed=briefStatus(base,Date.parse('2026-12-15T23:00:00Z'));
  assert.equal(closed.priority,false);
  assert.match(closed.line,/下次开盘/);
});

test('overview shows a broker reason once while keeping a distinct risk warning visible',()=>{
  const reason='等待嘉信历史流水同步';
  const repeated=briefStatus({...base,reason,block:reason},now);
  assert.equal(repeated.status,'暂停');
  assert.equal(repeated.line,'');
  assert.equal(repeated.priority,false);
  const risk=briefStatus({...base,block:'存在期权敞口'},now);
  assert.equal(risk.priority,true);
  assert.equal(risk.line,'存在期权敞口');
});

test('overview prioritizes fresh quote alerts without exposing a masked plan',()=>{
  const live={price:70,close:60,realtime:true,at:new Date(now).toISOString()};
  const alert={...base,live,rules:{above:65,below:null,move:null,mode:'hits'}};
  assert.equal(briefStatus(alert,now).priority,true);
  assert.equal(briefStatus(alert,now+3*60000).priority,false);
  const masked=briefStatus({...alert,masked:true},now);
  assert.equal(masked.priority,false);
  assert.equal(masked.hit,'');
  assert.equal(masked.next,'');
});
