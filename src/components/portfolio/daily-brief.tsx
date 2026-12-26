import type { PlanSummary } from '../ai-analysis';
import { AI_REVIEW_MINUTES } from '../../ai/market-alert';
import { tradingSession } from '../../ai/market-session';
import { localBeijing } from '../../lib/format';
import { alertHit, type AlertRules } from '../../lib/alert-rules';
import { withQuote, type Prices } from '../../lib/broker-portfolio';
import { Icon } from '../ui';

interface Props {
  summary?:PlanSummary;
  block?:string|null;
  masked:boolean;
  live?:Prices[string];
  rules?:AlertRules;
  onAction:(action:string)=>void;
}
const dateTime=(at:number)=>localBeijing(new Date(at)).slice(5,16).replace('-','/').replace('T',' ');

export function DailyBrief({summary,block,masked,live,rules,onAction}:Props) {
  const now=Date.now(), session=tradingSession(now);
  const open=Date.parse(session.start)<=now;
  const plan=open && summary?.latest?.day===session.day?summary.latest:null;
  const stale=summary?.stale || !!plan && Date.parse(plan.expiresAt)<=now;
  const status=block?'暂停':!open?'休市':masked?'已隐藏':!plan?'待计算':stale?'待更新':plan.blocked?'仅观察':plan.verdict?'AI 已复核':'已计算';
  const first=Date.parse(session.start)+AI_REVIEW_MINUTES*60000;
  const next=first>now?first:Date.parse(tradingSession(Date.parse(session.end)).start)+AI_REVIEW_MINUTES*60000;
  const line=masked?'计划已随隐私模式隐藏':block || (!open?'下次开盘 '+dateTime(Date.parse(session.start)):
    !plan?'查看计划或核对最新行情':stale?'持仓、参数或报价已变化，请重新核对':
    plan.blocked?plan.reason||'暂不生成新委托':plan.orders.length?
      plan.orders.length+' 笔计划 · '+dateTime(Date.parse(plan.expiresAt)).slice(-5)+' 前复核':'暂无新增委托');
  const hit=!masked && live && rules && withQuote(null,live)?.source==='嘉信实时'?
    alertHit(rules,live.price,live.close):'';
  return <div className="daily-brief">
    <button type="button" data-action="plan" onClick={()=>onAction('plan')}>
      <span className="brief-title"><Icon name="compass" size={17}/>今日交易计划
        <span className={block?'brief-halt':''}>{status}</span><Icon name="chevron" size={16}/>
      </span>
      <span className="brief-detail">{line}</span>
      {summary?.scheduled && !masked && <span className="brief-detail">下次定时复核 {dateTime(next)} 北京</span>}
    </button>
    {hit && <p role="status">TQQQ · {hit}</p>}
  </div>;
}
