import assert from 'node:assert/strict';
import {marketTime,earlyClose} from '../src/ai/market-clock.mjs';
import {isTradingDay,nextDay} from '../src/ai/market-session.ts';
import {freshState} from '../src/core.ts';

// Independent deterministic prices and ledger. No requests to the broker.
export async function checkPortfolio(context,base){
  const page=await context.newPage();
  try{
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const days=[];
    for(let day='2026-09-01';day<='2026-12-18';day=nextDay(day))if(isTradingDay(day))days.push(day);
    const marks=days.map((day,i)=>({at:marketTime(day,earlyClose(day)?13:16),
      price:Math.round(100*(57+i*.15+Math.sin(i*.3)*2.3+Math.sin(i*.7)*.8))/100}));
    const last=days.length-1;
    const state=freshState();
    const activity=(i,kind,shares,price,fee=0)=>({id:'demo-'+i,kind,shares,price,fee,at:marketTime(days[i],11),note:''});
    state.ledger=[
      activity(0,'cash',0,10000),activity(2,'buy',50,marks[2].price,1),activity(10,'buy',20,marks[10].price,1),
      activity(24,'sell',30,marks[24].price,1),activity(29,'sell',40,marks[29].price,1),
      activity(35,'buy',60,marks[35].price,1),activity(54,'buy',20,marks[54].price,1),
      activity(60,'sell',25,marks[60].price,1),activity(last-2,'cash',0,500),activity(last,'sell',10,marks[last].price,1)
    ];
    await page.route('**/api/state',route=>route.fulfill({json:{state,version:1}}));
    await page.route('**/api/market',route=>route.fulfill({json:{...marks.at(-1),marks,source:'Schwab',dailySource:'Schwab',splits:[]}}));
    await page.route('**/api/schwab',route=>route.fulfill({json:{status:'setup'}}));
    await page.setViewportSize({width:390,height:844});
    await page.goto(base);
    const summary=page.locator('.account-summary');
    const shots='.local-data/test-evidence/ui/';
    const capture=async(target,name)=>target.screenshot({path:shots+name+'.png',style:'.app-header,.bottom-nav,.toast,[data-section-nav]{visibility:hidden}'});
    const changes=summary.locator('details').filter({hasText:'当日资产变化'});
    await changes.locator('summary').click();
    await changes.getByText('估算净值变化').waitFor();
    const total=await summary.locator('.total-gain').innerText();
    await summary.getByRole('button',{name:'1周',exact:true}).click();
    await summary.getByText('近 7 天收益').waitFor();
    assert.notEqual(await summary.locator('.total-gain').innerText(),total);
    assert.match(await summary.innerText(),/净入金 \+\$500.00/);
    await capture(summary,'day-change390');
    await summary.getByText('区间流水').click();
    assert.equal(await page.locator('.trade-row').count(),2);
    await page.getByRole('region',{name:'筛选小计'}).waitFor();
    const dates=page.getByRole('button',{name:/清除日期筛选 美东 .* 至 2026-12-18/});
    await dates.waitFor();
    const detail=page.getByRole('region',{name:'TQQQ 个股详情'});
    const rounds=page.getByRole('region',{name:'交易轮次'});
    const openDetail=async link=>{
      await link.evaluate(node=>node.scrollIntoView({block:'center'}));
      const top=await page.evaluate(()=>window.scrollY);
      const url=page.url();
      await link.click();
      await detail.waitFor();
      assert.equal(page.url(),url);
      assert.equal(await page.evaluate(()=>JSON.stringify(history.state).includes('TQQQ')),false);
      assert.equal(await page.evaluate(()=>window.scrollY),0);
      return top;
    };
    const verifyReturn=async(link,top)=>{
      await link.waitFor();
      await page.waitForFunction(y=>Math.abs(window.scrollY-y)<2,top,{timeout:3000});
      assert.equal(await link.evaluate(el=>el===document.activeElement),true);
    };
    const trade=page.locator('.trade-row').getByRole('button',{name:'TQQQ 个股详情'}).first();
    const ledgerTop=await openDetail(trade);
    await page.getByRole('button',{name:/返回交易流水/}).click();
    await verifyReturn(trade,ledgerTop);
    assert.equal(await page.locator('.trade-row').count(),2);
    assert.ok(await dates.isVisible());
    await page.locator('[data-action="nav-decision"]').click();
    const position=page.getByRole('button',{name:'打开 TQQQ 个股详情'});
    const homeTop=await openDetail(position);
    assert.ok(homeTop>100);
    await page.getByRole('button',{name:/返回总览/}).waitFor();
    await page.goBack();
    await verifyReturn(position,homeTop);
    assert.equal(await changes.evaluate(el=>el.open),true);
    await page.goForward();
    await page.getByRole('button',{name:/返回总览/}).click();
    await verifyReturn(position,homeTop);
    const change=changes.locator('[data-inspect="change-TQQQ"]');
    const changeTop=await openDetail(change);
    await page.getByRole('button',{name:/返回总览/}).click();
    await verifyReturn(change,changeTop);
    await openDetail(position);
    await rounds.getByText(/已完成 1 轮/).waitFor();
    await capture(detail,'security-demo');
    await capture(rounds,'rounds-demo');
    await page.getByRole('button',{name:/查看TQQQ流水/}).click();
    await page.getByRole('button',{name:'清除证券筛选 TQQQ'}).waitFor();
    await page.waitForFunction(()=>!history.state?.traderDetail);
    assert.equal(await page.evaluate(()=>window.scrollY),0);
    assert.equal(await dates.count(),0);
    await page.getByRole('button',{name:'历史清仓',exact:true}).click();
    await rounds.getByText(/第 1 轮/).waitFor();
    await rounds.locator('summary').first().click();
    const round=rounds.getByRole('button',{name:/TQQQ 个股详情/});
    const roundTop=await openDetail(round);
    await page.getByRole('button',{name:/返回历史清仓/}).click();
    await verifyReturn(round,roundTop);
    assert.equal(await rounds.locator('details[open]').count(),1);
    console.log('PASS: stock detail returns to filtered ledger, home, daily change and expanded round with position and focus');
    await page.locator('[data-action="nav-review"]').click();
    await page.getByRole('button',{name:'收益归因',exact:true}).click();
    await page.getByRole('group',{name:'每日收益热力图'}).waitFor();
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:shots+'report-demo.png'});
    await page.setViewportSize({width:320,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
    console.log('PASS: daily funding and range drill-down, holding detail, reopening after a full exit and reports');
  }finally{await page.close();}
}
