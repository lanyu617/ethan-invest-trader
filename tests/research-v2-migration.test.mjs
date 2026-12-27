import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { migrateResearchV2 } from '../scripts/migrate-research-v2.mjs';

// Never load environment files, credentials, the project's database client,
// published snapshots or market data. All client calls below stay in memory.
const ddl = await readFile(new URL('../supabase/research-v2.sql', import.meta.url), 'utf8');
const preflight = ['schema_free','names_free','roles_present','can_create','languages','jsonpath_supported'];
const permissions = ['no_overloads','fixed_functions','rpc_access','only_service','rpc_visible','private_objects','rls'];
const yes = keys => Object.fromEntries(keys.map(k => [k,true]));
function recordingClient(failed) {
  const calls = [];
  return { calls, async query(sql, params) {
    calls.push({ sql, params });
    if (sql === ddl && failed === 'ddl') throw Error('DDL_FAILED');
    let row;
    if (sql.includes('as schema_free')) row = yes(preflight);
    if (sql.includes('as fixed_functions')) row = yes(permissions);
    if (sql.includes('as empty_latest')) row = { empty_latest:true };
    if (sql.includes('as accepted')) row = { accepted:true };
    if (sql.includes('as no_nonce')) row = { no_nonce:true, no_snapshot:true };
    if (row && Object.hasOwn(row, failed)) row[failed] = false;
    return { rows:row ? [row] : [] };
  } };
}

test('no flags or --check is a read-only preflight, --verify is read-only, unknown arguments cannot write',async()=>{
  for (const args of [[],['--check'],['--verify']]) {
    const client = recordingClient();
    const result = await migrateResearchV2(client,args);
    assert.deepEqual(result,yes(args[0]==='--verify' ? [...permissions,'empty_latest'] : preflight));
    assert.equal(client.calls[0].sql,'begin read only');
    assert.equal(client.calls.at(-1).sql,'rollback');
    assert.ok(client.calls.every(({sql})=>sql!==ddl && !/advisory_xact_lock|as accepted|^commit/i.test(sql)));
  }
  for (const args of [['apply'],['--APPLY'],['--apply','--check'],['--verify','--apply']]) {
    const client = recordingClient();
    await assert.rejects(migrateResearchV2(client,args),{code:'RESEARCH_V2_MODE'});
    assert.equal(client.calls.length,0);
  }
});

test('apply preflights under lock, verifies ACLs and rolls back the nonce before the only commit',async()=>{
  const client = recordingClient();
  const result = await migrateResearchV2(client,['--apply']);
  assert.deepEqual(result,yes([...preflight,...permissions,'empty_latest','no_nonce','no_snapshot']));
  const sql = client.calls.map(c=>c.sql);
  assert.equal(sql[0],'begin');
  assert.equal(sql.at(-1),'commit');
  assert.equal(sql.filter(s=>s===ddl).length,1);
  assert.ok(sql.findIndex(s=>s.includes('advisory_xact_lock'))<sql.findIndex(s=>s.includes('as schema_free')));
  assert.ok(sql.findIndex(s=>s.includes('as schema_free'))<sql.indexOf(ddl));
  assert.ok(sql.indexOf(ddl)<sql.findIndex(s=>s.includes('as fixed_functions')));
  const probes = client.calls.filter(c=>c.sql.includes('as accepted'));
  assert.match(probes[0].params[0],/^[a-f0-9]{32}$/);
  assert.deepEqual(probes.map(c=>c.params),[[probes[0].params[0],'ok'],[probes[0].params[0],'replay']]);
  assert.ok(sql.includes('savepoint probe_v2'));
  assert.ok(sql.indexOf('rollback to savepoint probe_v2')>sql.indexOf('savepoint probe_v2'));
  assert.ok(sql.indexOf('rollback to savepoint probe_v2')<sql.findIndex(s=>s.includes('as no_nonce')));
  assert.ok(sql.every(s=>s===ddl || !/select public\.ethan_research_publish_v2|insert into/i.test(s)));
});

test('a collision, DDL error, failed grant, bad nonce or residue rolls the transaction back',async()=>{
  for (const failed of [...preflight,'ddl',...permissions,'empty_latest','accepted','no_nonce','no_snapshot']) {
    const client=recordingClient(failed);
    await assert.rejects(migrateResearchV2(client,['--apply']),/RESEARCH_V2_|DDL_FAILED/);
    assert.equal(client.calls.at(-1).sql,'rollback');
    assert.ok(!client.calls.some(({sql})=>sql==='commit'));
    assert.equal(client.calls.some(({sql})=>sql===ddl),!preflight.includes(failed));
  }
});

