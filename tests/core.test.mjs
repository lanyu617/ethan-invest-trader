import {test} from 'node:test';
import assert from 'node:assert/strict';
import {freshState,DEFAULT_STRATEGY,validateAccount,validateStrategy,decodeState} from '../src/core.ts';
// Legacy snapshots remain importable; new trades use portfolio.ts.
const account=()=>({shares:60,avgCost:55.6,cashTotal:8000,settledCash:6000,costSource:'fills',orders:'none',orderNote:'',anchorPrice:59,filledTranches:2,firstBuyDate:'2026-01-05',verifiedAt:'2026-01-06T12:00:00Z',updatedAt:'2026-01-06T12:00:00Z',source:'confirmed'});
test('initial state contains no fabricated personal account or trades',()=>{const s=freshState();assert.equal(s.account,null);assert.deepEqual(s.trades,[]);assert.equal(s.mode,'manual');});
test('unknown cash differs from zero',()=>{assert.equal(validateAccount({...account(),cashTotal:null,settledCash:null}),null);assert.equal(validateAccount({...account(),cashTotal:0,settledCash:0}),null);assert.ok(validateAccount({...account(),cashTotal:null,settledCash:0}));});
test('settled amount is a subset, not an extra asset',()=>{assert.ok(validateAccount({...account(),cashTotal:100,settledCash:101}));});
test('held stock may have an unknown cost, but not zero cost',()=>{assert.equal(validateAccount({...account(),avgCost:null}),null);assert.ok(validateAccount({...account(),avgCost:0}));});
test('NaN and negative numbers are rejected',()=>{assert.ok(validateAccount({...account(),shares:NaN}));assert.ok(validateAccount({...account(),cashTotal:-1}));});
test('bad ladder parameters are rejected',()=>{assert.ok(validateStrategy({...DEFAULT_STRATEGY,tranches:20,spacingPct:10}));});
test('malformed backup rejected without a write',()=>{assert.throws(()=>decodeState('{"schema":99}'));assert.throws(()=>decodeState('{not json}'));});

const legacyTrade=()=>({id:'legacy-1',side:'buy',shares:10,price:50,fee:1,at:'2026-01-06T13:00:00Z',tranche:3,note:'test',recordedAt:'2026-01-06T14:00:00Z',realized:null,feeUnknown:false,warning:'',before:account(),after:{...account(),shares:70,avgCost:54.814286,cashTotal:7499,settledCash:5499,source:'calculated',updatedAt:'2026-01-06T13:00:00Z'}});
test('legacy backup round trip preserves account and transaction snapshots',()=>{const s=freshState();s.account=account();s.trades=[legacyTrade()];assert.deepEqual(decodeState(JSON.stringify(s)),s);});
test('corrupt account nested in imported transaction rejected',()=>{const s=freshState();const r=legacyTrade();r.before.shares=-5;s.trades=[r];assert.throws(()=>decodeState(JSON.stringify(s)));});
