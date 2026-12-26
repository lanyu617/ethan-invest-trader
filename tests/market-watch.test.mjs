import test from 'node:test';
import assert from 'node:assert/strict';
import { alertSlot, isReviewSlot } from '../src/ai/market-alert.ts';
import { dailyRequestId, openReview, sealReview } from '../src/server/scheduled-review.ts';
import { freshState } from '../src/core.ts';
import { isTradingDay } from '../src/ai/market-session.ts';
import { runWatch, scanMarket, summarize } from '../src/server/market-watch.ts';

const day='2026-12-14', at=Date.parse(day+'T15:30:00Z');
const slot=alertSlot(at);
const claim={slot:day+' 10:30',preferences:null,previous:99};
function data(time=at) {
  const stamp=new Date(time).toISOString();
  const bars=[];
  for(let t=at-86400000;bars.length<60;t-=86400000) {
    const d=new Date(t).toISOString().slice(0,10);
    if(isTradingDay(d)) bars.unshift({at:d+'T21:00:00Z',open:100,close:100,low:98,high:102,volume:100});
  }
  const quote={at:stamp,price:101,bars,marks:bars.map(b=>({at:b.at,price:b.close})),splits:[],
    session:{start:day+'T14:30:00Z',end:day+'T21:00:00Z'}};
  const plan={asOf:stamp,day,orders:[{side:'buy',price:90,id:'buy-9000'},{side:'sell',price:98,id:'sell-9800'}],
    expiresAt:new Date(time+900000).toISOString()};
  return {quote,masked:false,data:{dayPlan:plan}};
}
function setup() {
  const events=[],messages=[];
  const deps={
    now:()=>at,scan:async()=>data(),
    work:async(op,payload)=>{
      events.push({op,payload});
      if(op==='claim')return claim;
      if(op==='record')return ['old','ok','broken'].map(endpoint=>({endpoint}));
      return true;
    },
    send:async({endpoint},message)=>{
      messages.push(message);
      if(endpoint==='broken') throw Error('isolated');
      return endpoint==='old'?'expired':'sent';
    },
    remove:async endpoint=>events.push({op:'remove',endpoint})
  };
  return {events,messages,deps};
}

test('threshold-only push filters delivery, preserves recording, paper runs and privacy',async()=>{
  for(const [above,masked,source,expected] of [[102,false,'嘉信实时',0],[101,false,'嘉信实时',3],[101,true,'嘉信实时',3],[101,false,'嘉信延迟',0]]){
    const {deps,events,messages}=setup();
    const reading=data();
    reading.alerts={mode:'hits',above,below:null,move:null};
    reading.quote.source=source;
    reading.masked=masked;
    deps.scan=async()=>reading;
    let tracked=0;
    deps.track=async()=>{tracked++;return 'saved';};
    assert.equal(await runWatch(deps),200);
    assert.equal(tracked,1);
    assert.equal(messages.length,expected);
    assert(events.some(e=>e.op==='record'));
    assert.equal(events.at(-1).op,'done');
    if(expected) assert.equal(messages[0].title.includes('达到上方价格'),!masked);
  }
});

test('automatic scan reads the ledger once, uses the free research plan and never reserves model spend',async t=>{
  t.mock.method(Date,'now',()=>at);
  const calls=[],state=freshState(),{quote}=data();
  state.ledger=[{id:'fund',kind:'cash',at:'2026-01-05T16:00:00Z',price:10000,shares:0,fee:0,note:''}];
  const source={store:async op=>{calls.push(op);return {state};},market:async args=>{assert(args.force);return quote;}};
  const scan=await scanMarket(null,source);
  assert(scan.data.dayPlan.orders.length>0);
  assert.equal(scan.data.research.buyShares,65);
  assert.equal(scan.masked,false);
  assert(!scan.data.cost && !scan.data.content);
  state.preferences.mask=true;
  const limited=await scanMarket({risk:{reserveCash:10000,maxLossPct:15,maxPositionPct:90}},source);
  assert.equal(limited.data.research.buyShares,0);
  assert(limited.masked);
  assert.deepEqual(calls,['state_get','state_get']);
});

