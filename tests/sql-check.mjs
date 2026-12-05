// Optional SQL verification: npm install --no-save --package-lock=false @electric-sql/pglite
import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const db=new PGlite();
try{
 await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
 const sql=await fs.readFile('supabase/schema.sql','utf8');await db.exec(sql);await db.exec(sql);
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.result;
 assert.deepEqual(await q('select public.ethan_state_get() as result'),{state:null,version:0});
 assert.equal((await q("select public.ethan_state_save(0,'{\"note\":\"hello\"}'::jsonb) as result")).version,1);
 assert.equal(await q("select public.ethan_state_save(0,'{}'::jsonb) as result"),null);
 await q('select public.ethan_session_create($1,$2,$3) as result',['token','account',Date.now()+100000]);
 assert.equal((await q("select public.ethan_session_get('token') as result")).account_key,'account');
 await q("select public.ethan_session_delete('token') as result");assert.equal(await q("select public.ethan_session_get('token') as result"),null);
 for(let i=0;i<10;i++)assert.equal(await q('select public.ethan_login_attempt() as result'),true);
 assert.equal(await q('select public.ethan_login_attempt() as result'),false);
 await db.exec('set role anon');await assert.rejects(db.query('select public.ethan_state_get()'));await assert.rejects(db.query('select * from public.ethan_state'));
 await db.exec('reset role; set role authenticated');await assert.rejects(db.query('select public.ethan_state_get()'));
 await db.exec('reset role; set role service_role');assert.equal((await q('select public.ethan_state_get() as result')).version,1);
 console.log('PASS: SQL installs twice; version check, sessions, shared throttle; anon/authenticated denied; service_role allowed.');
}finally{await db.close();}
