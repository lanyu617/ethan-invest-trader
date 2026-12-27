// Run with node --import tsx tests/research-study-v2-browser.mjs.
// The real cash-history parent and child are bundled in memory. Every request is
// intercepted in an offline, disposable browser context. No account or server.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {researchFixture} from './fixtures/research-snapshot.mjs';
import {V2_POLICY,V2_STRATEGIES,parseResearchSnapshotV2,studyPeriodsV2} from '../src/research-contract-v2.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const {outputFiles}=await build({
  absWorkingDir:root,bundle:true,write:false,jsx:'automatic',outdir:'memory-only',
  loader:{'.module.css':'local-css'},define:{'process.env.NODE_ENV':'"production"'},
  stdin:{resolveDir:root,loader:'tsx',contents:`
    import './src/app/globals.css';
    import {createRoot} from 'react-dom/client';
    import {StrategyPerformance} from './src/components/strategy-performance';
    createRoot(document.getElementById('root')).render(<StrategyPerformance lab owner="offline-test"/>);
  `},
});
const css=outputFiles.find(x=>x.path.endsWith('.css')).text;
const js=outputFiles.find(x=>x.path.endsWith('.js')).text;
const html='<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<link rel="icon" href="data:,"><style>'+css+'</style><main class="page"><h2>离线联调 · 合成数据</h2><div id="root"></div></main>'+
  '<script>'+js.replaceAll('</script','<\\/script')+'</script></html>';
const original=researchFixture(126);
const sessions=researchFixture(252).series[0].values.map(p=>p[0]);
const origin='http://offline.invalid';

function synthetic(initialCash,window,symbol='TQQQ'){
  const days=sessions.slice(-window);
  const {revision,inputHash,computedAtUtc,asOfTradingDay}=original;
  // High, trough, recovery, then a loss. The third strategy never enters.
  const paths=V2_STRATEGIES.map((_,i)=>days.map((day,j)=>{
    const factor=i===2 ? 1 : j===2 ? 1.1 : j===5 ? .7 : j===10 ? 1.12 : j===window-1 ? (symbol==='TSLA'?1.03:.95)+i*.005 : .99;
    return [day,Math.round(initialCash*factor*100)/100];
  }));
  const series=V2_STRATEGIES.map((id,i)=>{
    const values=paths[i];
    let high=initialCash,previous=initialCash,drawdownPct=0,underwater=0,maxDrawdownDays=0,positive=0;
    const returns=values.map(([,value],j)=>{
      high=Math.max(high,value);
      underwater=value<high?underwater+1:0;
      maxDrawdownDays=Math.max(maxDrawdownDays,underwater);
      drawdownPct=Math.min(drawdownPct,100*(value/high-1));
      if((j+1)%21===0&&value>(values[j-21]?.[1]??initialCash))positive++;
      const gain=value/previous-1;
      previous=value;
      return gain;
    });
    const mean=returns.reduce((a,b)=>a+b,0)/window;
    const sd=Math.sqrt(returns.reduce((sum,r)=>sum+(r-mean)**2,0)/(window-1));
    return {id,version:'1.0.0',equity:previous,returnPct:100*(previous/initialCash-1),drawdownPct,maxDrawdownDays,
      volatilityPct:sd*Math.sqrt(252)*100,sharpe:sd?mean/sd*Math.sqrt(252):null,stabilityPct:positive/(window/21)*100,
      exposurePct:i===2?0:75,trades:i===2?0:1,costs:i===2?0:.75,values,periods:studyPeriodsV2(values,paths[0],initialCash)};
  });
  return parseResearchSnapshotV2({...V2_POLICY,symbol,initialCash,window,startDay:days[0],
    revision,inputHash,computedAtUtc,asOfTradingDay,series});
}

async function waitForRead(pending){
  let timer;
  try{
    await Promise.race([pending.started.promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Expected an intercepted request')),4000);
    })]);
  }finally{clearTimeout(timer);}
}

