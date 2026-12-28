import type { PlanSummary } from '../ai-analysis';
import { AI_REVIEW_MINUTES } from '../../ai/market-alert';
import { tradingSession } from '../../ai/market-session';
import { localBeijing } from '../../lib/format';
import { alertHit, type AlertRules } from '../../lib/alert-rules';
import { withQuote, type Prices } from '../../lib/broker-portfolio';
import { Icon } from '../ui';

export interface BriefProps {
  summary?:PlanSummary;
  block?:string|null;
  reason?:string|null;
  masked:boolean;
  live?:Prices[string];
  rules?:AlertRules;
  onAction:(action:string)=>void;
}
const dateTime=(at:number)=>localBeijing(new Date(at)).slice(5,16).replace('-','/').replace('T',' ');

export function briefStatus({summary,block,reason,masked,live,rules}:BriefProps,now=Date.now()) {
  const session=tradingSession(now);
  const open=Date.parse(session.start)<=now;
  const plan=open && summary?.latest?.day===session.day?summary.latest:null;
  const stale=summary?.stale || !!plan && Date.parse(plan.expiresAt)<=now;
  const status=block?'暂停':!open?'休市':masked?'已隐藏':!plan?'待计算':stale?'待更新':plan.blocked?'仅观察':plan.verdict?'AI 已复核':'已计算';
  const first=Date.parse(session.start)+AI_REVIEW_MINUTES*60000;
  const next=first>now?first:Date.parse(tradingSession(Date.parse(session.end)).start)+AI_REVIEW_MINUTES*60000;
  const line=masked?'计划已随隐私模式隐藏':block?block===reason?'':block:!open?'下次开盘 '+dateTime(Date.parse(session.start)):
    !plan?'查看计划或核对最新行情':stale?'持仓、参数或报价已变化，请重新核对':
    plan.blocked?plan.reason||'暂不生成新委托':plan.orders.length?
      plan.orders.length+' 笔计划 · '+dateTime(Date.parse(plan.expiresAt)).slice(-5)+' 前复核':'暂无新增委托';
  const hit=!masked && live && rules && withQuote(null,live,now)?.source==='嘉信实时'?
    alertHit(rules,live.price,live.close):'';
  // The broker bar already displays the connection or reconciliation reason.
  const priority=!masked && !!(hit || (block?block!==reason:plan && (stale || plan.blocked || plan.orders.length)));
  return {status,line,hit,priority,paused:!!block,next:summary?.scheduled && !masked?dateTime(next):''};
}

export function DailyBrief({info,onAction}:{info:ReturnType<typeof briefStatus>;onAction:BriefProps['onAction']}) {
  const {status,line,hit,paused,next}=info;
  return <div className="daily-brief">
    <button type="button" data-action="plan" onClick={()=>onAction('plan')}>
      <span className="brief-title"><Icon name="compass" size={17}/>今日交易计划
        <span className={paused?'brief-halt':''}>{status}</span><Icon name="chevron" size={16}/>
      </span>
      {line && <span className="brief-detail">{line}</span>}
      {next && <span className="brief-detail">下次定时复核 {next} 北京</span>}
    </button>
    {hit && <p role="status">TQQQ · {hit}</p>}
  </div>;
}
