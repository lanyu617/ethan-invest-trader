import {isTradingDay,nextDay} from '../src/ai/market-session.ts';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {researchFixture} from './fixtures/research-snapshot.mjs';

function stats(){
  const initial=10000,version='test-policy';
  const points=[['2026-12-09',9940,9990,9990],['2026-12-10',10120,10100,10100],
    ['2026-12-11',10300,10150,10250]].map(([day,hold,rules,ai],i)=>({
      day,price:50,equity:{hold,rules,ai},closed:true,incomplete:i===0,impact:i===2?100:null,
      reviewed:i===2,deferred:i===2,utilization:{hold:99,rules:54,ai:49},trades:{hold:1,rules:2,ai:1}
    }));
  const metrics=Object.fromEntries(Object.entries(points.at(-1).equity).map(([k,equity])=>[k,
    {equity,returnPct:(equity/initial-1)*100,drawdownPct:-.6,utilizationPct:points[2].utilization[k],trades:points[2].trades[k]}]));
  const day=points.at(-1).day;
  const order={side:'buy',kind:'limit',price:46.5,shares:7,placedAt:day+'T14:32:20Z'};
  const details=[{...points.at(-1),asOf:day+'T21:00:00Z',version,note:'',
    cash:{hold:0,rules:5150,ai:5600},shares:{hold:206,rules:100,ai:93},
    decision:{at:day+'T15:31:13Z',verdict:'observe',model:'test-model',reason:'测试复核依据',applied:true,canceled:1},
    orders:[{...order,account:'ai',status:'canceled',ifKept:{at:day+'T16:00:00Z',price:46.48,fee:.33,impact:-24.31}},
      {...order,account:'rules',status:'filled',fill:{at:day+'T16:00:00Z',price:46.48,fee:.33}}]}];
  const attribution={reviews:1,deferrals:1,avoided:1,missed:0,avoidedUsd:100,missedUsd:0,difference:100};
  const history=points.map(({day},i)=>({day,closed:true,incomplete:{option:false,future:false},
    equity:{option:initial+110*i,future:initial-60*i},trades:{option:2,future:2},
    paired:{option:{trend:110,reversal:-98},future:{trend:-60,reversal:52}}}));
  const contract='QQQ261214C00640000',at=day+'T15:30:04Z',quoteAt=day+'T15:15:00Z';
  const fill={symbol:contract,at,quoteAt,direction:'long',fee:.65,action:'open',price:3.4,pnl:null,reason:'早盘上涨'};
  const account=(equity,fills)=>({equity,cash:equity,position:null,note:'定时平仓',incomplete:false,fills});
  const record={day,asOf:day+'T21:00:04Z',closed:true,slot:'16:00',changePct:.5,direction:'long',
    option:account(10220,[fill,{...fill,at:day+'T17:00:03Z',action:'close',price:4.51,reason:'定时平仓',pnl:109.7}]),
    future:account(9880,[])};
  const measure=equity=>({equity,returnPct:(equity/initial-1)*100,drawdownPct:-1,trades:6,gaps:0});
  const derivatives={initial,points:history,details:[record],metrics:{option:measure(10220),future:measure(9880)}};
  return {initial,version,points,details,metrics,attribution,gaps:1,derivatives,short:{
    points:[{day:'2026-12-11',equity:{stock:10100,option:9920},closed:true,gaps:{stock:false,option:true}}],
    details:[{day:'2026-12-11',slot:'16:00',stock:{note:'止盈',equity:10100,fills:[]},
      option:{note:'止损',equity:9920,gap:true,fills:[{at:Date.parse('2026-12-11T16:00:00Z'),side:'sell',
        symbol:'QQQ261214C00675000',units:1,price:2,fee:.65,pnl:-80}]}}]}};
}