test('ticket consumed before scan, unique record committed before sending, delivery failures are isolated',async()=>{
  const {events,messages,deps}=setup();
  assert.equal(await runWatch(deps),200);
  assert.deepEqual(events.map(e=>e.op),['claim','record','remove','done']);
  assert.equal(events[2].endpoint,'old');
  assert.deepEqual(events.at(-1).payload,{preview:true,quote:true,sent:1,failed:1,expired:1});
  assert.equal(messages.length,3);
  assert.match(messages[0].title,/较昨收 \+1.00%/);
  assert.match(messages[0].body,/较上次 \+2.02%/);
  assert.match(messages[0].body,/限价买/);
  assert.match(messages[0].body,/止盈卖/);
  assert.deepEqual(Object.keys(events[1].payload).sort(),['at','body','price','quoteAt','tag','title']);
  for(const step of ['claim','record']) {
    const x=setup(),work=x.deps.work;
    x.deps.work=op=>op===step?null:work(op);
    assert.equal(await runWatch(x.deps),step==='claim'?401:200);
    assert.equal(x.messages.length,0);
  }
});

test('only the one-hour slot can buy a review in summer, winter and on a short day',()=>{
  for(const start of ['2026-07-06T13:30:00Z','2026-11-27T14:30:00Z','2026-12-14T14:30:00Z']) {
    for(const offset of [2,30,60,62,64,90,120,150,180,210,390]) {
      const s=alertSlot(Date.parse(start)+offset*60000);
      assert.equal(!!s && isReviewSlot(s),offset>=60 && offset<=64);
    }
  }
  assert.match(dailyRequestId(day),/^[a-f0-9-]{14}4[a-f0-9-]{4}8[a-f0-9-]{16}$/);
  assert.notEqual(dailyRequestId(day),dailyRequestId('2026-12-15'));
});

function paidFixture(t,{verdict='observe',masked=false,allow=true,changed=false}={}) {
  t.mock.method(Date,'now',()=>at);
  const env={OPENAI_API_KEY:'test-only',OPENAI_MODEL:'gpt-6.2-sol',APP_SESSION_SECRET:'test-secret'.repeat(8)};
  for(const [k,v] of Object.entries(env)) {
    const prior=process.env[k];
    process.env[k]=v;
    t.after(()=>{if(prior===undefined)delete process.env[k];else process.env[k]=prior;});
  }
  const x=setup(),actions=[],requests=[],symbols=[],state=freshState();
  const work=x.deps.work;
  state.preferences.mask=masked;
  state.ledger=[{id:'fund',kind:'cash',at:'2026-01-05T16:00:00Z',price:10000,shares:0,fee:0,note:'private note'}];
  const task={...claim,aiEnabled:true,observations:[
    {at:day+'T14:32:00Z',price:99.31},{at:day+'T15:00:00Z',price:99.83},
    {at:day+'T15:45:00Z',price:12345}
  ]};
  const source={
    market:async ({symbol})=>{symbols.push(symbol);return data().quote;},
    store:async(op,args)=>{
      actions.push({op,args});
      if(op==='state_get') return {state};
      if(op==='ai_reserve')return {ok:allow};
      if(op==='ai_settle')return true;
      if(op==='ai_status')return {remaining:98000000};
      throw Error('Unexpected operation');
    },
    fetch:async (_,options)=>{
      const body=JSON.parse(options.body);
      requests.push(body);
      if(changed)state.ledger[0].price++;
      const result=body.tools?{events:[]}:{summary:'private report',regime:'震荡',evidence:['账户状态'],
        evidenceRefs:['ACCOUNT'],portfolio:'核对',risks:['波动'],nextStep:'核对',verdict,reason:'测试依据'};
      return Response.json({status:'completed',usage:{input_tokens:50,output_tokens:80},
        output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}]});
    }
  };
  x.deps.seal=r=>sealReview('test',r);
  x.deps.scan=p=>scanMarket(p,source);
  x.deps.work=async(op,payload)=>{
    const response=await work(op,payload);
    if(op==='claim')return task;
    if(op==='ai_finish')return {...payload.preferences,verdictAt:payload.preferences.asOf};
    return response;
  };
  return {...x,actions,requests,symbols,task};
}

