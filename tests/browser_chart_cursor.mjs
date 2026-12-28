import assert from 'node:assert/strict';

// The overview fixture contains two valid valuations with Jan 6 missing.
export async function checkChartCursor(curve){
  const page=curve.page();
  const controls=page.getByRole('group',{name:'累计收益走势定位'});
  const value=()=>curve.getAttribute('aria-valuetext');
  const latest=await value();
  await curve.press('Home');
  await controls.getByRole('button',{name:'下一个数据点'}).click();
  assert.match(await value(),/2026-01-06.*估值缺口.*TQQQ/);
  assert.equal(await controls.getByRole('button',{name:/2026-01-06 · 查看明细/}).count(),1);
  await controls.getByRole('button',{name:'上一个数据点'}).click();
  assert.match(await value(),/2026-01-05.*900/);
  await controls.getByRole('button',{name:'回到最新'}).click();
  assert.equal(await value(),latest);

  // Exercise real touch gestures in the isolated Chromium context. A vertical
  // gesture must leave the previously selected point alone and scroll the page.
  const client=await page.context().newCDPSession(page);
  const touch=(type,...touchPoints)=>client.send('Input.dispatchTouchEvent',{type,touchPoints});
  try{
    await client.send('Emulation.setTouchEmulationEnabled',{enabled:true});
    await curve.evaluate(el=>el.scrollIntoView({block:'center'}));
    const rect=await curve.boundingBox();
    const y=rect.y+rect.height/2;
    const left={x:rect.x+3,y},right={x:rect.x+rect.width-8,y};
    await touch('touchStart',left);
    await touch('touchEnd');
    assert.match(await value(),/2026-01-05.*900/);
    await touch('touchStart',left);
    await touch('touchMove',right);
    await touch('touchEnd');
    assert.equal(await value(),latest);
    const top=await page.evaluate(()=>window.scrollY);
    await touch('touchStart',left);
    await touch('touchMove',{...left,y:y-35});
    await touch('touchMove',{...left,y:y-85});
    await touch('touchCancel');
    await page.waitForFunction(start=>window.scrollY>start,top);
    assert.equal(await value(),latest);
    await curve.press('Home');
    await curve.press('Escape');
    assert.equal(await value(),latest);
  } finally {
    await client.send('Emulation.setTouchEmulationEnabled',{enabled:false});
    await client.detach();
  }
  console.log('PASS: chart touch, vertical scrolling, gap inspection, precise stepping and reset');
}
