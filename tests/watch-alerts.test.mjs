import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {decodeState,freshState} from '../src/core.ts';
import {parseWatch} from '../src/lib/watch-alerts.ts';
import {alertEvent} from '../src/server/alert-history.ts';
import {evaluateWatch,runWatchAlerts,watchMessage} from '../src/server/watch-alerts.ts';

const now=Date.parse('2026-12-14T15:30:05Z');
const at=(minutes=0)=>now+minutes*60000;
const stamp=ms=>new Date(ms).toISOString();
const quote=(price,ms=now)=>({price,realtime:true,close:100,at:stamp(ms)});
const entry=(kind,price,shares=0)=>({kind,price,shares,id:kind,note:'',fee:0,symbol:'ABC',at:stamp(at(-30))});
function feed(ms=now,assets=1000,withdrawn=0,deposit=1000,price=110) {
  const entries=[entry('cash',deposit),entry('buy',100,2)];
  if(withdrawn)entries.push(entry('cash-out',withdrawn));
  const account={id:'holder',history:{entries},mismatch:null,liquidation:assets};
  return {view:{status:'connected',snapshot:{at:ms,accounts:[account]}},prices:{ABC:quote(price,ms),XYZ:quote(99,ms)}};
}
const rules=parseWatch({items:[{symbol:'ABC',above:105,move:10,profit:20,loss:20},{symbol:'XYZ',below:99}],
  account:{high:1000,drawdown:5}});

test('watch preferences round trip, validate bounds, preserve sort and normalize codes',()=>{
  const state=freshState();
  assert.deepEqual(decodeState(JSON.stringify(state)),state);
  state.preferences.watch=parseWatch({items:[{symbol:'  xyz  ',group:'  科技 '},{symbol:'abc',above:100}]});
  assert.deepEqual(state.preferences.watch.items.map(i=>[i.symbol,i.group]),[['XYZ','科技'],['ABC','']]);
  assert.deepEqual(decodeState(JSON.stringify(state)),state);
  for(const bad of [null,{},[],{items:[null]},{items:[{symbol:'x'},{symbol:'X'}]},
      {items:[{symbol:'BAD/'}]},{items:[{symbol:'ok',above:3,below:4}]},
      {items:[{symbol:'ok',profit:0}]},{items:[{symbol:'ok',loss:'5'}]},
      {items:[{symbol:'ok',group:'bad\n'}]},{items:[],account:{drawdown:101}},
      {items:Array.from({length:25},(_,i)=>({symbol:'A'+i}))}])assert.throws(()=>parseWatch(bad));
});

test('independent price, percentage, account and position latches rearm after a recovery and cooldown',()=>{
  const first=evaluateWatch(rules,null,feed(),now);
  assert.equal(first.hits.length,5);
  assert.match(first.hits.join(' '),/浮盈 \$20.00/);
  assert.deepEqual(evaluateWatch(rules,first.state,feed(at(1)),at(1)).hits,[]);
  const rest=evaluateWatch(rules,first.state,feed(at(2),1000,0,1000,100),at(2));
  assert.equal(evaluateWatch(rules,rest.state,feed(at(3)),at(3)).hits.length,0);
  assert.equal(evaluateWatch(rules,rest.state,feed(at(15)),at(15)).hits.length,3);
  const loss=evaluateWatch(rules,first.state,feed(at(1),1000,0,1000,90),at(1));
  assert.equal(loss.hits.length,1);
  assert.match(loss.hits[0],/浮亏/);
});

test('account drawdown strips external flows, skips stale or mismatched accounts, resets on a new session',()=>{
  const r=parseWatch({items:[],account:{drawdown:5}});
  const first=evaluateWatch(r,null,feed(),now);
  const transfer=evaluateWatch(r,first.state,feed(at(5),500,500),at(5));
  assert.deepEqual(transfer.hits,[]);
  const deposit=evaluateWatch(r,transfer.state,feed(at(10),1500,500,2000),at(10));
  assert.deepEqual(deposit.hits,[]);
  const down=feed(at(15),1425,500,2000);
  assert.match(evaluateWatch(r,deposit.state,down,at(15)).hits[0],/回撤 5.00%/);
  assert.deepEqual(evaluateWatch(r,deposit.state,down,at(30)).hits,[]);
  down.view.snapshot.accounts[0].mismatch='pending';
  assert.deepEqual(evaluateWatch(r,deposit.state,down,at(15)).hits,[]);
  assert.deepEqual(evaluateWatch(r,deposit.state,feed(at(1440),500),at(1440)).hits,[]);
});