test('scheduled review uses one snapshot, public news first, one reservation, encrypted report, one push per device',async t=>{
  const {deps,events,messages,actions,requests,symbols}=paidFixture(t);
  const ticks=[];
  deps.track=async input=>{ticks.push(input);return 'saved';};
  assert.equal(await runWatch(deps),200);
  assert.equal(ticks.length,1);
  assert.deepEqual(Object.keys(ticks[0]).sort(),['day','decision','now','observed','qqq','slot','tqqq']);
  assert.equal(ticks[0].decision.verdict,'observe');
  assert.equal(ticks[0].decision.reason,'测试依据');
  assert.equal(ticks[0].decision.applied,true);
  assert.equal(events.at(-1).payload.paper,'saved');
  assert.doesNotMatch(JSON.stringify(ticks),/private note|private report/);
  assert.deepEqual(symbols,['TQQQ','QQQ','SPY']);
  assert.deepEqual(actions.map(a=>a.op),['state_get','ai_reserve','ai_settle','ai_status','state_get']);
  assert.equal(actions[1].args.request_id,dailyRequestId(day));
  assert.equal(actions[1].args.amount,9000000);
  assert.equal(requests.length,2);
  assert(requests[0].tools);
  assert.doesNotMatch(requests[0].input,/99\.31|private note|10000/);
  assert.match(requests[1].input,/TQQQ_SAMPLE_1.*99\.31.*99\.83/);
  assert.doesNotMatch(requests[1].input,/12345|private note/);
  assert.deepEqual(events.map(e=>e.op),['claim','ai_begin','ai_finish','record','remove','done']);
  const {preferences,sealed}=events[2].payload;
  assert(preferences.holdBuys);
  const report=openReview('test',day,sealed);
  assert.equal(report.dayPlan.verdict,'observe');
  assert(!report.dayPlan.orders.some(o=>o.side==='buy'));
  assert.equal(openReview('other',day,sealed),null);
  assert.equal(openReview('test','2026-12-15',sealed),null);
  assert.equal(openReview('test',day,'xxxx'+sealed.slice(4)),null);
  assert.doesNotMatch(JSON.stringify([events[3],messages]),/private report|sealed|snapshot|股数|限价买|测试依据/);
  assert.equal(messages.length,3);
  assert.match(messages[0].title,/AI 建议观察/);
  assert.match(messages[0].body,/暂缓新增/);
});

test('tracking failure is isolated, and probes and stale tickets cannot start paper trading',async()=>{
  const x=setup(),ticks=[];
  x.deps.track=async tick=>{ticks.push(tick);throw Error('Independent outage');};
  assert.equal(await runWatch(x.deps),200);
  assert.equal(x.events.at(-1).payload.paper,'failed');
  assert.equal(x.messages.length,3);
  assert.equal(ticks[0].decision.verdict,'disabled');
  const base=x.deps.work;
  for(const slot of ['probe-1',day+' 09:32']) {
    x.deps.work=(op,arg)=>op==='claim'?{...claim,slot}:base(op,arg);
    await runWatch(x.deps);
  }
  assert.equal(ticks.length,1);
});

test('zero device subscriptions still track, forced observations never become discretionary vetoes',async t=>{
  const {deps,task}=paidFixture(t);
  const ticks=[],base=deps.work;
  task.preferences={risk:{maxPositionPct:100,maxLossPct:30,reserveCash:10000}};
  deps.work=(op,arg)=>op==='record'?[]:base(op,arg);
  deps.track=async tick=>{ticks.push(tick);return 'saved';};
  await runWatch(deps);
  assert.equal(ticks.length,1);
  assert.equal(ticks[0].decision.verdict,'observe');
  assert.equal(ticks[0].decision.applied,false);
});

test('masked user still gets a private report but the notification contains only public data',async t=>{
  const x=paidFixture(t,{masked:true,verdict:'consider'});
  await runWatch(x.deps);
  assert.equal(x.events.at(-1).payload.review,'consider');
  assert.doesNotMatch(JSON.stringify(x.messages),/AI|买|卖|待挂|暂缓|股|账户/);
});

test('budget denial keeps the free plan without fabricating a model decision',async t=>{
  const x=paidFixture(t,{allow:false});
  await runWatch(x.deps);
  assert.equal(x.requests.length,0);
  assert(!x.events.some(e=>e.op==='ai_finish'));
  assert.match(x.messages[0].title,/AI 未完成/);
  assert.match(x.messages[0].body,/限价买/);
});

test('a ledger edit during review invalidates the order summary',async t=>{
  const x=paidFixture(t,{changed:true,verdict:'consider'});
  await runWatch(x.deps);
  assert.equal(x.events.at(-1).payload.review,'changed');
  assert.doesNotMatch(x.messages[0].body,/限价买|待挂/);
  assert(!x.events.some(e=>e.op==='ai_finish'));
});

