import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmedSession, isTradingDay, settlementDay, tradingSession } from '../src/ai/market-session.ts';
import { parseChart } from '../server/market.mjs';

const sessionAt = instant => tradingSession(Date.parse(instant));

test('equity sessions follow New York DST through Beijing midnight', () => {
  for (const [day,open,close] of [
    ['2026-03-06','14:30','21:00'], ['2026-03-09','13:30','20:00'],
    ['2026-10-30','13:30','20:00'], ['2026-11-02','14:30','21:00'],
  ]) {
    const start=day+'T'+open+':00.000Z', end=day+'T'+close+':00.000Z';
    const session={day,start,end,early:false};
    assert.deepEqual(sessionAt(day+'T11:00Z'),session);
    assert.deepEqual(tradingSession(Date.parse(start)+2*3600000),session);
    assert.equal(confirmedSession(session,Date.parse(start)-1),false);
    assert.equal(confirmedSession(session,Date.parse(start)),true);
    assert.equal(confirmedSession(session,Date.parse(end)-1),true);
    assert.equal(confirmedSession(session,Date.parse(end)),false);
  }
  assert.equal(sessionAt('2026-12-15T00:30:00+08:00').day,'2026-12-14');
  assert.equal(sessionAt('2026-12-15T05:00:00+08:00').day,'2026-12-15');
  assert.equal(sessionAt('2026-12-13T22:30:00+08:00').day,'2026-12-14');
});

test('2026–2028 NYSE equity holidays and early closings match the published schedule', () => {
  const closures = {
    2026: '01-01 01-19 02-16 04-03 05-25 06-19 07-03 09-07 11-26 12-25',
    2027: '01-01 01-18 02-15 03-26 05-31 06-18 07-05 09-06 11-25 12-24',
    2028: '01-17 02-21 04-14 05-29 06-19 07-04 09-04 11-23 12-25',
  };
  const early=[];
  for (const [year,days] of Object.entries(closures)) {
    const full=[];
    for (let t=Date.parse(year+'-01-01T15:00Z');t<Date.parse((Number(year)+1)+'-01-01T15:00Z');t+=86400000) {
      const d=new Date(t), day=d.toISOString().slice(0,10);
      if ([0,6].includes(d.getUTCDay())) {
        assert.equal(isTradingDay(day),false);
      } else if (!isTradingDay(day)) {
        full.push(day.slice(5));
      } else if (tradingSession(t).early) early.push(day);
    }
    assert.deepEqual(full,days.split(' '));
  }
  assert.deepEqual(early,['2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24']);
});

test('Day closes at 13:00 ET on shortened sessions and requires matching quote metadata', () => {
  const session=sessionAt('2026-12-24T17:00Z');
  assert.equal(session.end,'2026-12-24T18:00:00.000Z');
  assert.equal(sessionAt(session.end).day,'2026-12-28');
  assert.equal(sessionAt('2028-07-03T14:00Z').end,'2028-07-03T17:00:00.000Z');
  const now=Date.parse('2026-12-24T17:00Z');
  assert.equal(confirmedSession({start:'2026-12-24T09:30:00-05:00',end:'2026-12-24T13:00:00-05:00'},now),true);
  for (const invalid of [undefined,{...session,start:'bad'},{...session,start:'2026-12-24T09:00Z'},
    {...session,end:'2026-12-24T21:00Z'},sessionAt('2026-12-23T17:00Z')]) {
    assert.equal(confirmedSession(invalid,now),false);
  }
  const holiday={start:'2026-12-25T14:30Z',end:'2026-12-25T21:00Z'};
  assert.equal(confirmedSession(holiday,Date.parse('2026-12-25T17:00Z')),false);
});

test('bank closure dates can differ from ETF trading dates', () => {
  assert.equal(isTradingDay('2026-10-12'),true);
  assert.equal(settlementDay('2026-10-09'),'2026-10-13');
  assert.equal(settlementDay('2026-11-10'),'2026-11-12');
  assert.equal(settlementDay('2028-11-09'),'2028-11-10');
  assert.equal(settlementDay('2029-11-09'),'2029-11-13');
});

test('historical bars use 13:00 ET in both daylight and standard time on short days', () => {
  for (const [day,close] of [['2027-11-26','18:00'],['2028-07-03','17:00']]) {
    const end=Date.parse(day+'T'+close+'Z');
    const chart=ms=>parseChart({chart:{result:[{
      meta:{currency:'USD',symbol:'TQQQ',regularMarketTime:ms/1000,regularMarketPrice:50},
      timestamp:[Date.parse(day+'T14:30Z')/1000],
      indicators:{quote:[{open:[49],high:[51],low:[48],close:[50],volume:[1000]}]},
    }]}});
    assert.equal(chart(end-1000).bars.length,0);
    assert.equal(chart(end).bars[0].at,new Date(end).toISOString());
  }
});
