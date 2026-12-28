import { useMemo } from 'react';
import { usePageState } from '../../hooks/use-page-state';
import { formatters } from '../../lib/format';
import { readNotes } from '../../lib/portfolio-review';
import { securityHistory, type TradeRound } from '../../lib/transaction-insights';
import { tradeDay, type Entry,type Market,type value } from '../../portfolio';
import { Icon } from '../ui';
import { signed,tone } from './shared';
import { SecurityChart } from './security-chart';
import style from './security-detail.module.css';

type Balance=ReturnType<typeof value>;
type OnDay=(day:string)=>void;
const {usd,pct,qty}=formatters(false);
const labels={buy:'买入',sell:'卖出',dividend:'分红',split:'拆股',income:'调整',cash:'入金','cash-out':'出金'};

function Amount({n}:{n:number|null}){
  return <strong className={tone(n,false)}>{signed(n,false)}</strong>;
}

function EventList({rows,notes,onDay}:{rows:Entry[];notes:Record<string,string>;onDay:OnDay}){
  return <div className={style.events}>
    {rows.map((row,i)=>{
      const day=tradeDay(row);
      const first=!i||tradeDay(rows[i-1])!==day;
      return <div key={row.id}>
        {first&&<><button type="button" className="text-button" onClick={()=>onDay(day)}>{day} · 日历与笔记 ›</button>
          {notes[day]&&<p className={style.memo}>{notes[day]}</p>}</>}
        <div className={style.event}>
          <b>{labels[row.kind]}</b>
          <span>{row.kind==='split'?qty(row.shares)+' → '+qty(row.price):row.kind==='dividend'?usd(row.price-row.fee):
            qty(row.shares)+' 股 × '+usd(row.price)}</span>
          {row.fee>0&&<small>费用 {usd(row.fee)}</small>}
        </div>
        {row.note&&<p className={style.memo}>{row.note}</p>}
      </div>;
    })}
  </div>;
}

export function RoundReview({rounds,reviewNote,onDay,onInspect}:{rounds:TradeRound[];reviewNote?:string;onDay:OnDay;onInspect?:(code:string)=>void}){
  const notes=useMemo(()=>readNotes(reviewNote??''),[reviewNote]);
  const key=onInspect?'transactions.closed':'transactions.detail.'+rounds[0]?.symbol;
  const [limit,setLimit]=usePageState(key+'.limit',20);
  const [expanded,setExpanded]=usePageState(key+'.expanded',new Set<string>());
  function toggle(id:string,open:boolean){
    setExpanded(previous=>{
      if(previous.has(id)===open)return previous;
      const next=new Set(previous);
      if(open)next.add(id);
      else next.delete(id);
      return next;
    });
  }
  const closed=rounds.filter(r=>!!r.end);
  const wins=closed.filter(r=>r.pnl!>=.005).length;
  const net=closed.reduce((n,r)=>n+r.pnl!,0);
  return <section className={'card '+style.rounds} aria-label="交易轮次">
    <div className="between"><h2>交易轮次</h2><small>已完成 {closed.length} 轮</small></div>
    {closed.length>0&&<div className={style.summary}>
      <div><small>完成轮次净盈亏</small><Amount n={net}/></div>
      <div><small>按轮胜率</small><strong>{pct(100*wins/closed.length)}</strong></div>
    </div>}
    <p className={style.note}>从建仓到清零计一轮，分批买卖合并。按美东日期计算持有天数，收益率按本轮累计买入支出计算。净盈亏已计费用和持有期间入账的分红。</p>
    {rounds.slice(0,limit).map(r=><details key={r.rows[0].id} open={expanded.has(r.rows[0].id)} className={style.round}
      onToggle={e=>toggle(r.rows[0].id,e.currentTarget.open)}>
      <summary>
        <span><b>{r.symbol} · 第 {r.index} 轮</b><small>{r.start} 至 {r.end??'持有中'}</small></span>
        <span><Amount n={r.pnl}/><small>{signed(r.rate,false,true)} · {r.days} 天</small></span>
        <Icon name="chevron" size={15}/>
      </summary>
      {expanded.has(r.rows[0].id)&&<><div className={style.numbers}>
        <span>买入支出 <b>{usd(r.totals.bought)}</b></span>
        <span>卖出收入 <b>{usd(r.totals.sold)}</b></span>
        <span>已实现 <Amount n={r.totals.realized}/></span>
        <span>净分红 <b>{usd(r.totals.income)}</b></span>
        <span>费用 <b>{usd(r.totals.fees)}</b></span>
        {onInspect&&<button type="button" className="text-button" data-inspect={'round-'+r.rows[0].id} onClick={()=>onInspect(r.symbol)}>{r.symbol} 个股详情 ›</button>}
      </div>
      <EventList rows={r.rows} notes={notes} onDay={onDay}/></>}
    </details>)}
    {limit<rounds.length&&<button type="button" className="text-button full" onClick={()=>setLimit(n=>n+20)}>
      查看更早的轮次 · 已显示 {limit} / {rounds.length}
    </button>}
    {!rounds.length&&<p className={style.note}>尚无建仓记录。</p>}
  </section>;
}

