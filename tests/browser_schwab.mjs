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
  await page.route(url, route => route.fulfill({ json: route.request().postDataJSON().mode === 'disconnect'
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
