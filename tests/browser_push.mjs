import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Exercise delivery and both click paths without displaying an OS notification.
async function checkWorker(base) {
  const handlers = {}, windows = [];
  let shown, target, focused, message;
  const self = {
    location: { href: base + '/sw.js' },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    registration: { showNotification: async (title, options) => { shown = { title, ...options }; } },
    clients: { matchAll: async () => windows, openWindow: async url => { target = url; } },
  };
  vm.runInNewContext(await readFile(new URL('../public/sw.js', import.meta.url), 'utf8'), { URL, self });
  const payload = { title: '开盘提醒', body: '查看今日计划', tag: 'open', url: 'https://outside.invalid/' };
  let task;
  const waitUntil = promise => { task = promise; };
  handlers.push({ data: { json: () => payload }, waitUntil });
  await task;
  assert.equal(shown.title, payload.title);
  assert.equal(shown.body, payload.body);
  assert.equal(shown.tag, payload.tag);
  assert.equal(shown.data, undefined);
  const click = { notification: { close() {}, data: payload }, waitUntil };
  windows.push({ url: payload.url }, { url: base + '/api/state' });
  handlers.notificationclick(click);
  await task;
  assert.equal(target, base + '/?view=analysis');
  target = undefined;
  windows.push({ url: base + '/', focus: async () => { focused = true; }, postMessage: data => { message = data; } });
  handlers.notificationclick(click);
  await task;
  assert.equal(focused, true);
  assert.equal(message.type, 'OPEN_ANALYSIS');
  assert.equal(target, undefined);
}