export function SecurityDetail({symbol,balance,entries,market,rounds,reviewNote,onDay}:{
  symbol:string;balance:Balance;entries:Entry[];market:Market;rounds:TradeRound[];reviewNote?:string;onDay:OnDay;
}){
  const {trades,series,daily,day}=useMemo(()=>securityHistory(symbol,entries,market),[symbol,entries,market]);
  const notes=useMemo(()=>readNotes(reviewNote??''),[reviewNote]);
  const position=balance.positions.find(p=>p.symbol===symbol);
  if(!position)return <p className="notice">当前账本没有 {symbol} 的持仓或交易记录。</p>;
  const contribution=position.total!=null&&balance.total!=null&&Math.abs(balance.total)>=.005?
    position.total/balance.total*100:null;
  const cycles=rounds.filter(r=>r.symbol===symbol);
  const included=new Set(cycles.flatMap(r=>r.rows.map(row=>row.id)));
  const outside=trades.filter(t=>!included.has(t.id));
  return <div className={style.columns}>
    <section className={'card '+style.detail} aria-label={symbol+' 个股详情'}>
      <div className="between"><h2>{symbol}</h2><small>{position.shares?qty(position.shares)+' 股':'当前无持仓'}</small></div>
      <div className={style.summary}>
        <div><small>累计净盈亏</small><Amount n={position.total}/></div>
        <div><small>{day?'美东 '+day.slice(5)+' 收益':'当日收益'}</small><Amount n={daily}/></div>
      </div>
      <div className={style.numbers}>
        <span>卖出已实现 <Amount n={position.realized}/></span>
        <span>浮动盈亏 <Amount n={position.unrealized}/></span>
        <span>净分红 <b>{usd(position.dividends)}</b></span>
        <span>累计贡献 <b>{pct(contribution)}</b></span>
        <span>持仓均价 <b>{usd(position.average)}</b></span>
        <span>累计费用 <b>{usd(position.fees)}</b></span>
      </div>
      <p className={style.note}>个股累计净盈亏占账户累计净盈亏的比例为累计贡献。账户净亏损时，盈利为负贡献。无法归属个股的现金调整及分红不计入个股收益。</p>
      <SecurityChart series={series} symbol={symbol} notes={notes} onDay={onDay}/>
    </section>
    <div>
      <RoundReview rounds={cycles} reviewNote={reviewNote} onDay={onDay}/>
      {!!outside.length&&<section className="card" aria-label="其他证券流水">
        <h2>持仓期外的记录</h2>
        <p className={style.note}>清仓后到账的分红仅计入个股累计收益。</p>
        <EventList rows={outside} notes={notes} onDay={onDay}/>
      </section>}
    </div>
  </div>;
}