test('missing, stale, future and delayed trades leave other symbols usable and do not rearm previous hits',()=>{
  for(const bad of [undefined,{...quote(110),realtime:false},quote(110,at(-3)),quote(110,at(1))]){
    const data=feed();
    data.prices.ABC=bad;
    const result=evaluateWatch(rules,null,data,now);
    assert.equal(result.hits.length,2);
    assert.doesNotMatch(result.hits.join(' '),/ABC/);
    const active=evaluateWatch(rules,null,feed(),now);
    const gap=evaluateWatch(rules,active.state,data,now);
    assert.equal(evaluateWatch(rules,gap.state,feed(at(16)),at(16)).hits.length,0);
  }
  assert.equal(evaluateWatch(rules,null,feed(),Date.parse('2026-12-14T21:00:05Z')),null);
});

test('minute worker skips unconfigured watches, atomically reserves, hides details and records actual delivery outcomes',async()=>{
  const secret=process.env.APP_SESSION_SECRET;
  process.env.APP_SESSION_SECRET='t'.repeat(64);
  try {
    let registration=null,reads=0,commits=0;
    const sent=[],events=[],removed=[];
    const io={read:async()=>registration,now:()=>now,feed:async symbols=>{
      reads++;
      assert.deepEqual(symbols,['ABC','XYZ']);return feed();
    },commit:async(_,__,payload)=>{
      commits++;
      assert.equal(payload.hit,true);
      assert.equal(payload.revision,null);
      assert.ok(payload.sealed);
      return commits===1?{devices:['ok','gone','broken'].map(endpoint=>({endpoint})),masked:true}:null;
    },send:async({endpoint},message)=>{
      sent.push(message);
      if(endpoint==='broken')throw Error('offline');
      return endpoint==='gone'?'expired':'sent';
    },record:async(_,event)=>events.push(event),remove:async(_,id)=>removed.push(id)};
    const run=()=>runWatchAlerts('demo','ticket',now,io);
    await run();
    registration={rules:parseWatch({items:[{symbol:'VIEW'}]}),revision:null,sealed:null};
    await run();
    assert.equal(reads,0);
    registration.rules=rules;
    await run();await run();
    assert.equal(sent.length,3);
    assert.doesNotMatch(JSON.stringify(sent),/ABC|XYZ|\$/);
    assert.deepEqual(removed,['gone']);
    assert.equal(events.length,1);
    assert.match(events[0].body,/ABC/);
    assert.deepEqual([events[0].sent,events[0].failed,events[0].expired],[1,1,1]);
    assert.doesNotMatch(JSON.stringify(events),/gone|broken/);
    const msg=watchMessage(['a','b','c','d'],now,false);
    assert.match(msg.body,/另有 1 项/);
    assert.equal(alertEvent('watch',msg,now,[]).sent,0);
  } finally {
    if(secret===undefined)delete process.env.APP_SESSION_SECRET;
    else process.env.APP_SESSION_SECRET=secret;
  }
});

test('worker routes alerts to a fixed same-origin inbox and ignores arbitrary tags',async()=>{
  const handlers={},windows=[],base='https://demo.invalid/';
  let url,message,task;
  const self={location:{href:base+'sw.js'},addEventListener:(name,f)=>{handlers[name]=f;},
    clients:{matchAll:async()=>windows,openWindow:async target=>{url=target;}}};
  vm.runInNewContext(await readFile(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL});
  async function click(tag) {
    handlers.notificationclick({notification:{tag,close(){}},waitUntil:pending=>{task=pending;}});
    await task;
  }
  await click('watch-123456');
  assert.equal(url,base+'?view=alerts#event-watch-123456');
  await click('watch-123?https://remote.invalid');
  assert.equal(url,base+'?view=analysis');
  windows.push({url:base,focus:async()=>{},postMessage:value=>{message=value;}});
  await click('tqqq-minute-2026-12-14-123456');
  assert.equal(message.type,'OPEN_ALERTS');
  assert.equal(message.eventId,'tqqq-minute-2026-12-14-123456');
});
