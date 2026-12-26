import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { databaseClient } from './lib/database-client.mjs';

const migration=new URL('../supabase/minute-alerts.sql',import.meta.url);
async function validate(client) {
  const check=await client.query(`select
    has_function_privilege('service_role','public.ethan_minute_alert(text,uuid,text,jsonb)','execute') as service_rpc,
    exists(select 1 from (values ('anon'),('authenticated')) names(role_name)
      where has_function_privilege(role_name::name,'public.ethan_minute_alert(text,uuid,text,jsonb)','execute')) as exposed,
    exists(select 1 from (values ('anon'),('authenticated'),('service_role')) names(role_name)
      where has_table_privilege(role_name::name,'ethan_alert.crossings','select,insert,update,delete')
        or has_function_privilege(role_name::name,'ethan_alert.reserve_crossing(text,bigint,bigint,jsonb,jsonb)','execute')) as direct`);
  assert.deepEqual(check.rows[0],{service_rpc:true,exposed:false,direct:false});
  // Never contact an external service or touch an actual user's preferences.
  await client.query('savepoint isolated_checks');
  const owner=randomUUID(),other=randomUUID();
  const reserve=async(account,slot,prior)=>(await client.query(
    "select ethan_alert.reserve_crossing($1,$2,$3,'{}','{}') ok",[account,slot,prior])).rows[0].ok;
  assert.equal(await reserve(owner,100,null),true);
  assert.equal(await reserve(owner,100,100),false);
  assert.equal(await reserve(owner,101,99),false);
  assert.equal(await reserve(owner,101,100),true);
  assert.equal(await reserve(owner,100,101),false);
  assert.equal(await reserve(other,100,null),true);
  const ticket=randomUUID();
  const rpc=async op=>(await client.query("select public.ethan_minute_alert($1,$2,$3,'{}') result",
    [owner,ticket,op])).rows[0].result;
  assert.equal(await rpc('read'),null);
  await client.query("insert into ethan_minute.runs(ticket,slot,status,account) values ($1,null,'running',$2)",[ticket,owner]);
  assert.equal(await rpc('read'),null);
  assert.equal(await rpc('commit'),null);
  await client.query('rollback to isolated_checks');
}

async function main(command){
  if(!['--validate','--install'].includes(command))throw Error('Use --validate or --install');
  const client=await databaseClient();
  try {
    await client.connect();
    await client.query('begin');
    try {
      await client.query(await fs.readFile(migration,'utf8'));
      await validate(client);
      await client.query(command==='--install'?'commit':'rollback');
      console.log(command,'minute crossings verified, no devices contacted');
    } catch(e) {
      await client.query('rollback').catch(()=>{});
      throw e;
    }
  } finally {await client.end();}
}
main(process.argv[2]).catch(e=>{
  console.error('Minute alert setup failed',e.code||e.name,e.position||'',e.routine||'');
  process.exitCode=1;
});