const browser=await chromium.launch({headless:true,channel:'chrome',
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
try{
  for(const width of [1440,390,320]){
    const context=await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width,height:900},
      isMobile:width<800,hasTouch:width<800});
    const page=await context.newPage(),errors=[],reads=[];
    page.setDefaultTimeout(4000);
    page.on('pageerror',e=>errors.push(e.message));
    let state='ready',pending,parentPending,denyParent=false;
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());
      const json=(data,status=200)=>route.fulfill({status,json:data}).catch(()=>{});
      if(url.origin===origin&&route.request().method()==='GET'){
        if(url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
        if(url.pathname==='/api/research/v1/latest'&&url.search==='?window=126'){
          reads.push('v1');
          if(parentPending){const p=parentPending;parentPending=null;p.started.resolve();await p.release.promise;}
          return denyParent?json({},401):json({status:'ready',snapshot:original});
        }
        if(url.pathname==='/api/research/v2/latest'&&/^\?symbol=(TQQQ|TSLA)&capital=(500|2000|10000)&window=(21|63|126|252)$/.test(url.search)){
          const amount=Number(url.searchParams.get('capital')),days=Number(url.searchParams.get('window'));
          const target=state,symbol=url.searchParams.get('symbol');
          reads.push(symbol+'-'+amount+'-'+days);
          if(pending){const p=pending;pending=null;p.started.resolve();await p.release.promise;}
          if(typeof target==='number')return json({},target);
          if(target==='empty')return json({status:'empty',snapshot:null});
          const snapshot=synthetic(amount,days,symbol);
          if(target==='invalid')return json({status:'ready',snapshot:{...snapshot,symbol:'QQQ'}});
          return json({status:target,snapshot});
        }
      }
      errors.push('Unexpected URL '+url.pathname);
      return route.abort();
    });
    try{
      await page.goto(origin+'/');
      const panel=page.getByRole('region',{name:'Lab 日线研究'});
      const toggle=page.getByRole('button',{name:/日线研究对照/});
      const refresh=panel.getByRole('button',{name:'刷新日线研究'});
      const table=panel.getByRole('table',{name:'八种日线策略表现'});
      const parent=page.getByRole('region',{name:'双策略对比'});
      const symbol=panel.getByLabel('研究标的');
      const capital=panel.getByLabel('研究本金'),window=panel.getByLabel('研究窗口');
      const picker=panel.getByRole('combobox',{name:'日线对照策略'});
      const chart=panel.getByRole('slider');
      const resume=()=>page.evaluate(()=>{window.dispatchEvent(new Event('pagehide'));window.dispatchEvent(new Event('pageshow'));});
      const slots=new Set();
      async function verify(amount,n,ticker='TQQQ'){
        await table.waitFor();
        const study=synthetic(amount,n,ticker);
        const slot=ticker+'-'+amount+'-'+n;
        assert.equal(reads.at(-1),slot);
        assert.equal(await symbol.inputValue(),ticker);
        const text=await panel.innerText();
        assert.ok(text.includes(ticker+' · 拆股调整'));
        assert.ok(text.includes('与 '+ticker+' 长持对照'));
        if(ticker==='TSLA'){
          assert.match(text,/TSLA 独立快照/);
          assert.doesNotMatch(text,/与原表同批|数据批次与原表不同|截止日与原表不同/);
        }else{
          assert.match(text,/与原表同批/);
          assert.doesNotMatch(text,/TSLA 独立快照/);
        }
        assert.equal(await capital.inputValue(),String(amount));
        assert.equal(await window.inputValue(),String(n));
        assert.ok((await panel.innerText()).includes(study.startDay+' 至 '+study.asOfTradingDay));
        assert.equal(await table.locator('tbody tr').count(),8);
        const equity=await table.locator('tbody tr td:first-of-type small').allTextContents();
        assert.deepEqual(equity,study.series.map(s=>s.equity.toLocaleString('en-US',{style:'currency',currency:'USD'})));
        assert.equal(await chart.getAttribute('aria-valuemax'),String(n));
        assert.equal(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
        assert.ok(await table.locator('td,th').evaluateAll(cells=>cells.every(cell=>cell.scrollWidth<=cell.clientWidth+1)));
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
        assert.ok((await chart.getAttribute('aria-valuetext')).startsWith(ticker+'，'));
        slots.add(slot);
      }
      await toggle.waitFor();
      assert.deepEqual(reads,['v1']);
      if(width>800)await toggle.press('Enter');else await toggle.tap();
      await verify(10000,126);
      const opened=reads.length;
      assert.equal(await picker.inputValue(),'momentum');
      assert.match(await panel.innerText(),/期末仍低于本金/);
      await chart.press('Home');
      assert.equal(await chart.getAttribute('aria-valuenow'),'0');
      await chart.press('ArrowRight');
      assert.equal(await chart.getAttribute('aria-valuenow'),'1');
      await chart.press('End');
      assert.equal(await chart.getAttribute('aria-valuenow'),'126');
      await panel.getByRole('button',{name:'定位回撤谷底'}).click();
      assert.equal(await chart.getAttribute('aria-valuenow'),'6');
      assert.match(await chart.getAttribute('aria-valuetext'),/-36\.36%/);
      assert.match(await panel.innerText(),/距谷底 5 个交易日/);
      if(width>800)await chart.click();else await chart.tap();
      assert.ok(Math.abs(Number(await chart.getAttribute('aria-valuenow'))-63)<=1);
      await panel.getByRole('button',{name:/回到期末/}).click();
      assert.equal(await chart.getAttribute('aria-valuenow'),'126');
      await panel.locator('summary').click();
      await panel.getByRole('table',{name:'本段与长持的市况比较'}).waitFor();
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await table.getByRole('button',{name:'对照区间突破'}).click();
      assert.match(await panel.innerText(),/区间突破未成交/);
      assert.equal(await chart.count(),0);
      await picker.selectOption('trend');
      await chart.waitFor();
      assert.equal(reads.length,opened);
      for(const [amount,days] of [[10000,[21,63,252]],[500,[252,63,126,21]],[2000,[21,126,252,63]]]){
        for(const n of days){
          const count=reads.length;
          if(await capital.inputValue()!==String(amount))await capital.selectOption(String(amount));
          else await window.selectOption(String(n));
          await verify(amount,n);
          assert.equal(reads.length,count+1);
          assert.equal(await picker.inputValue(),'trend');
        }
      }
      // Preserve the current amount, period and strategy when changing only the ticker.
      const beforeSwitch=reads.length;
      await symbol.selectOption('TSLA');
      await verify(2000,63,'TSLA');
      assert.equal(reads.length,beforeSwitch+1);
      assert.equal(await picker.inputValue(),'trend');
      for(const [amount,days] of [[2000,[21,126,252]],[500,[252,63,126,21]],[10000,[21,63,252,126]]]){
        for(const n of days){
          const count=reads.length;
          if(await capital.inputValue()!==String(amount))await capital.selectOption(String(amount));
          else await window.selectOption(String(n));
          await verify(amount,n,'TSLA');
          assert.equal(reads.length,count+1);
        }
      }
      await capital.selectOption('2000');
      await verify(2000,126,'TSLA');
      await panel.getByRole('button',{name:'沿用原表本金和窗口'}).click();
      await verify(10000,126,'TSLA');
      state='stale';
      await refresh.click();
      await panel.getByText('已过期',{exact:false}).waitFor();
      await verify(10000,126,'TSLA');
      state='ready';
      await symbol.selectOption('TQQQ');
      await verify(10000,126);
      await window.selectOption('63');
      await verify(10000,63);
      state='empty';
      const beforeEmpty=reads.length;
      await symbol.selectOption('TSLA');
      await panel.getByText('还没有发布',{exact:false}).waitFor();
      assert.match(await panel.innerText(),/TSLA · \$10,000 · 近 63 日/);
      assert.equal(reads.length,beforeEmpty+1);
      assert.equal(await panel.locator('table,polyline').count(),0);
      assert.ok(await parent.isVisible());
      state='ready';
      await symbol.selectOption('TQQQ');
      await verify(10000,63);
      const count=reads.length;
      await panel.getByRole('button',{name:'沿用原表本金和窗口'}).click();
      await verify(10000,126);
      assert.equal(reads.length,count+1);
      for(const [outcome,text] of [['stale','已过期'],['empty','还没有发布'],['invalid','未通过校验'],[503,'暂时无法读取']]){
        state=outcome;
        await refresh.click();
        await panel.getByText(text,{exact:false}).waitFor();
        if(state!=='stale')assert.equal(await panel.locator('table,polyline').count(),0);
      }
      state='ready';
      await refresh.click();
      await verify(10000,126);
      for(const late of ['ready',401,403]){
        const old={started:Promise.withResolvers(),release:Promise.withResolvers()};
        state=late;pending=old;
        await symbol.selectOption('TSLA');
        await waitForRead(old);
        assert.equal(await panel.locator('table,polyline').count(),0);
        assert.doesNotMatch(await panel.innerText(),/与原表同批/);
        state='ready';
        await symbol.selectOption('TQQQ');
        await verify(10000,126);
        old.release.resolve();
        await page.waitForTimeout(75);
        await verify(10000,126);
      }
      for(const denied of [401,403]){
        // A late denial for the abandoned window may not clear the active window.
        const old={started:Promise.withResolvers(),release:Promise.withResolvers()};
        state=denied;pending=old;
        await window.selectOption('21');
        await waitForRead(old);
        assert.equal(await chart.count(),0);
        state='ready';
        await window.selectOption('63');
        await verify(10000,63);
        old.release.resolve();
        await page.waitForTimeout(75);
        await verify(10000,63);
        // A current denial must abort an older successful v1 visibility read.
        const parentRead={started:Promise.withResolvers(),release:Promise.withResolvers()};
        parentPending=parentRead;
        await resume();
        await waitForRead(parentRead);
        state=denied;
        await refresh.click();
        await page.getByText('无法验证登录身份',{exact:false}).waitFor();
        await panel.waitFor({state:'detached'});
        await parent.waitFor({state:'detached'});
        assert.ok(!(await page.locator('body').innerText()).includes(original.asOfTradingDay));
        const deniedCount=reads.length;
        parentRead.release.resolve();
        await resume();
        await page.waitForTimeout(75);
        assert.equal(reads.length,deniedCount);
        assert.equal(await parent.count(),0);
        state='ready';
        await page.getByRole('button',{name:'重试',exact:true}).click();
        await toggle.waitFor();
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');
        await toggle.click();
        await verify(10000,126);
      }
      for(const denied of [401,403]){
        // A denial on the current TSLA selection also invalidates all TQQQ results.
        state=denied;
        await symbol.selectOption('TSLA');
        await page.getByText('无法验证登录身份',{exact:false}).waitFor();
        await panel.waitFor({state:'detached'});
        await parent.waitFor({state:'detached'});
        assert.ok(!(await page.locator('body').innerText()).includes(original.asOfTradingDay));
        const deniedCount=reads.length;
        await resume();
        await page.waitForTimeout(75);
        assert.equal(reads.length,deniedCount);
        state='ready';
        await page.getByRole('button',{name:'重试',exact:true}).click();
        await toggle.waitFor();
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');
        await toggle.click();
        await verify(10000,126);
      }
      denyParent=true;
      await resume();
      await panel.waitFor({state:'detached'});
      await parent.waitFor({state:'detached'});
      assert.deepEqual(errors,[]);
      assert.equal(slots.size,24);
      console.log('PASS',width,'px,',slots.size,'slots, two symbols, local chart and period controls, denial and switch races, retry and no overflow');
    }finally{await context.close();}
  }
}finally{await browser.close();}
