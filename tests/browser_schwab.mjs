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
  const single = async route => {
    const at = new Date().toISOString();
    const history = { entries: [
      { id:'api-fund', at, kind:'cash', price:1077.15, fee:0, shares:0, note:'' },
      { id:'api-trade', at, kind:'buy', symbol:'TQQQ', price:50, amount:650, shares:13, fee:0, note:'' },
    ] };
    const prices = { TQQQ: { price:63.1, bid:63.09, ask:63.11, volume:1000, close:62, realtime:true, at } };
    const json = route.request().postDataJSON().mode === 'quotes' ? prices :
      { status:'connected', snapshot:{at:Date.now(), accounts:[{...account, history, mismatch:null}]} };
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
  await page.route(url, single);
  await page.reload();
  await page.locator('.broker-quotes summary').click();
  await page.locator('.broker-quotes').getByText(/63\.09/).waitFor();
  await page.locator('.broker-status').getByText(/已对账/).waitFor();
  await page.setViewportSize({ width:320, height:844 });
  await page.locator('.market-card').screenshot({path:'.local-data/test-evidence/schwab-live.png'});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    document.querySelector('.broker-quotes').getBoundingClientRect().width > 245));
  await page.setViewportSize({ width:390, height:844 });
  assert.equal(await page.locator('[data-action="manual-price"],[data-action="record-trade"],#backup-input').count(), 0);
  await page.locator('.bottom-nav [data-action="nav-holdings"]').click();
  assert.equal(await page.locator('.trade-row').count(), 2);
  assert.equal(await page.locator('.trade-row button').count(), 0);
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
  await page.unroute(stateUrl);
  await page.unroute(url, single);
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