export async function checkPush(browser, base, login) {
  await checkWorker(base);
  const context = await browser.newContext({ viewport: { width: 320, height: 844 } });
  try {
    const endpoint = 'https://push.invalid/subscription';
    const publicKey = Buffer.alloc(65, 7).toString('base64url');
    const requests = [], errors = [];
    let saved = false, failOnce = true;
    const reviewWrites = [];
    let reviewEnabled = false;
    await context.route('**/api/market', route => route.fulfill({ status: 503, json: {} }));
    await context.route('**/api/ai', route => route.fulfill({ status: 503, json: {} }));
    await context.route('**/api/alert-history', route => route.fulfill({json:{
      available:true,enabled:true,lastSlot:29700000,events:[
        {id:'watch-123',source:'watch',title:'自选与账户 · 1 项提醒',body:'TSLA 较昨收达到 3%',
          at:Date.parse('2026-12-08T15:40:00Z'),sent:1,failed:1,expired:0}
      ]
    }}));
    await context.route('**/api/market-alerts/ai', route => {
      const req = route.request();
      if (req.method() === 'POST') {
        const data = req.postDataJSON();
        reviewWrites.push(data);
        if (reviewWrites.length === 1) return route.fulfill({ status: 503, json: {} });
        reviewEnabled = data.enabled;
      }
      return route.fulfill({ json: { enabled: reviewEnabled } });
    });
    await context.route('**/api/push**', route => {
      const req = route.request();
      const data = req.postDataJSON();
      requests.push({ method: req.method(), url: req.url(), data });
      if (req.method() === 'GET') return route.fulfill({ json: { publicKey, configured: true } });
      if (data.check) return route.fulfill({ json: { subscribed: saved } });
      if (data.subscription && failOnce) {
        failOnce = false;
        return route.fulfill({ status: 503, json: {} });
      }
      saved = req.method() === 'POST';
      return route.fulfill({ json: { ok: true } });
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.setFixedTime(new Date('2026-12-09T12:00:00Z'));
    await page.addInitScript(endpoint => {
      const mock = window.pushMock = { prompts: 0, unsubscribes: 0, permission: 'default', result: 'granted' };
      const notification = {
        get permission() { return mock.permission; },
        async requestPermission() { mock.prompts++; return mock.permission = mock.result; },
      };
      let current = null;
      const manager = {
        getSubscription: async () => current,
        async subscribe(options) {
          if (!options.userVisibleOnly || options.applicationServerKey.length !== 65) throw Error('Bad subscription options');
          current = {
            endpoint,
            toJSON: () => ({ endpoint, keys: { p256dh: 'test', auth: 'test' } }),
            unsubscribe: async () => { mock.unsubscribes++; current = null; return true; },
          };
          return current;
        },
      };
      Object.defineProperty(window, 'Notification', { value: notification });
      Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', { get: () => manager });
      mock.ready = window.Notification === notification;
    }, endpoint);
    await page.goto(base + '/?view=analysis');
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await login(page);
    const analysis = page.locator('[data-action="nav-analysis"][aria-current="page"]');
    await analysis.waitFor();
    const settings = page.locator('[data-action="nav-settings"]');
    await settings.click();
    await page.getByRole('group',{name:'设置分区'}).getByRole('button',{name:'消息通知'}).click();
    const card = page.getByRole('region', { name: '开盘提醒' });
    const toggle = card.getByRole('switch', { name: '本设备推送' });
    const review = page.getByRole('region', { name: '定时 AI 分析' });
    const reviewToggle = review.getByRole('switch', { name: '定时 AI 分析' });
    await toggle.waitFor();
    await review.getByRole('switch', { checked: false }).waitFor();
    assert.deepEqual(reviewWrites, []);
    assert.match(await review.innerText(), /开盘后 1 小时[\s\S]+北京时间 23:30[\s\S]+新闻[\s\S]+计入 AI 额度/);
    await reviewToggle.click();
    await review.getByText(/未能保存定时分析/).waitFor();
    assert.equal(await reviewToggle.getAttribute('aria-checked'), 'false');
    await reviewToggle.click();
    await review.getByRole('switch', { checked: true }).waitFor();
    assert(await page.evaluate(() => window.pushMock.ready && !window.pushMock.prompts));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.match(await card.innerText(), /22:32[\s\S]+23:00[\s\S]+01:30[\s\S]+05:00/);
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await toggle.click();
    await card.getByText(/未能开启推送/).waitFor();
    assert.equal(await page.evaluate(() => window.pushMock.unsubscribes), 1);
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await toggle.click();
    await card.getByRole('switch', { checked: true }).waitFor();
    assert.equal(await page.evaluate(() => window.pushMock.prompts), 1);
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: '.local-data/test-evidence/ui/push320.png' });

    await page.evaluate(() => {
      const worker = navigator.serviceWorker;
      worker.dispatchEvent(new MessageEvent('message', { source: worker.controller, data: { type: 'OPEN_ANALYSIS' } }));
    });
    await analysis.waitFor();
    await page.waitForFunction(()=>document.activeElement?.id==='today-plan');
    await settings.click();
    await card.getByRole('switch', { checked: true }).waitFor();
    await review.getByRole('switch', { checked: true }).waitFor();
    const filter=page.getByRole('region',{name:'自定义行情提醒'});
    await filter.locator('select').selectOption('hits');
    await filter.getByText('保存提醒条件').click();
    await filter.getByText(/至少设置一个触发条件/).waitFor();
    await filter.locator('[name=move]').fill('2.5');
    await filter.getByText('保存提醒条件').click();
    await filter.getByText(/已更新所有订阅设备/).waitFor();
    const preferences=(await (await page.request.get(base+'/api/state')).json()).state.preferences;
    assert.equal(preferences.alerts.move,2.5);
    assert.equal(preferences.alerts.mode,'hits');
    await filter.locator('select').selectOption('minute');
    await filter.getByLabel('同一条件冷却时间（分钟）').fill('12');
    await filter.getByText('保存提醒条件').click();
    await filter.getByText(/已更新所有订阅设备/).waitFor();
    const crossings=(await (await page.request.get(base+'/api/state')).json()).state.preferences.alerts;
    assert.deepEqual(crossings,{mode:'minute',above:null,below:null,move:2.5,cooldown:12});
    assert.equal(await reviewToggle.getAttribute('aria-checked'), 'true');
    await filter.locator('select').selectOption('all');
    await filter.locator('[name=move]').fill('');
    await filter.getByText('保存提醒条件').click();
    await filter.getByText(/已更新所有订阅设备/).waitFor();
    assert.equal(await filter.locator('[name=cooldown]').count(),0);
    assert.equal((await (await page.request.get(base+'/api/state')).json()).state.preferences.alerts.cooldown,undefined);
    await toggle.click();
    await card.getByRole('switch', { checked: false }).waitFor();
    assert.equal(await reviewToggle.getAttribute('aria-checked'), 'true');
    assert.equal(await page.evaluate(() => window.pushMock.unsubscribes), 2);
    await page.evaluate(() => { window.pushMock.permission = 'default'; window.pushMock.result = 'denied'; });
    await toggle.click();
    await card.getByText(/通知已被阻止/).waitFor();
    await page.evaluate(() => Object.defineProperty(navigator, 'userAgent', { value: 'iPhone' }));
    await page.locator('[data-action="nav-decision"]').click();
    await settings.click();
    await card.getByText(/请在 Safari/).waitFor();
    assert.equal(await toggle.count(), 0);
    await review.getByRole('switch', { checked: true }).waitFor();
    await reviewToggle.click();
    await review.getByRole('switch', { checked: false }).waitFor();
    assert.deepEqual(reviewWrites, [{ enabled: true }, { enabled: true }, { enabled: false }]);
    const watch=page.getByRole('region',{name:'自选与账户提醒'});
    for(const [symbol,group] of [['tsla','科技'],['qqq','指数']]) {
      await watch.getByRole('button',{name:/添加自选/}).click();
      await watch.getByLabel('证券代码',{exact:true}).fill(symbol);
      await watch.getByLabel('自选分组',{exact:true}).fill(group);
      await watch.locator('[name=move]').fill('3');
      await watch.getByRole('button',{name:'保存自选'}).click();
      await watch.getByRole('button',{name:'编辑 '+symbol.toUpperCase(),exact:true}).waitFor();
    }
    await watch.getByRole('button',{name:'上移 QQQ'}).click();
    await watch.getByText('自选顺序已更新。').waitFor();
    await watch.getByText(/账户净值与回撤 ·/).click();
    await watch.locator('[name=drawdown]').fill('5');
    await watch.getByRole('button',{name:'保存账户提醒'}).click();
    await watch.getByText('账户提醒已更新。').waitFor();
    const savedWatch=(await (await page.request.get(base+'/api/state')).json()).state.preferences.watch;
    assert.deepEqual(savedWatch.items.map(i=>[i.symbol,i.group,i.move]),[['QQQ','指数',3],['TSLA','科技',3]]);
    assert.equal(savedWatch.account.drawdown,5);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await watch.getByRole('button',{name:'编辑 QQQ',exact:true}).click();
    await watch.getByRole('button',{name:'移除自选'}).click();
    await watch.getByRole('button',{name:'确认移除及取消提醒'}).click();
    await watch.getByText('QQQ 已移出自选。').waitFor();
    await page.getByRole('group',{name:'设置分区'}).getByRole('button',{name:'账户偏好'}).click();
    await page.evaluate(()=>{
      const worker=navigator.serviceWorker;
      worker.dispatchEvent(new MessageEvent('message',{source:worker.controller,data:{type:'OPEN_ALERTS',eventId:'watch-123'}}));
    });
    const inbox=page.getByRole('region',{name:'提醒记录'});
    await inbox.getByText('TSLA 较昨收达到 3%').waitFor();
    await inbox.getByText('已受理 1 · 失败 1').waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(saved, false);
    assert(requests.every(req => req.url === base + '/api/push'));
    const save = ['POST', { subscription: { endpoint, keys: { p256dh: 'test', auth: 'test' } } }];
    assert.deepEqual(requests.filter(req => req.method !== 'GET').map(req => [req.method, req.data]), [
      save, save,
      ['POST', { check: endpoint }],
      ['DELETE', { endpoint }],
    ]);
    assert.deepEqual(errors, []);
    console.log('PASS: account AI schedule, opt-in push, unsubscribe, permission denial and notification navigation');
  } finally {
    await context.close();
  }
}
