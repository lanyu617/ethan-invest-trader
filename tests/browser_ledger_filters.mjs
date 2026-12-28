import assert from 'node:assert/strict';

// Called at 320px with the saved Jan 6 TQQQ profit filter and its fields open.
export async function checkLedgerFilters(page){
  const panel=page.getByRole('region',{name:'资金与交易筛选'});
  const chips=panel.getByRole('group',{name:'已选条件'});
  const rows=page.locator('.trade-row');
  const search=panel.getByLabel('搜索交易记录');
  const remove=name=>chips.getByRole('button',{name,exact:true});
  const mask=page.locator('[data-action="mask"]');
  await remove('清除日期筛选 美东 2026-01-06').waitFor();
  await panel.getByLabel('起始日期（美东）').fill('2026-01-05');
  await panel.getByLabel('买卖方向').selectOption('sell');
  await panel.getByText(/组合筛选 · 4 项/).click();
  await panel.getByLabel('买卖方向').waitFor({state:'hidden'});
  const dates=remove('清除日期筛选 美东 2026-01-05 至 2026-01-06');
  await dates.waitFor();
  await remove('清除盈亏筛选 盈利').waitFor();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'.local-data/test-evidence/ui/ledger-filters320.png'});
  await remove('清除方向筛选 卖出').click();
  const outcome=remove('清除盈亏筛选 卖出盈利');
  await outcome.waitFor();
  assert.equal(await rows.count(),1);
  await mask.click();
  await outcome.waitFor({state:'detached'});
  assert.equal(await rows.count(),2);
  assert.equal(await page.getByRole('region',{name:'筛选小计'}).count(),0);
  await mask.click();
  await outcome.click();
  assert.equal(await rows.count(),2);
  await panel.getByRole('button',{name:'出入金',exact:true}).click();
  assert.equal(await remove('清除证券筛选 TQQQ').count(),0);
  await page.getByText(/没有匹配的记录/).waitFor();
  await dates.click();
  assert.equal(await rows.count(),1);
  await search.fill('TQQQ');
  assert.equal(await rows.count(),0);
  await panel.getByRole('button',{name:'清除筛选'}).click();
  assert.equal(await search.inputValue(),'');
  assert.equal(await rows.count(),3);
  assert.equal(await chips.count(),0);
  await search.fill('TQQQ');
  assert.equal(await rows.count(),2);
}