export async function checkPerformance(browser,base,login){
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  try {
    const page=await context.newPage();
    await page.clock.setFixedTime(new Date('2026-12-13T13:00:00Z'));
    const requests=[],errors=[],model=[],days=[],imports=[],research=[],daily=[];
    let mode='empty';
    page.on('pageerror',e=>errors.push(e.message));
    await context.route('**/api/market',route=>route.fulfill({status:503,json:{}}));
    await context.route('**/api/market-alerts**',route=>route.fulfill({json:{recent:[]}}));
    await context.route('**/api/ai',route=>{
      if(route.request().method()==='POST')model.push(route.request().postDataJSON());
      return route.fulfill({status:503,json:{}});
    });
    await context.route('**/api/state',route=>{
      if(route.request().method()==='GET') return route.continue();
      const {state,version}=route.request().postDataJSON();
      return route.fulfill({json:{state,version:version+1}});
    });
    await context.route('**/api/research/v1/latest*',route=>{
      const window=Number(new URL(route.request().url()).searchParams.get('window'));
      research.push(window);
      return route.fulfill({json:window===21||window===63?
        {status:window===21?'ready':'stale',snapshot:researchFixture(window)}:{status:'empty',snapshot:null}});
    });
    await context.route('**/api/performance*',route=>{
      requests.push(route.request().method());
      if(mode==='error')return route.fulfill({status:503,json:{}});
      if(new URL(route.request().url()).searchParams.get('series')==='lab') {
        daily.push(true);
        const rows=[];
        for(let day='2026-12-11';rows.length<302;day=nextDay(day,-1)) {
          if(!isTradingDay(day)) continue;
          const n=rows.length, open=90-n*.08+5*Math.sin(n*.17);
          rows.unshift({day,open,close:open+Math.cos(n)});
        }
        return route.fulfill({json:{rows}});
      }
      const data=stats();
      const params=new URL(route.request().url()).searchParams;
      const day=params.get('day');
      if(params.get('origin')==='schwab'){
        imports.push(day);
        if(mode==='pending') return route.fulfill({json:{pending:true}});
        data.initial=2000;
        for(const p of data.points)for(const key in p.equity)p.equity[key]/=5;
        for(const key in data.metrics)data.metrics[key].equity/=5;
        data.attribution.difference=20;
        data.origin={at:'2026-12-10T16:02:12Z',cash:200,shares:30,price:50,initial:2000,
          other:[{symbol:'GOOGL',shares:1,price:300}]};
        data.minute={enabled:true,status:'partial',at:'2026-12-11T20:35:05Z',
          summary:{paper:'saved',short:'idle',derivatives:'partial',portfolio:'duplicate',
            portfolioShort:'waiting',portfolioDerivatives:'stale'},
          lastSuccess:{paper:'2026-12-11T20:35:05Z'},coverage:{day:'2026-12-11',expected:366,completed:365}};
        data.details[0].note='独立持仓模拟';
        data.short.details[0].stock.equity=2020;
        data.short.points[0].equity.stock=2020;
      }
      if(day && new URL(route.request().url()).searchParams.get('series')==='derivatives') {
        return route.fulfill({json:{detail:{...data.derivatives.details[0],day},bars:[{day,slot:'09:32'}]}});
      }
      if(day){
        days.push(day);
        const detail={...data.details[0],day,signals:[{status:'normal'}],snapshots:[],parameters:{feeRate:.001}};
        if(day!==data.details[0].day){
          detail.note='历史模拟记录';
          detail.orders=[];
          detail.decision=null;
        }
        return route.fulfill({json:{detail,bars:[{at:day+'T14:31:00Z',open:47,high:48,low:46,close:47}]}});
      }
      return route.fulfill({json:mode==='empty'?{...data,points:[],details:[],
        derivatives:{...data.derivatives,points:[],details:[]}}:data});
    });
    await page.goto(base);
    await login(page);
    await page.locator('[data-action="nav-analysis"]').click();
    const view=page.getByRole('button',{name:'策略表现',exact:true});
    const group=page.getByRole('group',{name:'买入方式'});
    await group.getByRole('radio',{name:'固定跌幅'}).check();
    assert.deepEqual(requests,[]);
    await view.click();
    const panel=page.getByRole('region',{name:'策略表现',exact:true});
    await panel.getByText('等待首个交易日').waitFor();
    assert.equal(await panel.getByRole('slider').count(),0);
    const tab=name=>panel.getByRole('button',{name,exact:true}).click();
    await tab('纳指期权与期货');
    await panel.getByText('等待首次采样').waitFor();
    await tab('TQQQ');
    mode='error';
    await panel.getByRole('button',{name:'刷新',exact:true}).click();
    await panel.getByRole('alert').waitFor();
    mode='loaded';
    await panel.getByRole('button',{name:'重试',exact:true}).click();
    await panel.getByText(/1 个交易日行情不完整/).waitFor();
    await panel.getByText('+$100.00',{exact:true}).waitFor();
    const impact=panel.getByRole('region',{name:'AI 分期复盘'});
    await impact.getByRole('button',{name:'60 日'}).click();
    await impact.getByLabel('暂缓效果分组').selectOption('model');
    await impact.getByText('test-model',{exact:true}).waitFor();
    await impact.getByLabel('暂缓效果分组').selectOption('version');
    await impact.getByText('test-policy',{exact:true}).waitFor();
    await impact.getByLabel('暂缓效果分组').selectOption('regime');
    await tab('排行榜');
    const board=panel.getByRole('region',{name:'策略排行榜'});
    await board.getByText(/1 个交易日 · 4 组可比/).waitFor();
    await board.getByLabel('扣除 AI 复核费').uncheck();
    await board.getByText(/1 个交易日 · 5 组可比/).waitFor();
    await board.getByLabel('榜单排序').selectOption('winRate');
    await board.getByText(/未参与排名/).click();
    for(const width of [320,390,1100]){
      await page.setViewportSize({width,height:880});
      assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:'.local-data/test-evidence/ui/board'+width+'.png',fullPage:true});
    }
    await board.getByRole('button',{name:'90 日'}).click();
    await board.getByText(/2 个交易日 · 2 组可比/).waitFor();
    await tab('TQQQ');
    const chart=panel.getByRole('slider',{name:'三组累计收益率'});
    await chart.press('Home');
    assert.match(await chart.getAttribute('aria-valuetext'),/2026-12-09.*数据不全.*-0\.60%/);
    await chart.press('End');
    assert.match(await chart.getAttribute('aria-valuetext'),/2026-12-11.*\+2\.50%/);
    const log=panel.getByRole('region',{name:'每日记录'});
    await log.getByText('2026-12-11',{exact:true}).click();
    await log.getByText('测试复核依据').waitFor();
    await log.getByText('已撤销',{exact:true}).waitFor();
    await log.getByText(/若保留，11:00.*撤单影响 -\$24.31/).waitFor();
    await log.getByRole('button',{name:'纯量化'}).click();
    await log.getByText(/11:00 成交 \$46.48/).waitFor();
    await log.getByRole('button',{name:'长持',exact:true}).click();
    await log.getByText('当日无委托').waitFor();
    const verifyDownload=async day=>{
      const saved=page.waitForEvent('download');
      await log.getByRole('button',{name:'审计 JSON'}).click();
      const file=await saved;
      assert.equal(file.suggestedFilename(),'ETHAN_TQQQ_'+day+'.json');
      const audit=JSON.parse(await readFile(await file.path(),'utf8'));
      assert.equal(audit.detail.day,day);
      assert.equal(audit.detail.parameters.feeRate,.001);
      assert.equal(audit.bars[0].at,day+'T14:31:00Z');
    };
    assert.deepEqual(days,[]);
    await verifyDownload('2026-12-11');
    const archive=log.getByLabel('查看历史交易日');
    await archive.selectOption('2026-12-09');
    await log.getByText('历史模拟记录').waitFor();
    const loads=days.length;
    await verifyDownload('2026-12-09');
    assert.equal(loads,days.length,'Archive export should reuse the selected day');
    await archive.selectOption('');
    await log.getByText('测试复核依据').waitFor();
    for(const width of [320,390,1100]){
      await page.setViewportSize({width,height:880});
      await page.evaluate(()=>window.scrollTo(0,0));
      assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:'.local-data/test-evidence/ui/strategy'+width+'.png',fullPage:true});
    }
    await tab('纳指期权与期货');
    await panel.getByRole('slider',{name:'期权与期货累计收益率'}).waitFor();
    const contracts=panel.getByRole('region',{name:'衍生品账户'});
    await contracts.getByText('QQQ 临期期权',{exact:true}).waitFor();
    await contracts.getByText('MNQ 微型纳指期货',{exact:true}).waitFor();
    await contracts.getByText('$10,220.00',{exact:true}).waitFor();
    await panel.getByText('净盈亏 +$109.70',{exact:true}).waitFor();
    await panel.getByText('同日方向对照',{exact:true}).waitFor();
    await panel.getByText('-$294.00',{exact:true}).waitFor();
    for(const width of [320,390,1100]){
      await page.setViewportSize({width,height:880});
      assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:'.local-data/test-evidence/ui/derivatives'+width+'.png',fullPage:true});
    }
    await panel.getByLabel('选择衍生品交易日').selectOption('2026-12-10');
    await panel.getByText('净盈亏 +$109.70',{exact:true}).waitFor();
    const auditFile=page.waitForEvent('download');
    await panel.getByRole('button',{name:'审计 JSON'}).click();
    const exported=await auditFile;
    assert.equal(exported.suggestedFilename(),'ETHAN_DERIVATIVES_2026-12-10.json');
    assert.equal(JSON.parse(await readFile(await exported.path(),'utf8')).bars[0].slot,'09:32');
    await tab('短线');
    await panel.getByText('指数期权动量',{exact:true}).waitFor();
    await panel.getByText('强势股接力',{exact:true}).waitFor();
    await panel.getByRole('slider',{name:'短线累计收益率'}).waitFor();
    await panel.getByText(/16:00.*1 笔成交/).click();
    await panel.getByText(/QQQ261214C00675000.*净盈亏/).waitFor();
    for(const width of [320,390,1100]){
      await page.setViewportSize({width,height:860});
      assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:'.local-data/test-evidence/ui/short'+width+'.png',fullPage:true});
    }
    assert.deepEqual(research,[]);
    const sections=page.getByRole('group',{name:'分析分区'});
    const toLab=sections.getByRole('button',{name:'策略实验室'});
    await toLab.click();
    const lab=panel.getByRole('region',{name:'策略实验室'});
    const source=lab.getByRole('group',{name:'回测数据来源'});
    await source.getByText('嘉信日线 · 本机回测').waitFor();
    await source.getByText(/暂无 Lab 研究快照/).waitFor();
    await lab.getByText(/126 个交易日/).waitFor();
    assert.deepEqual(research,[126]);
    assert.equal(daily.length,1);
    await lab.getByRole('button',{name:/区间突破/}).click();
    await lab.getByText('区间突破 · 最近成交').waitFor();
    await lab.getByLabel('回测窗口').selectOption('21');
    await lab.getByText(/· 21 个交易日 · TQQQ/).waitFor();
    await source.getByText('Lab 研究快照',{exact:true}).waitFor();
    await source.getByText(/生成于北京时间/).waitFor();
    await lab.getByText(/未提供逐笔明细/).waitFor();
    assert.equal(daily.length,1);
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:'.local-data/test-evidence/ui/lab-research-demo.png'});
    await lab.getByText('数据来源与计算口径',{exact:true}).click();
    await lab.getByText(/刷新只读取已发布的结果/).waitFor();
    await lab.getByRole('button',{name:'用嘉信日线重算模拟成交'}).click();
    await source.getByText(/同一组交易日重算/).waitFor();
    assert.equal(daily.length,2);
    await lab.getByLabel('回测窗口').selectOption('63');
    await source.getByText('已过期',{exact:true}).waitFor();
    await lab.getByRole('alert').filter({hasText:/研究快照已过期/}).waitFor();
    assert.equal(daily.length,2);
    await lab.getByLabel('策略排序').selectOption('drawdown');
    await lab.getByLabel('回测窗口').selectOption('252');
    await lab.getByLabel('查看策略').selectOption('recovery');
    await lab.getByText('分段回补 · 最近成交').waitFor();
    await lab.getByText('不同市况下的表现').waitFor();
    await lab.getByLabel('回测窗口').selectOption('-1');
    await lab.getByLabel('查看策略').selectOption('trend');
    await lab.getByText('均线趋势 · 最近成交').waitFor();
    const review=lab.getByRole('region',{name:'稳定性与独立模拟'});
    await review.getByText('新建独立模拟',{exact:true}).click();
    await review.getByLabel('A 权重').selectOption('75');
    await review.getByRole('button',{name:'开始独立模拟'}).click();
    await review.getByText(/已记录 .*上线后跟踪/).waitFor();
    for(const width of [320,390,1100]){
      await page.setViewportSize({width,height:860});
      await page.evaluate(()=>window.scrollTo(0,0));
      assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:'.local-data/test-evidence/ui/lab'+width+'.png'});
    }
    await lab.getByRole('button',{name:'上线后跟踪'}).click();
    await lab.getByRole('region',{name:'独立模拟跟踪'}).waitFor();
    await lab.getByText('等待下一次盘中采样').waitFor();
    await view.click();
    await tab('同期对比');
    const common=panel.getByRole('slider',{name:'五组同期收益率'});
    await common.press('Home');
    assert.match(await common.getAttribute('aria-valuetext'),/2026-12-10.*0\.00%/);
    await common.press('End');
    assert.match(await common.getAttribute('aria-valuetext'),/2026-12-11.*1\.09%/);
    await tab('TQQQ');
    const cash=panel.getByRole('tab',{name:'$10,000 起点'});
    const copy=panel.getByRole('tab',{name:'嘉信持仓起点'});
    assert.equal(await cash.getAttribute('aria-selected'),'true');
    mode='pending';
    await copy.click();
    await panel.getByText('等待嘉信持仓快照').waitFor();
    assert.equal(await chart.count(),0);
    mode='loaded';
    await panel.getByRole('button',{name:'刷新',exact:true}).click();
    await panel.getByText('起始净值 $2,000.00').waitFor();
    await panel.getByText(/最近 12\/11 15:35 美东/).waitFor();
    const monitor=panel.getByLabel('模拟检查状态');
    await monitor.locator('summary').click();
    await monitor.getByText(/缺 1 分钟/).waitFor();
    await monitor.getByText('错过时点').waitFor();
    await log.getByText('2026-12-11',{exact:true}).click();
    await log.getByText('独立持仓模拟').waitFor();
    const imported=page.waitForEvent('download');
    await log.getByRole('button',{name:'审计 JSON'}).click();
    assert.equal((await imported).suggestedFilename(),'ETHAN_TQQQ_SCHWAB_2026-12-11.json');
    assert.equal(imports.at(-1),'2026-12-11');
    await tab('短线');
    await panel.getByText('+1.00%',{exact:true}).first().waitFor();
    await toLab.click();
    await lab.getByText('等待下一次盘中采样').waitFor();
    assert.equal(await lab.getByRole('button',{name:'历史回测'}).count(),0);
    await view.click();
    await tab('TQQQ');
    for(const width of [320,390,1100]){
      await page.setViewportSize({width,height:880});
      assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:'.local-data/test-evidence/ui/snapshot'+width+'.png',fullPage:true});
    }
    await copy.press('ArrowLeft');
    await chart.waitFor();
    assert.equal(await panel.getByText('起始净值 $2,000.00').count(),0);
    await copy.click();
    await panel.getByText('起始净值 $2,000.00').waitFor();
    await page.getByRole('button',{name:'隐藏金额'}).click();
    assert.equal(await panel.getByText('起始净值 $2,000.00').count(),0);
    await page.getByText('策略表现已随隐私模式隐藏。').waitFor();
    assert.equal(await chart.count(),0);
    assert.equal(await page.getByText('测试复核依据').count(),0);
    await page.getByRole('button',{name:'显示金额'}).click();
    await chart.waitFor();
    await sections.getByRole('button',{name:'今日分析'}).click();
    assert(await group.getByRole('radio',{name:'固定跌幅'}).isChecked());
    assert.deepEqual(research,[126,21,63,252]);
    assert.deepEqual(errors,[]);
    assert.deepEqual(model,[]);
    assert(requests.length>=4 && requests.every(m=>m==='GET'));
    console.log('PASS: simulated strategy comparison, on-demand fetch, errors, chart, attribution, daily orders and masking');
  } finally { await context.close(); }
}
