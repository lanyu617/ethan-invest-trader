import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarSlots } from '../src/lib/profit-calendar.ts';

test('daily calendar covers leap days and full months', () => {
  const slots = calendarSlots('day', '2028-02', '2028-02-10');
  assert.equal(slots.length, 29);
  assert.equal(slots.at(-1).key, '2028-02-29');
  assert.equal(calendarSlots('day', '2026-04', '2026-04-10').length, 30);
});
test('weekly calendar includes full Monday–Sunday weeks across month and year boundaries', () => {
  const april = calendarSlots('week', '2026-04', '2026-12-09');
  assert.equal(april.length, 5);
  assert.equal(april[0].start, '2026-03-30');
  assert.equal(april.at(-1).end, '2026-05-03');
  const january = calendarSlots('week', '2026-01', '2026-12-09');
  assert.equal(january[0].key, '2025-12-29 周');
  assert.equal(calendarSlots('week', '2026-03', '2026-12-09').length, 6);
});
test('monthly calendar has 12 months and annual calendar includes earlier New York trading years', () => {
  assert.equal(calendarSlots('month', '2026-04', '2026-12-09').length, 12);
  assert.deepEqual(calendarSlots('year', '2028-04', '2028-04-10').map(s => s.key), ['2026', '2027', '2028']);
  assert.deepEqual(calendarSlots('year', '2026-12', '2026-12-09').map(s => s.key), ['2026']);
  assert.deepEqual(calendarSlots('year', '2026-01', '2026-01-02', 2025).map(s => s.key), ['2025', '2026']);
});
