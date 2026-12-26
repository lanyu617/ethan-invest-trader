// npm run test:browser (isolated Next dev server on port 4174)
// Uses an isolated temporary account and local store; never reads the real password.
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {hashPassword} from '../server/auth.mjs';
import {book} from '../src/portfolio.ts';
import {portfolioFingerprint} from '../src/ai/types.ts';
import {checkDayPlan} from './browser_day_plan.mjs';
import {checkPush} from './browser_push.mjs';
import {checkPerformance} from './browser_performance.mjs';
import {checkSchwab} from './browser_schwab.mjs';
const password=randomBytes(24).toString('hex');
const dataFile=`.local-data/browser-test-${randomBytes(8).toString('hex')}.json`;
const base='http://localhost:4174';
const server=spawn(process.execPath,['node_modules/next/dist/bin/next','dev','-p','4174'],{env:{...process.env,PORT:'4174',LOCAL_DEV:'1',NODE_ENV:'development',VERCEL:'',APP_USERNAME:'test-owner',APP_PASSWORD_HASH:(await hashPassword(password)).replaceAll('$','\\$'),APP_SESSION_SECRET:randomBytes(48).toString('hex'),APP_SESSION_DAYS:'30',APP_ORIGIN:base,LOCAL_DATA_FILE:dataFile,SUPABASE_URL:'',SUPABASE_SERVICE_ROLE_KEY:'',NEXT_TELEMETRY_DISABLED:'1',OPENAI_API_KEY:'isolated-browser-test-key',OPENAI_MODEL:'',SCHWAB_CLIENT_ID:'',SCHWAB_CLIENT_SECRET:''},stdio:['ignore','pipe','pipe']});
let serverOutput='';server.stdout.on('data',chunk=>{serverOutput+=chunk;});server.stderr.on('data',chunk=>{serverOutput+=chunk;});
let browser,testPage;const errors=[];
try{
 const deadline=Date.now()+90000;while(true){if(server.exitCode!==null)throw Error('Next server exited: '+serverOutput);let response;try{response=await fetch(base+'/api/auth',{signal:AbortSignal.timeout(1500)});}catch{}if(response?.status===401)break;if(response?.status===503)throw Error('Isolated test configuration invalid: '+await response.text());if(Date.now()>deadline)throw Error('Server start timeout: '+serverOutput.slice(-3000));await new Promise(r=>setTimeout(r,500));}
 browser=await chromium.launch(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:'chrome',headless:true});
 const context=await browser.newContext({viewport:{width:390,height:844}});const page=await context.newPage();testPage=page;await context.route('**/api/market',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Market unavailable in test'})}));
 let aiCalls=0;
 await context.route('**/api/ai',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   const request=route.request().postDataJSON();
   if(request.preview){
     assert.equal(request.mode,'preview');assert.equal(request.risk.research,true);assert.equal(request.news,false);
     const state=(await(await page.request.get(base+'/api/state')).json()).state??{};
     return route.fulfill({json:{id:request.requestId,portfolioFingerprint:portfolioFingerprint(state),quoteAt:new Date().toISOString(),
       expiresAt:new Date(Date.now()+600000).toISOString(),research:{version:4,status:'normal',asOf:'2026-12-09',quote:50,prior:51,vol:.04,
       sma30:600,qqqClose:607,held:10,core:1,pending:20,available:300,average:60,reserved:94,buyShares:2,sellShares:0,
       reasons:[],notes:[],lots:[],orders:[{sleeve:1,center:.07,budgetPct:.7,orders:[{price:46.8,shares:2}]}]}}});
   }
   aiCalls++;assert.equal(request.mode,'short');
   assert.deepEqual(request.risk,{maxPositionPct:100,maxLossPct:30,reserveCash:0,staged:true});assert.equal(request.news,true);
   const current=(await(await page.request.get(base+'/api/state')).json()).state;
   const budget={month:'2026-12',spent:36000,reserved:0,remaining:98964000,limit:100000000,recent:[]};
   const report={plan:{version:2,action:'observe',horizonSessions:3,quoteAt:new Date().toISOString(),dailyAt:new Date().toISOString(),marketStatus:'regular',entry:50,stop:46,riskBudget:4,existingRisk:4,remainingRisk:0,maxShares:0,maxAmount:0,excessPosition:0,reasons:['新增风险额度不足'],assumptions:['风险测算测试']},id:request.requestId,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+43200000).toISOString(),model:'test-model',mode:request.mode,portfolioFingerprint:portfolioFingerprint(current),quoteAt:new Date().toISOString(),cost:36000,inputTokens:8000,outputTokens:2000,budget,snapshot:{cash:100,assets:200,maxAdditionalBuy:10,positions:[]},sources:[{title:'Test source',url:'https://www.proshares.com/'}],limitations:['测试数据，无实际 AI 调用'],content:{summary:'先观察趋势',regime:'震荡',portfolio:'测试持仓',evidence:['测试依据'],nextStep:'等待条件',risks:['测试风险'],strategies:['short'].map(kind=>({kind,verdict:'observe',reason:'先观察',trigger:'测试触发',exit:'测试退出',invalidation:'测试失效'}))}};
   report.trading={currentPositionPct:50,riskSettings:request.risk,scenarios:[{targetPct:100,actualPct:99.5,loss:20,lossPct:10,withinRisk:true,canAddNow:false}],assumptions:['测试场景，不是交易指令']};
   report.plan.version=3;
   report.plan.cycle={count:1,slots:9,priorClose:51,limit:49.47,dip:3,rebound:3,reserve:40,availableCash:60};
   report.trading.lots=[{day:'2026-12-01',price:49,shares:2,whole:2,target:50.47,eligible:true}];
   report.trading.ideas={buy:{price:null,shares:0,condition:'暂缓'},sell:{price:50.47,shares:2,condition:'等待反弹'}};
   await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(report)});
 });
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);await page.waitForSelector('#login-form');
 assert.equal(await page.locator('.bottom-nav').count(),0);
 assert.equal((await page.request.get(base+'/api/state')).status(),401);
 assert.equal((await page.request.get(base+'/api/ai')).status(),401);
 await fs.mkdir('.local-data/test-evidence/auth',{recursive:true});await page.screenshot({path:'.local-data/test-evidence/auth/login.png'});
 await page.getByLabel('显示密码').click();
 assert.equal(await page.locator('[name=password]').getAttribute('type'),'text');
 await page.getByLabel('隐藏密码').click();
 const login=async(p)=>{await p.locator('[name=username]').fill('test-owner');await p.locator('[name=password]').fill(password);await p.locator('#login-form [type=submit]').click();await p.waitForSelector('.bottom-nav');};
 await page.locator('[name=username]').fill('test-owner');await page.locator('[name=password]').fill('wrong');await page.locator('#login-form [type=submit]').click();await page.waitForFunction(()=>document.querySelector('#login-error')?.textContent.includes('不正确'));
 await login(page);
 console.log('PASS: login and authentication boundary');
 await checkSchwab(page,base);
 await checkDayPlan(browser,base,login);
 await checkPush(browser,base,login);
 // The isolated second device just saved account-wide alert preferences.
 await page.reload();await page.waitForSelector('.bottom-nav');
 await checkPerformance(browser,base,login);
 const nav=page.locator('.bottom-nav');
 const tabs=['decision','holdings','review','analysis','settings'];
 for(const width of [1366,810,320,390,393,430]){
  await page.setViewportSize({width,height:width===393?852:844});
  for(const [index,tab] of tabs.entries()){
   await nav.locator(`[data-action="nav-${tab}"]`).click();
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   assert.equal(await nav.locator('[aria-current="page"]').getAttribute('data-action'),`nav-${tab}`);
   if(width<=800)assert.equal(await nav.evaluate(el=>getComputedStyle(el).getPropertyValue('--nav-index').trim()),String(index));
  }
  if(width>800){
   assert(await nav.evaluate(el=>el.getBoundingClientRect().bottom<=el.closest('header').getBoundingClientRect().bottom),`Desktop navigation at ${width}px`);
   continue;
  }
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  assert(await nav.evaluate(el=>{
   const bar=el.getBoundingClientRect();
   return getComputedStyle(el).position==='fixed' && bar.height===66 && bar.left>0 && bar.right<innerWidth && bar.bottom<innerHeight && bar.top>innerHeight/2;
  }),`Floating navigation at ${width}px`);
  const items=nav.locator('.nav-item');
  assert.equal(await items.count(),tabs.length);
  assert(await items.evaluateAll(buttons=>buttons.every(b=>b.offsetWidth>=44 && b.offsetHeight>=44)),`Touch targets at ${width}px`);
  const last=await page.locator('.setting-row[data-action="reset"]').boundingBox();
  assert(last.y+last.height<=(await nav.boundingBox()).y,`Last setting clear of navigation at ${width}px`);
 }
 await page.locator('.bottom-nav [data-action="nav-holdings"]').click();await page.locator('[data-action="record-trade"]').click();
 for(const [name,value] of Object.entries({shares:'60',price:'55',fee:'0'}))await page.locator(`[name=${name}]`).fill(value);
 await page.locator('[name=at]').fill('2026-01-05T22:30:00');await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 await page.locator('[data-action="record-trade"]').click();await page.locator('[name=kind]').selectOption('sell');
 for(const [name,value] of Object.entries({shares:'10',price:'60',fee:'1'}))await page.locator(`[name=${name}]`).fill(value);
 // Jan 6 afternoon in New York. The ledger must still display the Jan 7 Beijing timestamp.
 await page.locator('[name=at]').fill('2026-01-07T03:30:00');await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 assert.equal((await (await page.request.get(base+'/api/state')).json()).state.ledger.length,2);
 await page.locator('[data-action^="ledger-edit:"]').first().click();await page.locator('[name=note]').fill('edited transaction');await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 assert.equal((await(await page.request.get(base+'/api/state')).json()).state.ledger.at(-1).note,'edited transaction');
 await page.locator('[data-action="record-trade"]').click();await page.locator('[name=kind]').selectOption('dividend');await page.locator('[name=price]').fill('5');await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 await page.locator('[data-action^="ledger-delete:"]').first().click();await page.locator('#delete-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 assert.equal((await(await page.request.get(base+'/api/state')).json()).state.ledger.length,2);
 const cashRecord=async(kind,amount,at)=>{await page.locator('[data-action="record-trade"]').click();await page.locator('[name=kind]').selectOption(kind);assert.equal(await page.locator('[name=shares]').count(),0);await page.locator('[name=price]').fill(amount);await page.locator('[name=at]').fill(at);await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});};
 await cashRecord('cash','8000','2026-01-04T22:30:00');
 let cashState=(await(await page.request.get(base+'/api/state')).json()).state;
 assert.equal(book(cashState.ledger).cash,5299);
 await cashRecord('cash-out','500','2026-01-07T22:30:00');
 cashState=(await(await page.request.get(base+'/api/state')).json()).state;assert.equal(book(cashState.ledger).cash,4799);
 const deposit=cashState.ledger.find(t=>t.kind==='cash');const withdrawal=cashState.ledger.find(t=>t.kind==='cash-out');
 await page.locator('[data-action="ledger-edit:'+deposit.id+'"]').click();await page.locator('[name=price]').fill('9000');await page.locator('#ledger-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 assert.equal(book((await(await page.request.get(base+'/api/state')).json()).state.ledger).cash,5799);
 await page.locator('[data-action="ledger-delete:'+withdrawal.id+'"]').click();await page.locator('#delete-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 await page.reload();await page.waitForSelector('.bottom-nav');assert.equal(book((await(await page.request.get(base+'/api/state')).json()).state.ledger).cash,6299);
 console.log('PASS: cash deposits, withdrawals, edits, deletes and persisted balance');
 await page.locator('.bottom-nav [data-action="nav-decision"]').click();await page.locator('[data-action="manual-price"]').click();await page.locator('[name=price]').fill('65');await page.locator('#mark-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 const peakRow=name=>page.getByRole('rowheader',{name,exact:true}).locator('..').locator('td');
 assert.deepEqual(await peakRow('累计最高浮盈').allTextContents(),['+$500.00','+18.18%']);
 assert.deepEqual(await peakRow('累计最高成交收益').allTextContents(),['+$49.00','+8.91%']);
 await page.locator('[data-action="manual-price"]').click();
 await page.locator('[name=price]').fill('70');
 await page.locator('[name=at]').fill('2026-01-05T23:30:00');
 await page.locator('#mark-form [type=submit]').click();await page.waitForSelector('#sheet',{state:'hidden'});
 assert.deepEqual(await peakRow('累计最高浮盈').allTextContents(),['+$900.00','+27.27%']);
 assert.deepEqual(await peakRow('累计最高成交收益').allTextContents(),['+$49.00','+8.91%']);
 const curve=page.getByRole('slider',{name:'累计收益走势'});
 // The Jan 6 partial sale has no subsequent price in that session.
 const gap=/估值缺口.*2026-01-06.*TQQQ/;
 assert.match(await page.locator('.account-summary').innerText(),gap);
 await curve.press('Home');assert.match(await curve.getAttribute('aria-valuetext'),/2026-01-05.*900/);
 await curve.press('End');assert.match(await curve.getAttribute('aria-valuetext'),/549/);
 await page.getByRole('button',{name:'1月',exact:true}).click();
 assert.equal(await curve.getAttribute('aria-valuemax'),'1');
 assert.doesNotMatch(await page.locator('.account-summary').innerText(),gap);
 await page.locator('[data-action="mask"]').click();
 await page.waitForSelector('.account-summary .profit-chart',{state:'hidden'});
 assert.deepEqual(await peakRow('累计最高浮盈').allTextContents(),['••••','••']);
 assert.deepEqual(await peakRow('累计最高成交收益').allTextContents(),['••••','••']);
 await page.locator('[data-action="mask"]').click();await curve.waitFor();
 await page.getByRole('button',{name:'成交记录',exact:true}).click();
 await page.getByRole('button',{name:'出入金',exact:true}).click();
 assert.equal(await page.locator('.trade-row').count(),1);
 await page.locator('[data-action="nav-decision"]').click();
 console.log('PASS: independent profit peaks, history inspection, chart masking and ledger filters');
 await page.locator('[data-action="analysis"]').click();await page.getByRole('heading',{name:'AI 分析',exact:true}).waitFor();
 const method=page.getByRole('group',{name:'买入方式'});
 assert.equal(await method.getByRole('radio',{name:'两仓滚雪球'}).isChecked(),true);
 assert.equal(await method.getByRole('radio').count(),3);
 await page.getByText('gpt-6.2-sol',{exact:true}).waitFor();
 const fees=page.getByRole('region',{name:'费用与余额'});
 const billing=fees.getByRole('link',{name:/OpenAI 账户余额/});
 assert.equal(await billing.getAttribute('href'),'https://platform.openai.com/settings/organization/billing/overview');
 assert.equal(await billing.getAttribute('rel'),'noopener noreferrer');
 await fees.getByText('应用本月费用').click();
 const status=await (await page.request.get(base+'/api/ai')).json();
 assert.equal(status.model,'gpt-6.2-sol');
 assert.equal(status.budget.limit,100000000);assert.equal(status.budgetBuffer,1000000);
 assert.equal(status.budget.remaining,status.budget.limit-status.budgetBuffer-status.budget.spent-status.budget.reserved);
 await fees.getByText('应用可用预算').waitFor();
 await fees.getByText('$99.00',{exact:true}).waitFor();
 await fees.getByText('应用本月费用').click();
 await method.getByRole('radio',{name:'固定跌幅'}).check();
 await page.getByText('昨收下方 3%',{exact:true}).waitFor();
 await page.keyboard.press('ArrowLeft');
 assert(await method.getByRole('radio',{name:'两仓滚雪球'}).isChecked());
 await page.getByRole('button',{name:'策略计算',exact:true}).click();
 await page.getByRole('heading',{name:'策略计算结果'}).waitFor();
 await page.getByRole('heading',{name:'补仓回本试算'}).waitFor();
 await page.getByLabel('目标反弹（%）').fill('12');
 await page.getByText('第 1 档',{exact:false}).first().click();
 await page.getByText('$46.80',{exact:true}).waitFor();
 assert.equal(aiCalls,0);
 assert.equal(await page.getByRole('button',{name:'下载',exact:true}).count(),0);
 await method.getByRole('radio',{name:'逐级低接'}).check();
 await page.getByRole('button',{name:'生成分析',exact:true}).click();await page.getByText('报告已保存在本机。',{exact:true}).waitFor();
 assert.equal(aiCalls,1);await page.getByRole('heading',{name:'先观察趋势',exact:true}).waitFor();
 await page.getByRole('heading',{name:'仓位与回撤场景',exact:true}).waitFor();
 await page.getByText('持仓批次与反弹目标',{exact:true}).waitFor();
 await page.getByText('$50.47 / 股 · 2 股',{exact:true}).waitFor();
 assert.equal(await page.locator('.ai-strategy').count(),2);
 await page.getByRole('heading',{name:'短线方案',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:/^(网格|长期持有|综合比较)$/}).count(),0);
 await page.reload();await page.waitForSelector('.bottom-nav');await page.locator('[data-action="nav-analysis"]').click();await page.getByRole('heading',{name:'先观察趋势',exact:true}).waitFor();
 const aiDownload=page.waitForEvent('download');await page.getByRole('button',{name:'下载',exact:true}).click();assert.match((await aiDownload).suggestedFilename(),/^ETHAN_AI_/);
 await page.setViewportSize({width:320,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.locator('[data-action="mask"]').click();await page.getByText('报告包含持仓金额，已随隐私模式隐藏。').waitFor();assert.equal(await page.getByRole('heading',{name:'先观察趋势',exact:true}).count(),0);
 assert.equal(await page.getByLabel(/保留现金 \(USD\)/).count(),0);
 assert(await page.getByRole('button',{name:'生成分析',exact:true}).isDisabled());
 await page.locator('[data-action="mask"]').click();await page.getByRole('heading',{name:'先观察趋势',exact:true}).waitFor();
 await fs.mkdir('.local-data/test-evidence/ai',{recursive:true});await page.screenshot({path:'.local-data/test-evidence/ai/report.png',fullPage:true});
 assert.equal((await(await page.request.get(base+'/api/state')).json()).state.aiReports,undefined);
 // Legacy reports (including old short mode) keep their original export but show only short-term advice.
 await page.evaluate(()=>new Promise((resolve,reject)=>{
   const request=indexedDB.open('ethan-ai-reports-v1',1);
   request.onerror=()=>reject(request.error);
   request.onsuccess=()=>{
     const db=request.result;const tx=db.transaction('reports','readwrite');const store=tx.objectStore('reports');
     const rows=store.getAll();rows.onsuccess=()=>{for(const row of rows.result){row.content.strategies.push(...['grid','long'].map(kind=>({...row.content.strategies[0],kind,reason:'LEGACY NONSHORT ADVICE'})));row.content.nextStep='LEGACY NEXT STEP';store.put(row);}};
     tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error);};
   };
 }));
 await page.reload();await page.waitForSelector('.bottom-nav');await page.locator('[data-action="nav-analysis"]').click();
 await page.getByText('旧版报告仅展示短线部分，请重新生成完整短线分析。下载可保留原报告。',{exact:true}).waitFor();
 assert.equal(await page.locator('.ai-strategy').count(),2);
 assert.equal(await page.getByText('LEGACY NONSHORT ADVICE',{exact:true}).count(),0);
 assert.equal(await page.getByText('LEGACY NEXT STEP',{exact:true}).count(),0);
 await page.getByRole('heading',{name:'短线方案',exact:true}).waitFor();
 await page.getByRole('button',{name:'清除本机报告',exact:true}).click();await page.getByRole('button',{name:'确认清除',exact:true}).click();await page.getByRole('heading',{name:'短线方案',exact:true}).waitFor({state:'hidden'});
 console.log('PASS: AI navigation, local report persistence/export/delete, masking and 320px layout; no paid API calls');
 await page.locator('[data-action="nav-decision"]').click();
 await fs.mkdir('.local-data/test-evidence/portfolio',{recursive:true});await page.screenshot({path:'.local-data/test-evidence/portfolio/overview.png',fullPage:true});
 await page.locator('.bottom-nav [data-action="nav-review"]').click();
 const calendar=page.getByRole('region',{name:'收益日历'});
 assert.match(await calendar.locator('.calendar-meta').innerText(),/美东交易日/);
 await page.locator('#profit-year').selectOption('2026');
 assert.match(await page.locator('.performance-curve').innerText(),gap);
 for(const width of [320,390]){
   await page.setViewportSize({width,height:844});
   for(const period of ['day','week','month','year']){
     await page.locator(`[data-action="profit-period:${period}"]`).click();
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
     if(period==='month')assert.equal(await calendar.locator('.calendar-cell').count(),12);
     if(period==='year')assert.equal(await calendar.locator('.calendar-cell-label').first().textContent(),'2026年');
     await calendar.screenshot({path:`.local-data/test-evidence/portfolio/calendar-${period}-${width}.png`});
   }
 }
 await calendar.locator('.calendar-cell').first().click();
 const detail=calendar.getByRole('region',{name:'区间明细'});
 assert.match(await detail.innerText(),/北京时间\s*2026\/1\/7\s+0?3:30/);
 await page.locator('[data-action="profit-period:day"]').click();
 await calendar.locator('.calendar-cell.is-current').click();
 await calendar.getByText('查看或编写当日笔记').click();
 const notes=page.getByRole('region',{name:'复盘笔记'});
 await notes.getByLabel('笔记日期（美东）').waitFor();
 await notes.locator('textarea').fill('date draft');
 await notes.getByText('总笔记',{exact:true}).click();
 assert.equal(await notes.locator('textarea').inputValue(),'');
 await notes.getByText('按日',{exact:true}).click();
 assert.equal(await notes.locator('textarea').inputValue(),'date draft');
 await notes.locator('textarea').fill('');
 await notes.getByText('总笔记',{exact:true}).click();
 const risk=page.getByRole('region',{name:'组合风险'});
 await risk.getByText('持仓涨跌情景').click();
 await risk.getByRole('slider').press('ArrowRight');
 await risk.getByText(/假设涨跌 -4%/).waitFor();
 await page.getByRole('region',{name:'交易复盘'}).getByText(/全部交易统计/).click();
 await page.getByText('最长连亏',{exact:true}).waitFor();
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 console.log('PASS: calendar details, dated drafts, weekly review and portfolio scenario');
 const initialMonth=await calendar.locator('.calendar-navigation strong').textContent();
 assert(await calendar.getByRole('button',{name:'下个月',exact:true}).isDisabled());
 await calendar.getByRole('button',{name:'上个月',exact:true}).click();
 assert.notEqual(await calendar.locator('.calendar-navigation strong').textContent(),initialMonth);
 await calendar.getByRole('button',{name:'下个月',exact:true}).click();
 assert.equal(await calendar.locator('.calendar-navigation strong').textContent(),initialMonth);
 await calendar.getByRole('button',{name:'收益率',exact:true}).click();
 assert.equal(await calendar.getByRole('button',{name:'收益率',exact:true}).getAttribute('aria-pressed'),'true');
 await page.locator('[data-action="profit-period:year"]').click();
 await page.locator('[data-action="mask"]').click();
 await page.waitForFunction(()=>!document.querySelector('.profit-calendar .calendar-cell.positive,.profit-calendar .calendar-cell.negative'));
 assert.doesNotMatch(await page.locator('.performance-curve').innerText(),gap);
 assert.equal(await page.locator('#review-note').count(),0);
 assert.equal(await risk.count(),0);
 assert.equal(await calendar.locator('.calendar-cell.positive,.calendar-cell.negative').count(),0);
 await page.locator('[data-action="mask"]').click();
 await page.locator('#review-note').waitFor();
 await page.evaluate(()=>window.scrollTo(0,0));
 console.log('PASS: calendar periods, 2026 start, month navigation, metrics, masking and mobile widths');
 await page.screenshot({path:'.local-data/test-evidence/portfolio/returns.png',fullPage:true});
 await page.locator('.bottom-nav [data-action="nav-review"]').click();await page.locator('#review-note').fill('Private test note <script>not executable</script>');
 await page.locator('[data-action="nav-decision"]').click();
 await page.locator('[data-action="nav-review"]').click();
 assert.equal(await page.locator('#review-note').inputValue(),'Private test note <script>not executable</script>');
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
