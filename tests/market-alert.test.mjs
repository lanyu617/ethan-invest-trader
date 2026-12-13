import assert from 'node:assert/strict';
import test from 'node:test';
import { alertMessage, alertSlot } from '../src/ai/market-alert.ts';

const slotAt = at => alertSlot(Date.parse(at));
const slot = slotAt('2026-12-14T15:00:00Z');

test('eight alerts per regular or shortened trading day, each with a five-minute callback window', () => {
  for (const [day, opening, closing, key] of [
    ['2026-03-06','14:32','21:00','16:00'],
    ['2026-03-09','13:32','20:00','16:00'],
    ['2026-11-27','14:32','18:00','13:00'],
    ['2028-07-03','13:32','17:00','13:00'],
  ]) {
    const slots = [];
    const start = Date.parse(day + 'T00:00Z');
    for (let i = 0; i < 1440; i++) {
      const s = alertSlot(start + i * 60000);
      if (s) slots.push(s);
    }
    const keys = ['09:32','10:00','10:30','11:00','11:30','12:00','12:30',key];
    assert.deepEqual(slots.map(s => s.key), keys.flatMap(k => Array(5).fill(k)));
    const at = day + 'T' + opening + ':00.000Z', end = day + 'T' + closing + ':00.000Z';
    assert.deepEqual(slots[0], { day, key:'09:32', at, end, close:false });
    assert.deepEqual(slots.at(-1), { day, key, at:end, end, close:true });
    for (const s of slots) {
      const t = Date.parse(s.at);
      assert.equal(alertSlot(t - 1), null);
      assert.deepEqual(alertSlot(t + 299999), s);
      assert.equal(alertSlot(t + 300000), null);
    }
  }
  assert.equal(slotAt('2026-12-15T01:30:00+08:00').day, '2026-12-14');
});

test('inactive on holidays, weekends and outside the schedule', () => {
  for (const day of ['2026-12-12','2026-12-13','2026-12-25','2026-11-26','2027-07-05']) {
    for (const time of ['13:32','14:32','15:00','18:00','21:00']) assert.equal(slotAt(day + 'T' + time + 'Z'), null);
  }
  assert.equal(alertSlot(NaN), null);
});

const order = (side, price, review = false) => ({ side, price, review, id:side + '-' + price, shares:54321 });
const plan = {
  day:slot.day, asOf:slot.at, expiresAt:'2026-12-14T15:15:00Z', blocked:false, reserved:987654,
  orders:[order('buy',48),order('buy',49),order('buy',49.5),order('sell',47),order('sell',45),
    order('sell',50),order('buy',46,true),order('buy',50.5)],
};
const input = { price:50, quoteAt:slot.at, prior:40, previous:51, handledIds:['buy-49.5'], plan, masked:false, holdBuys:false };

test('notification uses public prices and counts, separates reached orders and skips marked ones', () => {
  const msg = alertMessage(slot, input);
  assert.match(msg.title, /TQQQ \$50\.00.*较昨收 \+25\.00%/);
  assert.match(msg.body, /北京 23:00.*较上次 -1\.96%/);
  assert.match(msg.body, /已触价 3 笔，请核对成交/);
  assert.match(msg.body, /限价买 2 笔，最近 \$49\.00/);
  assert.match(msg.body, /止盈卖 2 笔，最近 \$47\.00/);
  assert.doesNotMatch(JSON.stringify(msg), /54321|987654|49\.50|股/);
  const nextMinute = slotAt('2026-12-14T15:01Z');
  assert.equal(alertMessage(nextMinute,input).tag, msg.tag);
  assert.notEqual(alertMessage(slotAt('2026-12-14T15:30Z'),input).tag, msg.tag);
});

test('an AI hold suppresses both new and touched buys, no order details for old or blocked plans', () => {
  for (const override of [{holdBuys:true},{plan:{...plan, verdict:'observe'}},{plan:{...plan, verdict:'avoid'}}]) {
    const {body} = alertMessage(slot,{...input,...override});
    assert.doesNotMatch(body, /限价买/);
    assert.match(body, /已触价 1 笔.*止盈卖 2 笔/);
  }
  for (const p of [undefined,{...plan,blocked:true},{...plan,day:'2026-12-11'},{...plan,expiresAt:slot.at}]) {
    assert.doesNotMatch(alertMessage(slot,{...input,plan:p}).body, /待挂|触价|笔/);
  }
  const marked = plan.orders.map(o=>o.id);
  assert.match(alertMessage(slot,{...input,handledIds:marked}).body,/暂无待挂委托/);
});

test('close is a reconciliation reminder only, masked notifications are independent of the portfolio', () => {
  const close = slotAt('2026-12-14T21:01Z');
  const message = alertMessage(close, {...input,quoteAt:close.at});
  assert.match(message.title, /收盘/);
  assert.match(message.body, /核对 Schwab 当日成交/);
  assert.doesNotMatch(message.body, /触价|待挂|笔/);
  const lagging = alertMessage(close, {...input,quoteAt:'2026-12-14T20:59:59Z'});
  assert.match(lagging.title, /最新报价/);
  assert.doesNotMatch(lagging.title, /收盘/);
  assert.match(lagging.body, /收盘价待更新/);
  for (const s of [slot,close]) {
    const masked = {...input,masked:true,quoteAt:s.at};
    assert.deepEqual(alertMessage(s,masked), alertMessage(s,{...masked,plan:undefined,handledIds:[],holdBuys:true}));
    assert.doesNotMatch(alertMessage(s,masked).body,/触价|待挂|成交|计划|暂缓|Schwab/);
  }
});

test('missing comparison prices and stale or invalid quotes do not yield invented changes or orders', () => {
  const first = alertMessage(slot,{...input,prior:null,previous:null});
  assert.doesNotMatch(first.title+first.body, /NaN|Infinity|较上次|较昨收/);
  for (const bad of [{quoteAt:'invalid'},{quoteAt:'2026-12-14T14:39Z'},{price:NaN},{price:0}]) {
    const msg = alertMessage(slot,{...input,...bad});
    assert.doesNotMatch(msg.title+msg.body,/NaN|触价|待挂|笔/);
  }
});
