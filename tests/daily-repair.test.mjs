import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {marketTime} from '../src/ai/market-clock.mjs';
import {brokerClient} from '../src/server/schwab-client.ts';
import {repairDaily} from '../src/server/daily-repair.ts';
import {schwabService} from '../src/server/schwab.ts';
import {schwabSource} from '../src/server/broker-market.ts';
import {marketPage} from '../src/server/endpoints.ts';

const day=d=>'2026-12-'+d;
const at=(d,h=16)=>marketTime(day(d),h);
const now=Date.parse(at(22,10));
const bar=(d,close=100)=>({at:at(d),open:99,high:105,low:95,close,volume:40});
const raw=(d,close=100)=>({...bar(d,close),datetime:Date.parse(at(d,1))});
const dates=bars=>bars.map(b=>b.at.slice(0,10));
const credentials={id:'test',secret:'test'};

test('only missing holding closes are added, using neighbouring closes as adjustment checks',async()=>{
  const required=[day(17),day(18),day(21)];
  const short=[bar(18)];
  const calls=[];
  const restored=await repairDaily(short,required,async(first,last)=>{
    calls.push([first,last]);
    return [bar(16),bar(17),bar(18),bar(21)];
  });
  assert.deepEqual(calls,[[day(17),day(21)]]);
  assert.deepEqual(dates(restored),required);
  assert.deepEqual(short,[bar(18)]);
  for(const result of [[bar(17),bar(18,102)], [bar(17)], []]){
    assert.equal(await repairDaily(short,required,async()=>result),short);
  }
  assert.equal(await repairDaily(short,required,async()=>{throw Error('timeout');}),short);
  assert.equal(await repairDaily(short,[day(18)],async()=>{calls.push('wrong');}),short);
  assert.equal(await repairDaily(short,[],async()=>{calls.push('wrong');}),short);
  assert.equal(calls.length,1);
  assert.deepEqual(await repairDaily([],required,async()=>short),short);
});

test('empty ledgers check only observed sessions through the last bell and skip holidays',async()=>{
  const christmasEve={...bar(24),at:at(24,13)};
  let calls=0;
  const through=Date.parse(at(28,10));
  const missing=await repairDaily([bar(22),christmasEve],undefined,async(first,last)=>{
    calls++;
    assert.deepEqual([first,last],[day(22),day(24)]);
    return [bar(22),bar(23),christmasEve];
  },through);
  assert.deepEqual(dates(missing),[day(22),day(23),day(24)]);
  await repairDaily(missing,undefined,async()=>{calls++;},through);
  assert.equal(calls,1);
});

test('daily range checks identity and bounds, rejects conflicting, incomplete and undated candles',async t=>{
  t.mock.method(Date,'now',()=>Date.parse(at(28,10)));
  const calls=[];
  let symbol='ABC';
  const client=brokerClient(credentials,async(url,init)=>{
    calls.push([new URL(url),init.method]);
    return Response.json({symbol,candles:[raw(17),null,raw(18),raw(18,102),raw(21),raw(21),
      {...raw(22),high:1},{...raw(23),datetime:null},raw(24),raw(25),raw(26),raw(28)]});
  });
  const result=await client.dailyRange('stub','ABC',day(18),day(24));
  assert.deepEqual(dates(result),[day(21),day(24)]);
  assert.equal(result.at(-1).at,at(24,13));
  const [[url,method]]=calls;
  assert.equal(method,'GET');
  assert.equal(url.origin+url.pathname,'https://api.schwabapi.com/marketdata/v1/pricehistory');
  assert.equal(url.searchParams.has('period'),false);
  assert.equal(url.searchParams.get('frequencyType'),'daily');
  assert.equal(+url.searchParams.get('startDate'),Date.parse(at(18,0)));
  assert.equal(+url.searchParams.get('endDate'),Date.parse(at(24,13)));
  await assert.rejects(client.dailyRange('stub','ABC',day(18),day(28)));
  await assert.rejects(client.dailyRange('stub','ABC',day(25),day(24)));
  await assert.rejects(client.dailyRange('stub','ABC','2015-12-18',day(24)));
  assert.equal(calls.length,1);
  symbol='OTHER';
  await assert.rejects(client.dailyRange('stub','ABC',day(18),day(24)));
});

test('only an authorized portfolio repair queries a second range, cached independently from simulation history',async t=>{
  t.mock.method(Date,'now',()=>now);
  let record={sealed:null};
  const db=async(op,_,payload)=>{
    if(op==='lock'||op==='read')return record;
    if(op==='save')record=payload;
    return true;
  };
  const activity=(d,type,netAmount,transferItems=[])=>({type,status:'VALID',activityId:d,time:at(d,10),tradeDate:day(d),netAmount,transferItems});
  const leg=amount=>[{amount,price:100,instrument:{assetType:'EQUITY',symbol:'ABC'}}];
  const calls=[];
  const request=async(url,init)=>{
    const {pathname,searchParams}=new URL(url);
    if(pathname==='/v1/oauth/token')return Response.json({access_token:'test',refresh_token:'test',expires_in:1800});
    if(pathname.endsWith('/accountNumbers'))return Response.json([{accountNumber:'123456',hashValue:'hash'}]);
    if(pathname.endsWith('/accounts'))return Response.json([{securitiesAccount:{
      accountNumber:'123456',type:'CASH',currentBalances:{cashBalance:200,liquidationValue:200},positions:[],
    }}]);
    if(pathname.endsWith('/transactions'))return Response.json([activity(16,'WIRE_IN',200),activity(17,'TRADE',-100,leg(1)),activity(21,'TRADE',100,leg(-1))]);
    if(pathname.endsWith('/orders'))return Response.json([]);
    if(pathname.endsWith('/quotes'))return Response.json({});
    const range=searchParams.has('startDate');
    calls.push([init.method,searchParams.get('symbol'),range]);
    return Response.json({symbol:'ABC',candles:range?[raw(17),raw(18)]:[raw(18)]});
  };
  const service=schwabService(randomBytes(32),db,request);
  await service.login(credentials,'stub');
  const view=await service.sync('refresh');
  assert.equal(view.snapshot.accounts[0].mismatch,null);
  const source=schwabSource(await service.feed(undefined,0,['ABC']));
  await assert.rejects(marketPage(source,0,[],['OTHER']),/账户已更新/);
  assert.equal(calls.length,0);
  const page=await marketPage(source,0,[],['ABC']);
  assert.deepEqual(dates(page.assets.ABC.marks),[day(17),day(18)]);
  assert.deepEqual(calls,[['GET','ABC',false],['GET','ABC',true]]);
  const normal=await service.feed(undefined,0);
  assert.deepEqual(dates(await normal.daily('ABC')),[day(17),day(18)]);
  assert.equal(calls.length,2);
  const simulation=await service.feed(['ABC']);
  assert.deepEqual(dates(await simulation.daily('ABC',true)),[day(18)]);
  assert.equal(calls.length,3);
});