test('probe, disabled account, other slots, blocked plans and lost tickets never spend',async t=>{
  const x=paidFixture(t);
  const work=x.deps.work,scan=x.deps.scan;
  for(const mode of ['probe','off','later','blocked','duplicate','stale']) {
    x.deps.now=()=>mode==='later'?at+1800000:at;
    x.deps.scan=async p=>{
      const reading=await scan(p);
      if(mode==='blocked') reading.data.dayPlan.blocked=true;
      if(mode==='stale') reading.quote.at=day+'T14:52:00Z';
      return reading;
    };
    x.deps.work=async(op,arg)=>op==='claim'?{...x.task,aiEnabled:mode!=='off',
      slot:mode==='probe'?'probe-sample':mode==='later'?day+' 11:00':claim.slot}
      :op==='ai_begin'&&mode==='duplicate'?false:work(op,arg);
    await runWatch(x.deps);
    assert.equal(x.actions.some(a=>a.op==='ai_reserve'),false,mode);
    assert.equal(x.requests.length,0,mode);
  }
});

test('holiday, duplicate, probe and stale callbacks cannot broadcast live orders',async()=>{
  const x=setup();
  x.deps.now=()=>Date.parse('2026-12-25T15:30:00Z');
  x.deps.scan=()=>assert.fail('no quote on holiday');
  await runWatch(x.deps);
  assert.deepEqual(x.events.map(e=>e.op),['claim','skipped']);
  const p=setup(),work=p.deps.work;
  p.deps.work=(op,details)=>op==='claim'?{...claim,slot:'probe-sample'}:work(op,details);
  await runWatch(p.deps);
  assert.equal(p.events[0].op,'verified');
  assert.equal(p.messages.length,0);
  const fail=setup();
  fail.deps.scan=async()=>{throw Error('No quote')};
  await runWatch(fail.deps);
  assert.equal(fail.events.at(-1).op,'retry');
  assert.equal(fail.messages.length,0);
  fail.deps.now=()=>at+4*60000;
  await runWatch(fail.deps);
  assert.match(fail.messages[0].body,/待更新/);
  assert.doesNotMatch(fail.messages[0].body,/待挂/);
});

test('same-day AI veto and marks affect reminders and roll off on the next trading day',()=>{
  const prefs={day,handledIds:['sell-9800'],holdBuys:true};
  const msg=preferences=>summarize(slot,{...claim,preferences},data(),at).message;
  assert.doesNotMatch(msg(prefs).body,/限价买|止盈卖/);
  assert.match(msg(prefs).body,/暂缓新增/);
  assert.match(msg({...prefs,day:'2026-12-11'}).body,/限价买.*止盈卖/);
  assert.doesNotMatch(msg({...prefs,holdBuys:false,conflict:true}).body,/待挂/);
});

test('closing summary compares the previous day even if today has closed, and never creates orders',()=>{
  const closeTime=Date.parse(day+'T21:00:00Z'),close=alertSlot(closeTime);
  const scan=data(closeTime);
  scan.quote.marks.push({at:close.at,price:101});
  const summary=summarize(close,claim,scan,closeTime);
  assert.equal(summary.retry,false);
  assert.match(summary.message.title,/收盘.*\+1.00%/);
  assert.doesNotMatch(summary.message.body,/待挂/);
  assert(summarize(close,claim,data(closeTime-1000),closeTime).retry);
});

test('threshold uses original sampling time, excludes stale baselines and post-close trades',()=>{
  const scan=data();
  scan.alerts={mode:'hits',above:null,below:null,move:1};
  scan.quote.source='嘉信实时';
  assert.equal(summarize(slot,claim,scan,at+150000,at).hit,'涨跌幅达标');
  scan.masked=true;
  assert.doesNotMatch(summarize(slot,claim,scan,at+150000,at).message.title,/达标/);
  scan.quote.marks.pop();
  assert.equal(summarize(slot,claim,scan,at).hit,'');
  const end=Date.parse(day+'T21:00:00Z'),close=alertSlot(end);
  scan.quote={...scan.quote,at:new Date(end+1000).toISOString(),source:'嘉信休市 / 盘外',dailySource:'Schwab'};
  scan.alerts.above=100;
  const after=summarize(close,claim,scan,end+10000);
  assert.equal(after.retry,true);
  assert.equal(after.hit,'');
  assert.doesNotMatch(after.message.title,/收盘/);
  scan.quote.marks.push({at:close.at,price:102});
  const official=summarize(close,claim,scan,end+180000);
  assert.equal(official.hit,'达到上方价格');
  assert.equal(official.price,102);
  assert.equal(official.quoteAt,close.at);
});