test('DDL only introduces v2 objects, with private tables and three service-only RPCs',()=>{
  assert.doesNotMatch(ddl,/\bresearch_private\b|_v1\b|\b(?:drop|truncate|alter role|create or replace)\b/i);
  assert.equal(ddl.match(/enable row level security/gi)?.length,2);
  assert.equal(ddl.match(/security definer set search_path=''/gi)?.length,3);
  assert.equal(ddl.match(/grant execute on function public\.ethan_research_\w+_v2\([^)]*\) to service_role/gi)?.length,3);
  assert.match(ddl,/primary key \(owner_key,symbol,capital,window_days,trading_day,revision\)/);
  assert.match(ddl,/capital in \(500,2000,10000\)/);
  assert.match(ddl,/window_days in \(21,63,126,252\)/);
  assert.match(ddl,/order by trading_day desc,revision desc limit 1/);
  assert.match(ddl,/prior_payload-'computedAtUtc'=p_snapshot-'computedAtUtc'/);
  assert.doesNotMatch(ddl,/\b(?:update|delete from) research_private_v2\.snapshot\b/i);
});

// Synthetic cash-only sessions in Oct-Dec 2026. The latest 63 sessions used
// here cross Thanksgiving and no other market holiday. Nothing is persisted.
function fixture({symbol='TQQQ',initialCash=2000,window=21,day='2026-12-24',revision=1}={}) {
  const values=[];
  for (let t=Date.parse(day);values.length<window;t-=86400000) {
    const d=new Date(t),key=d.toISOString().slice(0,10);
    if (![0,6].includes(d.getUTCDay())&&key!=='2026-11-26') values.unshift([key,initialCash]);
  }
  const ids=['passive','trend','breakout','dip','volatility','recovery','momentum','meanReversion'];
  return {
    schemaVersion:2,kind:'historical',strategySet:'study-daily',modelVersion:'1.0.0',origin:'cash',
    currency:'USD',basis:'split-adjusted',dividends:'cash-excluded',calendarVersion:'nyse-v1',
    frequency:'daily',feeBps:10,slippageBps:0,riskFreePct:0,warmup:50,
    symbol,initialCash,window,asOfTradingDay:day,startDay:values[0][0],
    computedAtUtc:day+'T22:00:00.000Z',revision,inputHash:'c'.repeat(64),
    series:ids.map(id=>({
      id,version:'1.0.0',equity:initialCash,returnPct:0,drawdownPct:0,maxDrawdownDays:0,
      volatilityPct:0,sharpe:null,stabilityPct:0,trades:0,costs:0,exposurePct:0,
      periods:['急跌反弹','上涨','下跌','震荡'].map((name,i)=>({
        name,n:i===3?window/21:0,base:i===3?0:null,strategy:i===3?0:null,wins:0,
      })),values,
    })),
  };
}

