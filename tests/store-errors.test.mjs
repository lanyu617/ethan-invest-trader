import {test} from 'node:test';
import assert from 'node:assert/strict';
import {store} from '../server/store.mjs';
test('storage distinguishes absent schema and invalid credentials from connectivity errors',async()=>{
 const originalFetch=globalThis.fetch;const originalEnv={...process.env};
 Object.assign(process.env,{NODE_ENV:'production',SUPABASE_URL:'https://database.example',SUPABASE_SERVICE_ROLE_KEY:'test-only-key'});
 try{
  for(const code of ['PGRST202','PGRST205']){
   globalThis.fetch=async()=>Response.json({code},{status:404});
   await assert.rejects(store('state_get'),/尚未初始化/);
  }
  globalThis.fetch=async()=>Response.json({},{status:401});await assert.rejects(store('state_get'),/凭据无效/);
  globalThis.fetch=async()=>{throw Error('Network unavailable');};await assert.rejects(store('state_get'),/暂时无法连接/);
 }finally{globalThis.fetch=originalFetch;for(const key of ['NODE_ENV','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY']){if(originalEnv[key]===undefined)delete process.env[key];else process.env[key]=originalEnv[key];}}
});
