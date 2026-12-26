import assert from 'node:assert/strict';
import { portfolioFingerprint } from '../src/ai/types.ts';

export async function checkDayPlan(browser, base, login) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    let quoteAt = '2026-12-09T14:35:00Z';
    let expiresAt = '2026-12-09T14:45:00Z';
    await page.clock.setFixedTime(new Date(quoteAt));
    const requests = [], errors = [];
    const budget={month:'2026-12',spent:0,reserved:0,remaining:10000000,limit:10000000,recent:[]};
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/api/market', route => route.fulfill({ status: 503, json: {} }));
    const sync=[];
    let manual,review=null,verdictAt,failFirst=true;
    await context.route('**/api/market-alerts',async route=>{
      if(route.request().method()==='POST')sync.push(route.request().postDataJSON());
      else {
        if(failFirst) {failFirst=false;return route.fulfill({status:503,json:{}});}
        if(review) await new Promise(resolve=>setTimeout(resolve,100));
      }
      return route.fulfill({json:{ok:true,recent:[],review,verdictAt}});
    });
    const nextSync=(field='handledIds')=>page.waitForResponse(r=>r.url().endsWith('/api/market-alerts') &&
      r.request().method()==='POST' && r.request().postDataJSON()[field]?.includes('buy-4680'));
    // Keep privacy switches local to this context so the other smoke tests see an untouched ledger.
    await context.route('**/api/state', route => {
      if (route.request().method() === 'GET') return route.continue();
      const { state, version } = route.request().postDataJSON();
      return route.fulfill({ json: { state, version: version + 1 } });
    });
    await context.route('**/api/ai', async route => {
      if (route.request().method() === 'GET') {
        return route.fulfill({ json: { configured: true, model: 'test-model', reserveBasic: 0, reserveNews: 0,
          budget } });
      }
      const request = route.request().postDataJSON();
      requests.push(request);
      const { state } = await (await context.request.get(base + '/api/state')).json();
      const identity = { id: request.requestId, portfolioFingerprint: portfolioFingerprint(state ?? {}), quoteAt, expiresAt };
      const dayPlan = { ...identity, day: '2026-12-09', asOf: quoteAt, risk: request.risk, quote: 50,
        reserved: 94, blocked: false, orders: [
          { id: 'sell-4900', side: 'sell', price: 49, shares: 3, review: false,
            allocations: [{ sleeve: 3, shares: 3, day: '2026-12-07' }] },
          { id: 'buy-4680', side: 'buy', price: 46.8, shares: 2, review: false,
            allocations: [{ sleeve: 1, shares: 1 }, { sleeve: 2, shares: 1 }] },
        ] };
      if (request.preview) return route.fulfill({ json: { ...identity, dayPlan } });
      const reason='AI 暂缓新增';
      const research={version:4,status:'normal',asOf:'2026-12-08',quote:50,prior:51,vol:.04,
        sma30:600,qqqClose:607,held:10,core:1,pending:20,available:300,average:60,reserved:0,
        buyShares:0,sellShares:0,reasons:[reason],notes:[],lots:[],orders:[]};
      manual={...identity,dayPlan:{...dayPlan,reason,reserved:0,verdict:'avoid',
        orders:dayPlan.orders.filter(o=>o.side==='sell')},research,mode:'short',model:'test-model',createdAt:quoteAt,
        cost:0,inputTokens:0,outputTokens:0,budget,sources:[],limitations:[],
        content:{summary:'测试分析',portfolio:'测试持仓',regime:'震荡',nextStep:'核对',evidence:[],risks:[],
          strategies:[{kind:'short',verdict:'avoid',reason,trigger:'暂缓',exit:'复核',invalidation:'过期'}]}};
      return route.fulfill({json:manual});
    });

    await page.goto(base);
    await login(page);
    const analysis = page.locator('.bottom-nav [data-action="nav-analysis"]');
    const card = page.locator('section[aria-label="今日交易计划"]');
    const buy = card.getByLabel('买入限价 46.80 状态');
    const sell = card.getByLabel('卖出触发 49.00 状态');
    // The opening check should complete even before navigating to AI analysis.
    await buy.waitFor({ state: 'attached' });
    await analysis.click();
    await sell.waitFor();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].mode, 'preview');
    assert.equal(requests[0].preview, true);
    assert.equal(requests[0].risk.research, true);
    assert.equal(requests[0].news, false);

    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await card.evaluate(el => {
        const header = document.querySelector('.app-header').getBoundingClientRect();
        window.scrollBy(0, el.getBoundingClientRect().top - header.bottom - 8);
      });
      assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth),
        `Day plan fits ${width}px`);
      await page.screenshot({ path: `.local-data/test-evidence/ui/day${width}.png` });
    }
    const firstMark=nextSync();
    await buy.selectOption('placed');
    await firstMark;
    assert.deepEqual(sync.at(-1).handledIds,['buy-4680']);
    assert(!('orders' in sync.at(-1)));
    const marked = card.getByRole('region', { name: '本机标记' }).getByRole('combobox');
    assert.equal(await marked.inputValue(), 'placed');
    const removed=nextSync('removed');
    await marked.selectOption('');
    await removed;
    assert.deepEqual(sync.at(-1).removed,['buy-4680']);
    const restored=nextSync();
    await buy.selectOption('placed');
    await restored;
    await page.reload();
    await analysis.click();
    assert.equal(await marked.inputValue(), 'placed');
    await page.getByRole('button', { name: '隐藏金额' }).click();
    await card.getByText(/隐私模式/).waitFor();
    assert.doesNotMatch(await card.innerText(), /\$|46\.80/);
    assert.equal(await card.locator('select').count(), 0);
    await page.getByRole('button', { name: '显示金额' }).click();
    await sell.waitFor();

    const advance = async at => {
      await page.clock.setFixedTime(new Date(at));
      await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    };
    await advance(expiresAt);
    await card.getByText(/报价已过期/).waitFor();
    assert.equal(await sell.count(), 0);
    assert.equal(await marked.inputValue(), 'placed');
    assert.equal(requests.length, 1, 'Reload and session changes must not submit another analysis');
    await advance(quoteAt);
    await page.getByRole('button',{name:'生成分析',exact:true}).click();
    await card.getByText(/原挂单与新计划不同/).waitFor();
    assert.equal(requests.length,2);
    assert.equal(requests[1].mode,'short');
    assert.equal(requests[1].risk.research,true);
    assert.equal(await marked.inputValue(),'placed');
    await marked.selectOption('canceled');
    await sell.waitFor();
    assert.equal(await card.getByRole('region',{name:'限价买入'}).count(),0);
    assert.equal(await marked.inputValue(),'canceled');

    const scheduled={id:'daily-test',quoteAt:'2026-12-09T15:30:00Z',expiresAt:'2026-12-09T15:45:00Z'};
    review={...manual,...scheduled,createdAt:scheduled.quoteAt,content:{...manual.content,summary:'后台复核结果'},
      dayPlan:{...manual.dayPlan,...scheduled,asOf:scheduled.quoteAt}};
    await advance('2026-12-09T15:31:00Z');
    const scheduledHeading=page.getByRole('heading',{name:'定时分析报告',exact:true});
    const summary=page.getByRole('heading',{name:'后台复核结果'});
    await scheduledHeading.waitFor();
    await summary.waitFor();
    await card.getByText('定时 AI 已复核').waitFor();
    assert.equal(await marked.inputValue(),'canceled');
    const nav=page.getByRole('group',{name:'分析分区'});
    const archive=nav.getByRole('button',{name:'决策档案'});
    const today=nav.getByRole('button',{name:'今日分析'});
    await archive.click();
    const history=page.getByLabel('本机历史');
    assert.equal(await history.locator('option').count(),2);
    await history.selectOption({index:1});
    await page.getByRole('heading',{name:'测试分析'}).waitFor();
    await page.getByRole('button',{name:'隐藏金额'}).click();
    await page.getByText('决策档案已随隐私模式隐藏。').waitFor();
    assert.equal(await page.getByLabel('本机历史').count(),0);
    await page.getByRole('button',{name:'显示金额'}).click();
    await today.click();
    await summary.waitFor();
    await card.getByText('定时 AI 已复核').waitFor();
    await page.getByRole('button',{name:'隐藏金额'}).click();
    await summary.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'显示金额'}).click();
    await summary.waitFor();
    await advance(scheduled.expiresAt);
    await card.getByText(/报价已过期/).waitFor();
    await page.getByText(/报告已过期/).waitFor();
    assert.equal(await sell.count(),0);

    // A delayed scheduled response takes priority over a new automatic preview.
    await advance('2026-12-09T15:32:00Z');
    await page.evaluate(()=>localStorage.removeItem('ethan-day-v1:test-owner'));
    await page.reload();
    await analysis.click();
    await card.getByText('定时 AI 已复核').waitFor();
    await summary.waitFor();
    assert.equal(await buy.count(),0);
    assert.equal(requests.length,2);
    verdictAt='2026-12-09T15:32:15.000Z';
    await advance('2026-12-09T15:32:30Z');
    await card.getByText(/其他设备已有更新/).waitFor();
    await page.getByText(/此报告仅供回看/).waitFor();
    assert.equal(await sell.count(),0);
    quoteAt='2026-12-09T15:33:00Z'; expiresAt='2026-12-09T15:48:00Z';
    await advance(quoteAt);
    await page.getByRole('button',{name:'生成分析',exact:true}).click();
    await card.getByText('AI 已复核',{exact:true}).waitFor();
    await page.getByRole('heading',{name:'测试分析'}).waitFor();
    await archive.click();
    await page.getByRole('button',{name:'清除本机报告'}).click();
    await page.getByRole('button',{name:'确认清除'}).click();
    await page.getByRole('button',{name:'清除本机报告'}).waitFor({state:'hidden'});
    await page.getByText(/本机暂无报告/).waitFor();
    const synced=page.waitForResponse(r=>r.url().endsWith('/api/market-alerts') && r.request().method()==='POST');
    await page.reload();
    await analysis.click();
    await card.getByText('AI 已复核',{exact:true}).waitFor();
    await synced;
    assert.equal(await scheduledHeading.count(),0);
    assert.equal(await summary.count(),0);
    assert.equal(await card.getByText('定时 AI 已复核').count(),0);
    await advance('2026-12-09T21:00:00Z');
    await card.getByText('休市', { exact: true }).waitFor();
    assert.equal(await card.locator('select').count(), 0);
    assert.doesNotMatch(await card.innerText(), /46\.80|49\.00/);
    assert.equal(requests.length, 3);
    // A connected workspace derives statuses from the authenticated snapshot.
    review=null; verdictAt=undefined;
    await page.clock.setFixedTime(new Date('2026-12-09T15:35:00Z'));
    await page.evaluate(()=>{
      const day='2026-12-09',at=day+'T15:33:00Z';
      const intraday={TQQQ:{through:at,count:63,windows:[],vwap:47,vsVwapPct:1.5,rsi14:55,atr14:.1,volumeDays:5,relativeVolume:1.1,maxCloseDrawdownPct:-1}};
      const plan={id:'live',accountRef:'example',dataSource:'schwab',day,asOf:at,expiresAt:day+'T15:44:00Z',quote:48,quoteAt:at,
        risk:{maxPositionPct:100,maxLossPct:30,reserveCash:0},intraday,
        orders:[{id:'buy-4680',side:'buy',price:46.8,shares:2,allocations:[{sleeve:1,shares:2}]}]};
      localStorage.setItem('ethan-day-v1:test-owner',JSON.stringify({plan,marked:{}}));
    });
    await context.route('**/api/state',route=>route.fulfill({json:{version:1,brokerOnly:true,state:null}}));
    const at=Date.parse('2026-12-09T15:34:01Z');
    const orderFeed={day:'2026-12-09',at,complete:true,items:[
      {at:at-1000,eligible:true,side:'buy',price:46.8,shares:2,filled:1,status:'WORKING'}]};
    await context.route('**/api/schwab',route=>route.fulfill({json:route.request().postDataJSON().mode==='quotes'?{}:
      {status:'connected',snapshot:{at,accounts:[{id:'example',history:{entries:[]},mismatch:null,cash:500,available:500,
        orderFeed,orders:[],positions:[],trades:[]}]}}}));
    await page.reload();
    await analysis.click();
    await card.locator('small').filter({hasText:'部分成交 1/2'}).waitFor({timeout:7000});
    assert.equal(await card.locator('select').count(),0);
    await page.getByRole('region',{name:'嘉信分钟线'}).locator('summary').click();
    await page.getByText(/同时间量比 1.10/).waitFor();
    await page.setViewportSize({width:320,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await card.screenshot({path:'.local-data/test-evidence/auto-orders.png'});
    const recheck=page.waitForResponse(r=>r.url().endsWith('/api/ai') && r.request().method()==='POST');
    await context.route('**/api/ai',route=>route.fulfill({status:503,json:{error:'测试期间暂不可用'}}));
    await page.evaluate(()=>{
      const key='ethan-day-v1:test-owner';
      const saved=JSON.parse(localStorage.getItem(key));
      saved.plan.accountRef='another-account';
      localStorage.setItem(key,JSON.stringify(saved));
      window.dispatchEvent(new StorageEvent('storage',{key}));
    });
    await card.locator('small').filter({hasText:'部分成交 1/2'}).waitFor({state:'hidden'});
    assert.equal((await recheck).request().postDataJSON().preview,true);
    assert.equal(await card.getByText('$46.80',{exact:true}).count(),0);
    assert.deepEqual(errors, []);
    console.log('PASS: opening fallback, scheduled report, manual priority, local deletion, marks, privacy and expiry');
  } finally {
    await context.close();
  }
}
