import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const script=fs.readFileSync(new URL('../public/sw.js',import.meta.url),'utf8');
const currentCache=script.match(/const CACHE_NAME = '([^']+)'/)[1];
const obsoleteCaches=['ethan-trader-shell-0.3.0','ethan-trader-shell-0.4.0','ethan-trader-shell-0.4.1','ethan-trader-shell-0.4.2','ethan-trader-shell-0.4.3'];
function harness(){
 const handlers={};const state={paths:[],skip:0,claim:0,deleted:[],network:[]};
 const context={URL,Promise,Set,
  self:{location:{href:'https://example.test/sw.js'},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting:()=>state.skip++,clients:{claim:()=>state.claim++}},
  caches:{open:async()=>({addAll:async paths=>state.paths=paths}),keys:async()=>['unrelated-cache',...obsoleteCaches,currentCache],delete:async key=>state.deleted.push(key),match:async()=>({cached:true})},
  fetch:async req=>{state.network.push(req);throw new Error('offline');}
 };
 vm.runInNewContext(script,context);return {handlers,state};
}
test('service worker precaches public offline page, never Next pages or private data',async()=>{const {handlers,state}=harness();let p;handlers.install({waitUntil:x=>p=x});await p;assert.ok(state.paths.includes('https://example.test/offline.html'));assert.ok(state.paths.every(x=>!x.includes('/api/')&&!x.includes('/_next/')&&x!=='https://example.test/'));assert.equal(state.skip,0);});
test('service worker leaves future private API traffic alone',()=>{const {handlers}=harness();let intercepted=false;handlers.fetch({request:{method:'GET',url:'https://example.test/api/account',mode:'cors'},respondWith:()=>intercepted=true});assert.equal(intercepted,false);});
test('service worker never queues or intercepts writes',()=>{const {handlers}=harness();let intercepted=false;handlers.fetch({request:{method:'POST',url:'https://example.test/',mode:'cors'},respondWith:()=>intercepted=true});assert.equal(intercepted,false);});
test('service worker navigation fallback returns shell on simulated network failure',async()=>{const {handlers}=harness();let p;handlers.fetch({request:{method:'GET',url:'https://example.test/',mode:'navigate'},respondWith:x=>p=x});assert.equal((await p).cached,true);});
test('service worker updates require activation and delete old vanilla cache',async()=>{const {handlers,state}=harness();handlers.message({data:{type:'UNKNOWN'}});assert.equal(state.skip,0);handlers.message({data:{type:'ACTIVATE_UPDATE'}});assert.equal(state.skip,1);let p;handlers.activate({waitUntil:x=>p=x});await p;assert.deepEqual(state.deleted,obsoleteCaches.filter(k=>k!==currentCache));assert.equal(state.claim,1);});
test('Next chunks and server component requests bypass cache',()=>{const {handlers}=harness();for(const url of ['https://example.test/_next/static/chunk.js','https://example.test/?_rsc=123']){let intercepted=false;handlers.fetch({request:{method:'GET',url,mode:'cors'},respondWith:()=>intercepted=true});assert.equal(intercepted,false);}});
