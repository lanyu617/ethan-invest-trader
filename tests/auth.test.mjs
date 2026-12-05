import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {authEndpoint as auth,stateEndpoint as stateApi} from '../src/server/endpoints.ts';
import {hashPassword,tokenHash} from '../server/auth.mjs';
import {freshState} from '../src/core.ts';
import {store} from '../server/store.mjs';

async function call(handler,method,{cookie,origin='http://localhost:4173',data,contentType='application/json'}={}){
 const req=new Request('http://localhost:4173/api/test',{method,headers:{origin,'content-type':contentType,...(cookie?{cookie}:{})},body:data===undefined?undefined:JSON.stringify(data)});
 const response=await handler(req);return {status:response.status,headers:Object.fromEntries(response.headers),data:await response.json()};
}
test('private account API: authorization, persistence, conflicts, expiry, revocation and throttling',async()=>{
 const password=randomBytes(24).toString('hex');const hash=await hashPassword(password);
 const file=`.local-data/auth-test-${randomBytes(8).toString('hex')}.json`;
 Object.assign(process.env,{LOCAL_DEV:'1',NODE_ENV:'test',APP_ORIGIN:'http://localhost:4173',APP_USERNAME:'test-owner',APP_PASSWORD_HASH:hash,APP_SESSION_SECRET:randomBytes(48).toString('hex'),APP_SESSION_DAYS:'30',LOCAL_DATA_FILE:file});
 delete process.env.VERCEL;delete process.env.SUPABASE_URL;
 try{
  assert.equal((await call(stateApi,'GET')).status,401);
  assert.equal((await call(auth,'POST',{data:{username:'new-user',password}})).status,401);
  assert.equal((await call(auth,'POST',{data:{username:'test-owner',password:'incorrect'}})).status,401);
  assert.equal((await call(auth,'POST',{origin:'https://attacker.test',data:{username:'test-owner',password}})).status,403);
  assert.equal((await call(auth,'POST',{contentType:'text/plain',data:{username:'test-owner',password}})).status,415);
  assert.equal((await call(auth,'POST',{data:{username:'test-owner',password:'x'.repeat(5000)}})).status,413);
  const logged=await call(auth,'POST',{data:{username:'test-owner',password}});
  assert.equal(logged.status,200);assert.match(logged.headers['set-cookie'],/HttpOnly; SameSite=Strict; Max-Age=2592000/);
  assert.match(logged.headers['cache-control'],/no-store/);
  assert(Math.abs(logged.data.expiresAt-Date.now()-30*86400_000)<5000);
  const cookie=logged.headers['set-cookie'].split(';')[0];const token=cookie.split('=')[1];
  assert.equal((await call(auth,'GET',{cookie})).status,200);
  assert.equal((await call(auth,'GET',{cookie:'ethan_session='+randomBytes(32).toString('hex')})).status,401);
  const empty=await call(stateApi,'GET',{cookie});assert.deepEqual(empty.data,{state:null,version:0});
  const next=freshState();next.reviewNote='Private note <script>test</script>';
  assert.equal((await call(stateApi,'PUT',{cookie,data:{version:0,state:{schema:99}}})).status,400);
  assert.equal((await call(stateApi,'PUT',{cookie,origin:'https://attacker.test',data:{version:0,state:next}})).status,403);
  const saves=await Promise.all([call(stateApi,'PUT',{cookie,data:{version:0,state:next}}),call(stateApi,'PUT',{cookie,data:{version:0,state:freshState()}})]);
  assert.deepEqual(saves.map(x=>x.status).sort(),[200,409]);
  assert.equal((await call(stateApi,'GET',{cookie})).data.state.reviewNote,next.reviewNote);
  const db=JSON.parse(await fs.readFile(file,'utf8'));
  assert(!JSON.stringify(db).includes(password));assert(!JSON.stringify(db).includes(token));
  db.sessions[tokenHash(token)].expires_at=Date.now()-1000;await fs.writeFile(file,JSON.stringify(db));
  assert.equal((await call(stateApi,'GET',{cookie})).status,401);
  const second=await call(auth,'POST',{data:{username:'test-owner',password}});const c2=second.headers['set-cookie'].split(';')[0];
  assert.equal((await call(auth,'DELETE',{cookie:c2})).status,200);
  assert.equal((await call(stateApi,'GET',{cookie:c2})).status,401);
  const third=await call(auth,'POST',{data:{username:'test-owner',password}});const c3=third.headers['set-cookie'].split(';')[0];
  process.env.APP_SESSION_SECRET=randomBytes(48).toString('hex');
  assert.equal((await call(stateApi,'GET',{cookie:c3})).status,401);
  for(let i=0;i<10;i++)await call(auth,'POST',{data:{username:'test-owner',password:'bad'}});
  assert.equal((await call(auth,'POST',{data:{username:'test-owner',password}})).status,429);
  process.env.VERCEL='1';process.env.APP_ORIGIN='https://private.example';
  await assert.rejects(store('state_get'),/云端存储尚未配置/);
  // Verify the production adapter uses only server credentials and secure cookies.
  process.env.SUPABASE_URL='https://database.example';process.env.SUPABASE_SERVICE_ROLE_KEY='test-service-key';
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
   assert.match(String(url),/^https:\/\/database\.example\/rest\/v1\/rpc\/ethan_/);
   assert.equal(options.headers.apikey,'test-service-key');
   return new Response('true',{status:200});
  };
  try{const prod=await call(auth,'POST',{origin:'https://private.example',data:{username:'test-owner',password}});assert.equal(prod.status,200);assert.match(prod.headers['set-cookie'],/^__Host-ethan_session=/);assert.match(prod.headers['set-cookie'],/; Secure$/);}
  finally{globalThis.fetch=originalFetch;}
 }finally{await fs.unlink(file).catch(()=>{});delete process.env.VERCEL;}
});
