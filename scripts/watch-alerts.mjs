import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {databaseClient} from './lib/database-client.mjs';

async function check(client) {
  const flags=(await client.query(`select
    has_function_privilege('service_role','public.ethan_watch_alert(text,uuid,text,jsonb)','execute') as service_rpc,
    exists(select 1 from (values ('anon'),('authenticated')) names(role_name)
      where has_function_privilege(role_name::name,'public.ethan_watch_alert(text,uuid,text,jsonb)','execute')) as exposed,
    exists(select 1 from (values ('anon'),('authenticated'),('service_role')) names(role_name)
      where has_table_privilege(role_name::name,'ethan_alert.watch_state','select,insert,update,delete')
      or has_table_privilege(role_name::name,'ethan_alert.watch_history','select,insert,update,delete')
      or has_function_privilege(role_name::name,'ethan_alert.reserve_watch(text,bigint,bigint,text)','execute')) as direct`)).rows[0];
  assert.deepEqual(flags,{service_rpc:true,exposed:false,direct:false});
  await client.query('savepoint isolated_checks');
  const owner=randomUUID(),other=randomUUID(),ticket=randomUUID();
  const rpc=async(op,payload={},who=owner)=>(await client.query(
    'select public.ethan_watch_alert($1,$2,$3,$4) as result',[who,ticket,op,payload])).rows[0].result;
  const reserve=async(slot,prior)=>(await client.query(
    "select ethan_alert.reserve_watch($1,$2,$3,'test') ok",[owner,slot,prior])).rows[0].ok;
  assert.equal(await reserve(100,null),true);
  assert.equal(await reserve(100,100),false);
  assert.equal(await reserve(101,99),false);
  assert.equal(await reserve(101,100),true);
  assert.equal(await reserve(99,101),false);
  assert.equal(await rpc('read'),null);
  await client.query("insert into ethan_minute.runs(ticket,slot,status,account) values ($1,null,'running',$2)",[ticket,owner]);
  assert.equal(await rpc('read'),null);
  assert.equal(await rpc('commit',{hit:true}),null);
  assert.equal(await rpc('record',{id:'../foo',sealed:'test'}),null);
  assert.equal(await rpc('record',{id:'watch-1',sealed:'test'}),true);
  assert.equal(await rpc('record',{id:'watch-1',sealed:'duplicate'}),false);
  const history=await rpc('history');
  assert.deepEqual(history.events,['test']);
  assert.equal(history.lastSlot,101);
  assert.deepEqual((await rpc('history',{},other)).events,[]);
  await client.query('rollback to isolated_checks');
}

async function main(command) {
  if(!['--validate','--install'].includes(command))throw Error('Use --validate or --install');
  const client=await databaseClient();
  try {
    await client.connect();
    await client.query('begin');
    try {
      await client.query(await fs.readFile(new URL('../supabase/watch-alerts.sql',import.meta.url),'utf8'));
      await check(client);
      await client.query(command==='--install'?'commit':'rollback');
      console.log(command,'watch reservations, account isolation, delivery history and privileges verified. No device contacted.');
    } catch(error) {
      await client.query('rollback').catch(()=>{});
      throw error;
    }
  } finally {await client.end();}
}
main(process.argv[2]).catch(error=>{
  console.error('Watch setup failed',error.code||error.name,error.position||'',error.routine||'');
  process.exitCode=1;
});