// As with tests/sql-check.mjs, an optional local PGlite development install
// enables the actual PostgreSQL engine tests. A separate local runner may also
// import this function with an existing PGlite module, without changing npm.
export function registerResearchV2SqlTests(PGlite) {
  test('in-memory PostgreSQL checks v2 installation, transaction rollback, replay, slots and immutable revisions',async t=>{
    const db = new PGlite('memory://');
    t.after(()=>db.close());
    const client={query:(sql,params)=>sql===ddl?db.exec(sql):db.query(sql,params)};
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    assert.deepEqual(await migrateResearchV2(client),yes(preflight));
    const faulty={query:async(sql,params)=>{
      const result=await client.query(sql,params);
      if (sql===ddl) await db.exec('grant execute on function public.ethan_research_probe_v2(text,bigint) to anon');
      return result;
    }};
    await assert.rejects(migrateResearchV2(faulty,['--apply']),{code:'RESEARCH_V2_PRIVILEGES'});
    assert.deepEqual(await migrateResearchV2(client),yes(preflight));
    assert.deepEqual(await migrateResearchV2(client,['--apply']),yes([...preflight,...permissions,'empty_latest','no_nonce','no_snapshot']));
    await assert.rejects(migrateResearchV2(client,['--apply']),{code:'RESEARCH_V2_PREFLIGHT'});
    assert.deepEqual(await migrateResearchV2(client,['--verify']),yes([...permissions,'empty_latest']));
    const nonce=()=>randomBytes(16).toString('hex');
    const hash=s=>createHash('sha256').update(JSON.stringify(s)).digest('hex');
    const owner='a'.repeat(64),other='b'.repeat(64);
    const rpc=async(sql,params)=>(await db.query(sql,params)).rows[0].result;
    const latest=(who=owner,symbol='TQQQ',amount=2000,window=21)=>
      rpc('select public.ethan_research_latest_v2($1,$2,$3,$4) as result',[who,symbol,amount,window]);
    const probe=(token,skew=0)=>rpc('select public.ethan_research_probe_v2($1,floor(extract(epoch from clock_timestamp()))::bigint+$2::bigint) as result',[token,skew]);
    const publish=(s,token=nonce(),who=owner,digest=hash(s))=>
      rpc('select public.ethan_research_publish_v2($1,floor(extract(epoch from clock_timestamp()))::bigint,$2,$3,$4::jsonb) as result',
        [token,who,digest,JSON.stringify(s)]);
    for (const role of ['anon','authenticated','service_role']) {
      await db.exec('set role '+role);
      await assert.rejects(db.query('select * from research_private_v2.snapshot'),{code:'42501'});
      await assert.rejects(db.query('select * from research_private_v2.request_nonce'),{code:'42501'});
      if (role!=='service_role') {
        await assert.rejects(latest(),{code:'42501'});
        await assert.rejects(probe(nonce()),{code:'42501'});
        await assert.rejects(publish(fixture()),{code:'42501'});
      }
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    const token=nonce(),s=fixture();
    assert.deepEqual(await probe(token,-181),{status:'expired'});
    assert.deepEqual(await probe(token,181),{status:'expired'});
    assert.deepEqual(await probe(token),{status:'ok'});
    assert.deepEqual(await publish(s,token),{status:'replay'});
    assert.deepEqual(await latest(),{snapshot:null});
    assert.deepEqual(await publish(s),{status:'published'});
    assert.deepEqual(await publish(s),{status:'duplicate'});
    const recomputed={...s,computedAtUtc:'2026-12-24T22:01:00.000Z'};
    assert.deepEqual(await publish(recomputed),{status:'duplicate'});
    const conflict=nonce();
    assert.deepEqual(await publish({...recomputed,inputHash:'d'.repeat(64)},conflict),{status:'conflict'});
    assert.deepEqual(await publish(s,conflict,other),{status:'replay'});
    const changed=structuredClone(recomputed);
    changed.series[2].trades=1;
    assert.deepEqual(await publish(changed),{status:'conflict'});
    assert.deepEqual(await publish(changed,nonce(),owner,hash(s)),{status:'conflict'});
    assert.deepEqual(await latest(),{snapshot:s});
    for (const [who,symbol,amount,window] of [[other,'TQQQ',2000,21],[owner,'BRK/B',2000,21],
      [owner,'TQQQ',500,21],[owner,'TQQQ',10000,21],[owner,'TQQQ',2000,63]]) {
      assert.deepEqual(await latest(who,symbol,amount,window),{snapshot:null});
      const slot=fixture({symbol,initialCash:amount,window});
      assert.deepEqual(await publish(slot,nonce(),who),{status:'published'});
      assert.deepEqual(await latest(who,symbol,amount,window),{snapshot:slot});
    }
    const correction=fixture({revision:3});
    assert.deepEqual(await publish(correction),{status:'published'});
    assert.deepEqual(await publish(fixture({revision:2})),{status:'historical'});
    assert.deepEqual(await publish(fixture({day:'2026-12-23',revision:900})),{status:'historical'});
    assert.deepEqual(await latest(),{snapshot:correction});
    assert.deepEqual(await latest(other),{snapshot:s});
    assert.deepEqual(await latest(owner,'TQQQ',500),{snapshot:fixture({initialCash:500})});
    const retry=nonce(),next=fixture({revision:4});
    for (const fields of [{series:[]},{owner},{initialCash:501},{initialCash:'2000'},{modelVersion:'1.1.0'},
      {strategySet:'tqqq-daily'},{currency:'EUR'},{symbol:'X'},{window:22},{series:[...s.series].reverse()}]) {
      await assert.rejects(publish({...next,...fields},retry),{code:'23514'});
    }
    assert.deepEqual(await publish(next,retry),{status:'published'});
    assert.deepEqual(await probe(retry),{status:'replay'});
    assert.deepEqual(await latest(),{snapshot:next});
    await db.exec('reset role');
    const original=await db.query('select body_hash from research_private_v2.snapshot where owner_key=$1 and symbol=$2 and capital=2000 and window_days=21 and revision=1',[owner,'TQQQ']);
    assert.deepEqual(original.rows,[{body_hash:hash(s)}]);
  });
}

let engine;
try { engine=import.meta.resolve('@electric-sql/pglite'); }
catch (error) { if (error.code!=='ERR_MODULE_NOT_FOUND') throw error; }
if (engine) registerResearchV2SqlTests((await import(engine)).PGlite);
