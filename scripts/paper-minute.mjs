// Install storage with --install. After deploying the route, --enable requires
// a successful read-only callback and schedules only the paper simulation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { databaseClient } from './lib/database-client.mjs';

const name='ethan-paper-minute-v1';
const schedule='* 13-21 * * 1-5'; // Covers EDT and EST. SQL filters in New York.
const migration=new URL('../supabase/paper-minute.sql',import.meta.url);
class SetupError extends Error {}

async function checkTimezone(client) {
  const zone=(await client.query("select current_setting('cron.timezone',true) tz")).rows[0].tz;
  if(zone && !['GMT','UTC','Etc/UTC'].includes(zone)) throw new SetupError('Non UTC scheduler');
}

// Runs inside the migration transaction. Rolling back this savepoint also
// discards the pg_net queue entry, so validation never calls the production app.
export async function verifyPaperMinute(client) {
  await checkTimezone(client);
  const {rows}=await client.query(`select
    has_function_privilege('anon','public.ethan_paper_minute(text,text,uuid,jsonb)','execute') anonymous_rpc,
    has_function_privilege('authenticated','public.ethan_paper_minute(text,text,uuid,jsonb)','execute') signed_in_rpc,
    has_function_privilege('service_role','public.ethan_paper_minute(text,text,uuid,jsonb)','execute') server_rpc,
    exists(select 1 from (values ('anon'),('authenticated'),('service_role')) roles(role_name)
      where has_schema_privilege(role_name::name,'ethan_minute','usage')
         or has_function_privilege(role_name::name,'ethan_minute.dispatch(boolean)','execute')
         or has_table_privilege(role_name::name,'ethan_minute.runs','select,insert,update,delete')) direct_access`);
  assert.deepEqual(rows[0],{anonymous_rpc:false,signed_in_rpc:false,server_rpc:true,direct_access:false});
  await client.query('savepoint dryrun');
  const owner=randomUUID(),other=randomUUID();
  const probe=(await client.query('select ethan_minute.dispatch(true) id')).rows[0].id;
  const ticket=(await client.query('select ticket from ethan_minute.runs where request_id=$1 and slot is null',[probe])).rows[0].ticket;
  const rpc=async(op,key=ticket,account=owner)=>(await client.query(
    "select public.ethan_paper_minute($1,$2,$3,'{}') result",[op,account,key])).rows[0].result;
  assert.deepEqual(await rpc('claim'),{slot:null});
  assert.equal(await rpc('claim'),null);
  assert.equal(await rpc('ok'),false);
  assert.equal(await rpc('verified',ticket,other),false);
  assert.equal(await rpc('verified'),true);
  assert.equal((await rpc('status')).at,null);
  const sample=(await client.query('insert into ethan_minute.runs(slot) values(-1) returning ticket')).rows[0].ticket;
  assert.equal((await client.query('insert into ethan_minute.runs(slot) values(-1) on conflict do nothing returning ticket')).rows.length,0);
  await client.query("update ethan_minute.runs set dispatched=now()-interval '1 minute' where ticket=$1",[sample]);
  assert.equal(await rpc('claim',sample),null);
  await client.query('update ethan_minute.runs set dispatched=now() where ticket=$1',[sample]);
  assert.deepEqual(await rpc('claim',sample),{slot:-1});
  assert.equal(await rpc('verified',sample),false);
  assert.equal(await rpc('partial',sample),true);
  assert.equal(await rpc('ok',sample),false);
  await client.query('update ethan_minute.runs set summary=$1 where ticket=$2',
    [{paper:'saved',short:'idle',derivatives:'failed',portfolio:'partial',portfolioShort:'pending',portfolioDerivatives:'duplicate'},sample]);
  const current=await rpc('status',null);
  assert.equal(current.status,'partial');
  assert.deepEqual(current.completed,[-1]);
  assert.deepEqual(Object.keys(current.lastSuccess).sort(),['paper','portfolioDerivatives','short']);
  const isolated=await rpc('status',null,other);
  assert.equal(isolated.status,null);
  assert.deepEqual(isolated.completed,[]);
  assert.deepEqual(isolated.lastSuccess,{});
  await client.query('rollback to savepoint dryrun');
}

async function probe(client) {
  const id=(await client.query('select ethan_minute.dispatch(true) id')).rows[0].id;
  for(let i=0;i<30;i++) {
    await sleep(2000);
    const {rows}=await client.query(`select r.status,r.summary,n.status_code,n.timed_out,n.error_msg is not null as network_error
      from ethan_minute.runs r left join net._http_response n on n.id=r.request_id
      where request_id=$1 and slot is null`,[id]);
    const result=rows[0];
    if(result?.status==='verified' && result.status_code===200 &&
      result.summary?.paperReady===true && result.summary?.schwabReady===true) {
      console.log('Verified production callback, paper storage and Schwab scheduler');
      return;
    }
    if(result?.status_code || result?.timed_out || result?.network_error) {
      console.error('Callback failed',result);
      throw new SetupError('Callback failed');
    }
  }
  throw new SetupError('Verification timed out');
}

async function status(client) {
  const installed=(await client.query("select to_regprocedure('public.ethan_paper_minute(text,text,uuid,jsonb)') is not null as installed")).rows[0].installed;
  if(!installed) return console.log({installed});
  console.log('Schedule',(await client.query('select jobname,schedule,active from cron.job where jobname=$1',[name])).rows);
  console.log('Recent',(await client.query(`select r.dispatched,r.slot is null as probe,r.status,r.summary,
      n.status_code,n.timed_out,n.error_msg is not null as network_error
    from ethan_minute.runs r left join net._http_response n on n.id=r.request_id
    order by r.dispatched desc limit 6`)).rows);
}

async function main(command) {
  if(!['--validate','--install','--probe','--enable','--disable','--status'].includes(command)) throw new SetupError('Unexpected mode');
  const client=await databaseClient();
  try {
    await client.connect();
    if(command==='--install'||command==='--validate') {
      await client.query('begin');
      try {
        await client.query(await fs.readFile(migration,'utf8'));
        await verifyPaperMinute(client);
        await client.query(command==='--install'?'commit':'rollback');
        console.log(command,'permissions and single-use tickets verified');
      } catch(error) {
        await client.query('rollback').catch(()=>{});
        throw error;
      }
      if(command==='--validate') return;
    } else if(command==='--probe'||command==='--enable') {
      await checkTimezone(client);
      await probe(client);
      if(command==='--enable') await client.query('select cron.schedule($1,$2,$3)',[name,schedule,'select ethan_minute.dispatch()']);
    } else if(command==='--disable') {
      await client.query('select cron.unschedule(jobid) from cron.job where jobname=$1',[name]);
    }
    await status(client);
  } finally { await client.end(); }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main(process.argv[2]||'--status').catch(error=>{
    console.error('Paper minute setup failed',error instanceof SetupError?error.message:error.code||error.name,error.position||'',error.routine||'');
    process.exitCode=1;
  });
}
