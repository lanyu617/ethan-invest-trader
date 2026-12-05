// npm run test:browser (isolated Next dev server on port 4174)
// Uses an isolated temporary account and local store; never reads the real password.
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {hashPassword} from '../server/auth.mjs';
const password=randomBytes(24).toString('hex');
const dataFile=`.local-data/browser-test-${randomBytes(8).toString('hex')}.json`;
const base='http://localhost:4174';
const server=spawn(process.execPath,['node_modules/next/dist/bin/next','dev','-p','4174'],{env:{...process.env,PORT:'4174',LOCAL_DEV:'1',NODE_ENV:'development',VERCEL:'',APP_USERNAME:'test-owner',APP_PASSWORD_HASH:(await hashPassword(password)).replaceAll('$','\\$'),APP_SESSION_SECRET:randomBytes(48).toString('hex'),APP_SESSION_DAYS:'30',APP_ORIGIN:base,LOCAL_DATA_FILE:dataFile,SUPABASE_URL:'',SUPABASE_SERVICE_ROLE_KEY:'',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
let serverOutput='';server.stdout.on('data',chunk=>{serverOutput+=chunk;});server.stderr.on('data',chunk=>{serverOutput+=chunk;});
let browser,testPage;const errors=[];
try{
 const deadline=Date.now()+90000;while(true){if(server.exitCode!==null)throw Error('Next server exited: '+serverOutput);let response;try{response=await fetch(base+'/api/auth',{signal:AbortSignal.timeout(1500)});}catch{}if(response?.status===401)break;if(response?.status===503)throw Error('Isolated test configuration invalid: '+await response.text());if(Date.now()>deadline)throw Error('Server start timeout: '+serverOutput.slice(-3000));await new Promise(r=>setTimeout(r,500));}
 browser=await chromium.launch(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:'chrome',headless:true});
 const context=await browser.newContext({viewport:{width:390,height:844}});const page=await context.newPage();testPage=page;await context.route('**/api/market',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Market unavailable in test'})}));
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);await page.waitForSelector('#login-form');
 assert.equal(await page.locator('.bottom-nav').count(),0);
 assert.equal((await page.request.get(base+'/api/state')).status(),401);
 await fs.mkdir('.local-data/test-evidence/auth',{recursive:true});await page.screenshot({path:'.local-data/test-evidence/auth/login.png'});
 const login=async(p)=>{await p.locator('[name=username]').fill('test-owner');await p.locator('[name=password]').fill(password);await p.locator('#login-form [type=submit]').click();await p.waitForSelector('.bottom-nav');};
 await page.locator('[name=username]').fill('test-owner');await page.locator('[name=password]').fill('wrong');await page.locator('#login-form [type=submit]').click();await page.waitForFunction(()=>document.querySelector('#login-error')?.textContent.includes('不正确'));
 await login(page);
 console.log('PASS: login and authentication boundary');
 for(const width of [320,390,393,430]){await page.setViewportSize({width,height:width===393?852:844});for(const tab of ['decision','holdings','review','settings']){await page.locator(`.bottom-nav [data-action="nav-${tab}"]`).click();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}}
 await page.locator('.bottom-nav [data-action="nav-holdings"]').click();await page.locator('[data-action="record-trade"]').click();
 for(const [name,value] of Object.entries({shares:'60',price:'55',fee:'0'}))await page.locator(`[name=${name}]`).fill(value);
 await page.locator('[name=at]').fill('2026-01-05T22:30:00');await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 await page.locator('[data-action="record-trade"]').click();await page.locator('[name=kind]').selectOption('sell');
 for(const [name,value] of Object.entries({shares:'10',price:'60',fee:'1'}))await page.locator(`[name=${name}]`).fill(value);
 await page.locator('[name=at]').fill('2026-01-06T22:30:00');await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 assert.equal((await (await page.request.get(base+'/api/state')).json()).state.ledger.length,2);
 await page.locator('[data-action^="ledger-edit:"]').first().click();await page.locator('[name=note]').fill('edited transaction');await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 assert.equal((await(await page.request.get(base+'/api/state')).json()).state.ledger.at(-1).note,'edited transaction');
 await page.locator('[data-action="record-trade"]').click();await page.locator('[name=kind]').selectOption('dividend');await page.locator('[name=price]').fill('5');await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 await page.locator('[data-action^="ledger-delete:"]').first().click();await page.locator('#delete-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 assert.equal((await(await page.request.get(base+'/api/state')).json()).state.ledger.length,2);
 await page.locator('.bottom-nav [data-action="nav-decision"]').click();await page.locator('[data-action="manual-price"]').click();await page.locator('[name=price]').fill('65');await page.locator('#mark-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 await page.locator('[data-action="analysis"]').click();await page.locator('[data-action="close-modal"]').first().click();
 await fs.mkdir('.local-data/test-evidence/portfolio',{recursive:true});await page.screenshot({path:'.local-data/test-evidence/portfolio/overview.png',fullPage:true});
 await page.locator('.bottom-nav [data-action="nav-review"]').click();await page.locator('[data-action="profit-period:year"]').click();await page.screenshot({path:'.local-data/test-evidence/portfolio/returns.png',fullPage:true});
 await page.locator('.bottom-nav [data-action="nav-review"]').click();await page.locator('#review-note').fill('Private test note <script>not executable</script>');
 await page.locator('[data-action="market-refresh"]').click();await page.waitForFunction(()=>!document.querySelector('[data-action="market-refresh"]').disabled);
 assert.equal(await page.locator('#review-note').inputValue(),'Private test note <script>not executable</script>');
 await page.locator('[data-action="save-note"]').click();await page.waitForFunction(()=>document.querySelector('#toast')?.textContent==='笔记已保存。');
 assert.equal(await page.evaluate(()=>localStorage.getItem('ethan-invest-trader.local.v1')),null);
 const tab=await context.newPage();await tab.goto(base);await tab.waitForSelector('.bottom-nav');await tab.locator('.bottom-nav [data-action="nav-review"]').click();
 assert.equal(await tab.locator('#review-note').inputValue(),'Private test note <script>not executable</script>');
 await tab.locator('#review-note').fill('newer note');await tab.locator('[data-action="save-note"]').click();await tab.waitForFunction(()=>document.querySelector('#toast')?.textContent==='笔记已保存。');
 await page.locator('#review-note').fill('stale note');await page.locator('[data-action="save-note"]').click();await page.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('其他窗口'));
 assert.equal((await (await page.request.get(base+'/api/state')).json()).state.reviewNote,'newer note');
 assert.equal(await page.locator('#review-note').inputValue(),'stale note');
 await context.setOffline(true);assert.equal(await page.locator('#review-note').inputValue(),'stale note');await context.setOffline(false);assert.equal(await page.locator('#review-note').inputValue(),'stale note');
 await tab.locator('.bottom-nav [data-action="nav-settings"]').click();
 const download=tab.waitForEvent('download');await tab.locator('[data-action="export"]').click();await(await download).saveAs('.local-data/browser.backup.json');
 await tab.locator('[data-action="reset"]').click();await tab.locator('#reset-form [type=submit]').click();await tab.waitForSelector('#sheet',{state:'hidden'});
 await tab.locator('#backup-input').setInputFiles('.local-data/browser.backup.json');await tab.locator('#restore-form [type=submit]').click();await tab.waitForSelector('#sheet',{state:'hidden'});
 assert.equal((await(await tab.request.get(base+'/api/state')).json()).state.reviewNote,'newer note');
 const capturedCookie=(await context.cookies()).map(c=>`${c.name}=${c.value}`).join('; ');
 await tab.locator('.bottom-nav [data-action="nav-settings"]').click();await tab.locator('[data-action="logout"]').click();await tab.waitForSelector('#login-form');await page.waitForSelector('#login-form');
 assert.equal((await fetch(base+'/api/state',{headers:{cookie:capturedCookie}})).status,401);
 await page.reload();await page.waitForSelector('#login-form');assert.equal(await page.locator('.account-card').count(),0);
 await login(page);await context.setOffline(true);await page.reload();await page.getByRole('heading',{name:'当前离线'}).waitFor();assert.equal(await page.locator('.bottom-nav').count(),0);
 assert.deepEqual(errors,[]);console.log('PASS: private login, mobile pages, account/trade, notes, conflict protection, backup restore, logout across tabs, revoked cookie, offline lock.');
}catch(error){console.error('Browser runtime errors:',errors);await testPage?.screenshot({path:'.local-data/browser-failure.png'}).catch(()=>{});throw error;}
finally{await browser?.close();server.kill();await fs.unlink(dataFile).catch(()=>{});await fs.unlink('.local-data/browser.backup.json').catch(()=>{});}
