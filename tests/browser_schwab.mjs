import assert from 'node:assert/strict';

export async function checkSchwab(page, base) {
  const url = base + '/api/schwab';
  const result = await page.request.post(url, { headers: { Origin: base }, data: { mode: 'auto' } });
  assert.equal(result.status(), 200);
  assert.deepEqual(await result.json(), { status: 'setup' });
  const ledger = async () => (await page.request.get(base + '/api/state')).json();
  const before = await ledger();
  const account = {
    id: 'a123', type: 'CASH', suffix: '2345', cash: 427.15, available: 300, buyingPower: null, liquidation: 1247.22,
    positions: [{ symbol: 'TQQQ', long: 13, short: 0, value: 820.07, average: 54.1289 }],
    orders: [{ status: 'WORKING', kind: 'LIMIT', price: 50, remaining: 2,
      legs: [{ symbol: 'QQQ', action: 'BUY', quantity: 2 }] }],
    trades: [{ at: Date.now(), status: 'VALID', net: -55, legs: [{ symbol: 'TQQQ', amount: 1, price: 55 }] }],
  };
  let limits={cashFloor:0,minEquityPct:0,paused:false};
  const monitor={equity:1234,maintenance:200,marginBalance:0,excess:1034,maintenanceCall:0,regTCall:0,closingOnly:false,equityPct:90,
    options:[{symbol:'QQQ 261218C00500000',short:1,long:0,dte:3,expiry:'2026-12-18',value:-35}],shortValue:-35,longValue:0};
  let partialQuotes=false,authorized=Date.now()-6.5*86400000;
  const single = async route => {
    const at = new Date().toISOString();
    const history = { entries: [
      { id:'api-fund', at, kind:'cash', price:1077.15, fee:0, shares:0, note:'' },
      { id:'api-trade', at, kind:'buy', symbol:'TQQQ', price:50, amount:650, shares:13, fee:0, note:'' },
    ] };
    const prices = { TQQQ: { price:63.1, bid:63.09, ask:63.11, volume:1000, close:62, realtime:true, at } };
    const payload=route.request().postDataJSON();
    if(payload.mode==='limits') limits=payload.limits;
    const json = route.request().postDataJSON().mode === 'quotes' ? partialQuotes?{SPY:prices.TQQQ}:prices :
      { status:'connected', limits, authorized,snapshot:{at:Date.now(), accounts:[{...account,type:'MARGIN',monitor,history, mismatch:null}]} };
    await route.fulfill({ json });
  };
  const stateUrl=base+'/api/state';
  await page.route(stateUrl, route => route.fulfill({json:{...before,brokerOnly:true}}));
  await page.evaluate(async () => {
    localStorage.setItem('ethan-invest-trader.local.v1','legacy');
    localStorage.setItem('ethan-day-v1:test-owner',JSON.stringify({plan:{day:'2020-01-02',risk:{maxPositionPct:75,maxLossPct:10,reserveCash:40},orders:[]},marked:{}}));
    const db=await new Promise(resolve=>{
      const req=indexedDB.open('ethan-ai-reports-v1',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('reports',{keyPath:'id'});
      req.onsuccess=()=>resolve(req.result);
    });
    const tx=db.transaction('reports','readwrite');
    tx.objectStore('reports').put({id:'old',owner:'test-owner',createdAt:'2020-01-02'});
    tx.objectStore('reports').put({id:'unrelated',owner:'other'});
    await new Promise(resolve=>{tx.oncomplete=resolve;});
    db.close();
  });
  let orderEvent=false;
  await page.route(url+'/stream',route=>{
    const msg=orderEvent?{type:'ping'}:{type:'activity',label:'部分成交'};
    orderEvent=true;
    return route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify(msg)+'\n'});
  });
  await page.route(url, single);
  await page.reload();
  await page.locator('.broker-quotes summary').click();
  await page.locator('.broker-quotes').getByText(/63\.09/).waitFor();
  await page.locator('.broker-status').getByText(/已对账/).waitFor();
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.setViewportSize({ width:320, height:844 });
  const status=page.getByRole('region',{name:'账户状态'});
  assert.equal(await status.count(),1);
  const syncDetails=status.locator('#sync-details');
  const showSync=status.getByRole('button',{name:'嘉信已对账'});
  await status.getByText(/请在电脑上重新授权/).waitFor();
  assert.equal(await syncDetails.isVisible(),false);
  assert.ok(await page.evaluate(()=>{
    const bottom=selector=>document.querySelector(selector).getBoundingClientRect().bottom;
    const top=selector=>document.querySelector(selector).getBoundingClientRect().top;
    return bottom('.broker-health')-top('.broker-health')<=44 &&
      bottom('.account-summary .range-picker')<Math.min(top('.balance-detail'),top('.bottom-nav'));
  }));
  await page.screenshot({path:'.local-data/test-evidence/ui/home320.png'});
  await showSync.click();
  await syncDetails.getByText(/账户快照/).waitFor();
  await syncDetails.getByText(/订单推送已连接|订单定时同步/).waitFor();
  await showSync.click();
  assert.equal(await syncDetails.isVisible(),false);
  await page.setViewportSize({width:390,height:844});
  const sync = page.locator('[data-action="sync-broker"]');
  await page.route(base+'/api/portfolio/intraday',route=>route.fulfill({json:{
    at:Date.now()+30000,account:'a123',day:'2026-12-24',complete:true,baselineMissing:false,
    curve:Array.from({length:10},(_,i)=>({day:new Date(Date.parse('2026-12-24T14:31:00Z')+i*60000).toISOString(),
      n:i===4?null:7+i,...(i===4?{gapReason:'持仓分钟行情不完整'}:{})})),
    fiveMinuteCurve:[{day:'2026-12-24T14:35:00Z',n:10},{day:'2026-12-24T14:40:00Z',n:16}]
  }}));
  await page.getByRole('button',{name:'1日',exact:true}).click();
  const sessionCurve=page.getByRole('slider',{name:'持仓分时收益'});
  const precision=page.getByRole('group',{name:'分时精度'});
  await precision.getByRole('button',{name:'5 分钟',pressed:true}).waitFor();
  await sessionCurve.press('Home');
  assert.match(await sessionCurve.getAttribute('aria-valuetext'),/09:35.*10\.00/);
  await page.getByText(/1 分钟行情缺 1 个点/).waitFor();
  await page.setViewportSize({width:320,height:844});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'.local-data/test-evidence/ui/intraday-repair320.png'});
  await page.setViewportSize({width:390,height:844});
  await precision.getByRole('button',{name:'1 分钟'}).click();
  await page.getByText(/09:35.*持仓分钟行情不完整/).waitFor();
  await sessionCurve.press('Home');
  assert.match(await sessionCurve.getAttribute('aria-valuetext'),/09:31.*7\.00/);
  await sessionCurve.press('ArrowRight');
  assert.match(await sessionCurve.getAttribute('aria-valuetext'),/09:32.*8\.00/);
  await sessionCurve.press('End');
  assert.match(await sessionCurve.getAttribute('aria-valuetext'),/09:40.*16\.00/);
  await page.getByRole('group',{name:'收益曲线时间'}).getByText('全部',{exact:true}).click();
  await page.unroute(base+'/api/portfolio/intraday');
  await page.evaluate(()=>window.scrollTo(0,0));
  assert.equal(await sync.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(41, 98, 255)');
  for (const selector of ['.app-shell','.account-summary']) {
    assert.equal(await page.locator(selector).first().evaluate(el=>getComputedStyle(el).backgroundImage),'none');
  }
  await page.screenshot({path:'.local-data/test-evidence/ui/home390.png'});
  const brief=page.locator('[data-action="plan"]');
  await brief.getByText(/存在期权敞口/).waitFor();
  await page.locator('.account-summary').getByText('可用现金').waitFor();
  await page.locator('.account-summary').getByText('持仓占比').waitFor();
  await page.setViewportSize({width:1250,height:880});
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:'.local-data/test-evidence/ui/home1250.png'});
  await page.setViewportSize({width:320,height:844});
  await page.locator('.market-card').screenshot({path:'.local-data/test-evidence/schwab-live.png'});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    document.querySelector('.broker-quotes').getBoundingClientRect().width > 245));
  await brief.click();
  await page.waitForFunction(()=>document.activeElement?.id==='today-plan');
  assert(await page.locator('#today-plan').isVisible());
  await page.locator('[data-action="nav-decision"]').click();
  await page.setViewportSize({ width:390, height:844 });
  assert.equal(await page.locator('[data-action="manual-price"],[data-action="record-trade"],#backup-input').count(), 0);
  await page.locator('.bottom-nav [data-action="nav-holdings"]').click();
  assert.equal(await page.locator('.trade-row').count(), 2);
  assert.deepEqual(await page.locator('.trade-row button').evaluateAll(buttons=>buttons.map(b=>b.getAttribute('aria-label'))),['TQQQ 个股详情']);
  assert.equal(await page.locator('.trade-row [data-action^="ledger-"]').count(),0);
  await page.getByLabel('搜索交易记录').fill('tqqq');
  assert.equal(await page.locator('.trade-row').count(),1);
  await page.getByLabel('清空搜索').click();
  assert.equal(await page.locator('.trade-row').count(),2);
  await page.locator('.bottom-nav [data-action="nav-settings"]').click();
  assert.equal(await page.locator('[data-action="import"],[data-action="import-legacy"],[data-action="reset"]').count(), 0);
  assert.equal(await page.locator('[data-action="export"]').count(),0);
  assert.deepEqual(await page.evaluate(async () => {
    const db=await new Promise(resolve=>{
      const req=indexedDB.open('ethan-ai-reports-v1',1);
      req.onsuccess=()=>resolve(req.result);
    });
    const keys=await new Promise(resolve=>{
      const req=db.transaction('reports').objectStore('reports').getAllKeys();
      req.onsuccess=()=>resolve(req.result);
    });
    const cleanup=db.transaction('reports','readwrite');
    cleanup.objectStore('reports').delete('unrelated');
    await new Promise(resolve=>{cleanup.oncomplete=resolve;});
    db.close();
    const k='ethan-day-v1:test-owner';
    const risk=JSON.parse(localStorage.getItem(k+':risk'));
    localStorage.removeItem(k+':risk');
    return [keys,localStorage.getItem('ethan-invest-trader.local.v1'),localStorage.getItem(k),risk?.reserveCash];
  }),[['unrelated'],null,null,40]);
  const settingsNav=page.getByRole('group',{name:'设置分区'});
  const copyUrl=base+'/api/device-backup';
  let sealed;
  await page.route(copyUrl,async route=>{
    const data=route.request().postDataJSON();
    assert.equal(data.account,'a123');
    if(data.action==='save')sealed=data.envelope;
    assert.equal(JSON.stringify(data).includes('test-backup-2026'),false);
    await route.fulfill({json:sealed?{revision:'1',at:new Date().toISOString(),envelope:data.action==='read'?sealed:undefined}:{}});
  });
  await settingsNav.getByRole('button',{name:'数据管理'}).click();
  const backup=page.getByRole('region',{name:'换机备份'});
  await backup.getByText('检查备份').click();
  await backup.getByText('备份本机',{exact:true}).click();
  await backup.getByLabel('备份密码',{exact:true}).fill('test-backup-2026');
  await backup.getByLabel('再次输入备份密码').fill('test-backup-2026');
  await backup.getByText('确认加密备份').click();
  await backup.getByText('恢复到本机').click();
  assert.ok(sealed.startsWith('v1.'));
  await backup.getByLabel('备份密码',{exact:true}).fill('test-backup-2026');
  await backup.getByText('解密预览').click();
  await backup.getByText('确认合并').click();
  await backup.getByText(/本机资料已恢复/).waitFor();
  await page.unroute(copyUrl);
  await settingsNav.getByRole('button',{name:'风险管理'}).click();
  const risk=page.getByRole('region',{name:'风控中心'});
  await risk.getByText(/部分成交/).waitFor();
  await risk.getByText(/预计剩余/).waitFor();
  await risk.getByText('暂停生成交易计划').click();
  await risk.getByText('解除手动暂停').waitFor();
  await risk.getByText('计划风控参数').click();
  await risk.getByLabel(/额外保留现金/).fill('100');
  await risk.getByLabel(/权益比例下限/).fill('45');
  await risk.getByText('保存风控参数').click();
  await risk.getByText('$200.00').waitFor();
  assert.deepEqual(limits,{cashFloor:100,minEquityPct:45,paused:true});
  await page.setViewportSize({width:320,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await risk.screenshot({path:'.local-data/test-evidence/risk-center.png',style:'.app-header {visibility:hidden}'});
  await settingsNav.getByRole('button',{name:'账户偏好'}).click();
  await page.getByText(/期权权限与敞口/).click();
  await page.getByText(/还有 3 天到期/).waitFor();
  await page.locator('[data-action="nav-decision"]').click();
  await page.locator('.broker-health .text-button').click();
  await risk.waitFor();
  await page.locator('[data-action="nav-decision"]').click();
  await page.locator('.broker-orders').click();
  await page.getByRole('region',{name:'嘉信账户'}).waitFor();
  partialQuotes=true;
  await page.locator('[data-action="nav-decision"]').click();
  await sync.click();
  const watchlist=page.getByRole('region',{name:'嘉信行情'});
  await page.locator('.broker-quotes summary').getByText('SPY').waitFor();
  await watchlist.getByText(/嘉信上次报价 · .* 北京/).waitFor();
  assert.match(await watchlist.innerText(),/TQQQ\s*\$63\.10\s*—/);
  assert.match(await watchlist.innerText(),/QQQ\s*暂无报价/);
  // A new grant for the very same account cannot reuse the prior tick.
  authorized++;
  await sync.click();
  await watchlist.getByText(/嘉信上次报价/).waitFor({state:'detached'});
  await page.locator('.broker-quotes summary').getByText('SPY').waitFor();
  assert.match(await watchlist.innerText(),/TQQQ\s*暂无报价/);
  const marketUrl=base+'/api/market';
  const close={price:57.32,at:'2026-01-05T21:00:00.000Z'};
  const historical=route=>route.fulfill({json:{...close,source:'嘉信历史收盘',dailySource:'Schwab',
    marks:[close],splits:[],scope:JSON.stringify([authorized,[account.id]]),missing:['TQQQ']}});
  await page.route(marketUrl,historical);
  await sync.click();
  await watchlist.getByText(/嘉信收盘价 · .* 北京/).waitFor();
  assert.match(await watchlist.innerText(),/TQQQ\s*\$57\.32\s*—/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.unroute(marketUrl,historical);
  await page.locator('.bottom-nav [data-action="nav-settings"]').click();
  await page.unroute(stateUrl);
  await page.unroute(url, single);
  await page.unroute(url+'/stream');
  await page.route(url, route => route.fulfill({ json: route.request().postDataJSON().mode === 'quotes' ? {} : route.request().postDataJSON().mode === 'disconnect'
    ? { status: 'login' }
    : { status: 'connected', authorized: Date.now(), snapshot: { at: Date.now(), accounts: [
      account, { ...account, id: 'b456', cash: 32.87, positions: [], trades: [], orders: [] },
    ] } } }));
  await page.reload();
  await page.locator('.bottom-nav [data-action="nav-settings"]').click();
  const panel = page.getByRole('region', { name: '嘉信账户' });
  await panel.getByText('$427.15').waitFor();
  await panel.getByText('未完成订单', { exact: false }).first().click();
  await panel.getByText('WORKING').waitFor();
  await panel.getByText('近 60 天成交', { exact: false }).click();
  await panel.getByText('TQQQ · 买入 1 × $55').waitFor();
  await page.setViewportSize({ width: 320, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await panel.screenshot({ path: '.local-data/test-evidence/schwab.png', style: '.app-header { visibility:hidden }' });
  await panel.getByRole('combobox').selectOption({ index: 1 });
  await panel.getByText('$32.87').waitFor();
  await panel.getByRole('button', { name: '立即同步' }).click();
  await panel.getByRole('button', { name: '断开云端连接' }).click();
  await panel.getByRole('button', { name: '确认断开' }).click();
  await panel.getByText('npm run schwab:login').waitFor();
  assert.deepEqual(await ledger(), before);
  await page.unroute(url);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.bottom-nav [data-action="nav-decision"]').click();
  console.log('PASS: authenticated Schwab setup, isolated snapshots, account selection, orders, fills and disconnect.');
}
