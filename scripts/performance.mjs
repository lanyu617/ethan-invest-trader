import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { loadDatabaseEnvironment } from './lib/database-environment.mjs';

const migration=new URL('../supabase/performance.sql',import.meta.url);

async function connection() {
  loadDatabaseEnvironment();
  const project=new URL(process.env.SUPABASE_URL).hostname.split('.')[0];
  const host=process.env.SUPABASE_DB_HOST || 'db.'+project+'.supabase.co';
  const pooler=/^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(host);
  if(!/^[a-z0-9]+$/.test(project) || (!pooler && host!=='db.'+project+'.supabase.co')) throw Error('Unrecognized Supabase database host');
  const ca=process.env.SUPABASE_DB_CA_FILE ? await fs.readFile(process.env.SUPABASE_DB_CA_FILE,'utf8') : undefined;
  return new Client({
    host, port:Number(process.env.SUPABASE_DB_PORT || 5432), database:'postgres',
    user:pooler?'postgres.'+project:'postgres', password:process.env.SUPABASE_DATABASE_PASSWORD,
    ssl:{rejectUnauthorized:true,...(ca?{ca}:{})}, connectionTimeoutMillis:15000
  });
}

// The caller holds the migration transaction. No sample rows survive either mode.
export async function verifyPerformance(client,sql) {
  const rights=await client.query(`select public.ethan_performance('ready','check','{}') ready,
    has_function_privilege('anon','public.ethan_performance(text,text,jsonb)','execute') anonymous_rpc,
    has_function_privilege('authenticated','public.ethan_performance(text,text,jsonb)','execute') signed_in_rpc,
    has_function_privilege('service_role','public.ethan_performance(text,text,jsonb)','execute') server_rpc,
    exists(select 1 from (values ('anon'),('authenticated'),('service_role')) roles(role_name)
      where has_schema_privilege(role_name::name,'ethan_paper','usage')
         or has_table_privilege(role_name::name,'ethan_paper.engines','select,insert,update,delete')
         or has_table_privilege(role_name::name,'ethan_paper.sessions','select,insert,update,delete')) direct_access`);
  assert.deepEqual(rights.rows[0],{ready:true,anonymous_rpc:false,signed_in_rpc:false,server_rpc:true,direct_access:false});
  await client.query('savepoint simulated_accounts');
  const first='fixture-'+randomUUID(), other='fixture-'+randomUUID();
  const rpc=async(op,payload={},account=first)=>(await client.query(
    'select public.ethan_performance($1,$2,$3::jsonb) as result',[op,account,JSON.stringify(payload)]
  )).rows[0].result;
  const days=Array.from({length:31},(_,i)=>{
    const day='2026-01-'+String(i+1).padStart(2,'0');
    return {day,point:{day,value:i},detail:{day,order:i},bars:[{open:i+1}]};
  });
  const initial={revision:0,state:{phase:1},days:days.slice().reverse()};
  assert.deepEqual(await rpc('read'),{revision:0,state:null});
  assert.equal(await rpc('save',initial),true);
  assert.equal(await rpc('save',initial),false);
  await client.query(sql);
  assert.deepEqual(await rpc('read'),{revision:1,state:{phase:1}});
  assert.deepEqual(await rpc('history',{},other),{points:[],details:[]});
  assert.equal(await rpc('detail',{day:days[0].day},other),null);
  assert.equal(await rpc('save',{revision:0,state:{other:true},days:[days[0]]},other),true);
  assert.equal(await rpc('save',{revision:1,state:{phase:2},days:[]}),true);
  const replacement={...days[0],point:{value:42},detail:{order:42},bars:[]};
  const update={revision:2,state:{phase:3},days:[replacement]};
  assert.equal(await rpc('save',update),true);
  assert.equal(await rpc('save',{...update,days:[days[0]],state:{stale:true}}),false);
  // An invalid row in a batch must not advance the revision or update its siblings.
  await client.query('savepoint invalid_row');
  await assert.rejects(rpc('save',{revision:3,state:{bad:true},days:[days[0],{...days[1],bars:{}}]}),{code:'23514'});
  await client.query('rollback to savepoint invalid_row');
  assert.deepEqual(await rpc('read'),{revision:3,state:{phase:3}});
  assert.deepEqual(await rpc('detail',{day:replacement.day}),{detail:replacement.detail,bars:[]});
  assert.deepEqual(await rpc('detail',{day:days[0].day},other),{detail:days[0].detail,bars:days[0].bars});
  assert.deepEqual(await rpc('history'),{
    points:[replacement.point,...days.slice(1).map(d=>d.point)],
    details:days.slice(1).reverse().map(d=>d.detail)
  });
  await client.query('rollback to savepoint simulated_accounts');
}

async function status(client) {
  const installed=(await client.query("select to_regprocedure('public.ethan_performance(text,text,jsonb)') is not null as installed")).rows[0].installed;
  if(!installed) return {ready:false};
  const {rows}=await client.query(`select public.ethan_performance('ready','check','{}') ready,
    (select count(*)::int from ethan_paper.engines) accounts,
    (select count(*)::int from ethan_paper.sessions) sessions`);
  return rows[0];
}

async function main(command) {
  if(!['--validate','--install','--status'].includes(command)) throw Error('Unexpected mode');
  const client=await connection();
  try {
    await client.connect();
    if(command==='--status') return console.log(await status(client));
    const sql=await fs.readFile(migration,'utf8');
    await client.query('begin');
    await client.query(sql);
    await verifyPerformance(client,sql);
    const counts=await status(client);
    await client.query(command==='--install'?'commit':'rollback');
    console.log(command,{...counts,verified:true});
  } catch(error) {
    await client.query('rollback').catch(()=>{});
    throw error;
  } finally { await client.end(); }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main(process.argv[2]||'--status').catch(error=>{
    console.error('Simulation setup failed',error.code||error.name,error.position||'',error.routine||'');
    process.exitCode=1;
  });
}
