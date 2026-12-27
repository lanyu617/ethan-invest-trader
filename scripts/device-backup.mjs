import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {databaseClient} from './lib/database-client.mjs';

async function migrate(mode){
  assert.ok(['--validate','--install'].includes(mode));
  const client=await databaseClient();
  try{
    await client.connect();
    await client.query('begin');
    await client.query(await readFile(new URL('../supabase/device-backup.sql',import.meta.url),'utf8'));
    for(const role of ['anon','authenticated','service_role']){
      const {rows}=await client.query(`select
        has_table_privilege($1::name,'trader_device.copies','select,insert,update,delete') as direct,
        has_function_privilege($1::name,'public.ethan_device_copy(text,text,uuid,text)','execute') as rpc`,[role]);
      assert.deepEqual(rows[0],{direct:false,rpc:role==='service_role'});
    }
    await client.query('savepoint test_devices');
    const owner=randomUUID(),payload='a'.repeat(110);
    const rpc=async(action,version=null,who=owner)=>(await client.query(
      'select public.ethan_device_copy($1,$2,$3,$4) response',[who,action,version,payload])).rows[0].response;
    const first=await rpc('save');
    assert.ok(first.revision && !first.envelope);
    assert.deepEqual(await rpc('info'),first);
    assert.equal((await rpc('read')).envelope,payload);
    assert.deepEqual(await rpc('read',null,randomUUID()),{});
    assert.equal(await rpc('save'),null);
    const next=await rpc('save',first.revision);
    assert.notEqual(next.revision,first.revision);
    assert.equal(await rpc('remove',first.revision),null);
    assert.deepEqual(await rpc('remove',next.revision),{});
    assert.deepEqual(await rpc('read'),{});
    await client.query('rollback to test_devices');
    await client.query(mode==='--install'?'commit':'rollback');
    console.log(mode,'Passed device backup isolation, conflict, restore and privilege checks.');
  }catch(e){
    await client.query('rollback').catch(()=>{});
    throw e;
  }finally{await client.end();}
}
migrate(process.argv[2]).catch(e=>{console.error(e.code||e.name,e.position||'',e.routine||'');process.exitCode=1;});
