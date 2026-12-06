'use client';
import { useRef, useState, type ReactNode } from 'react';
import { validateStrategy, type AppState, type Strategy } from '../core';
import { isCash, symbolOf, validateEntries, type Entry } from '../portfolio';
import type { WorkspaceModel } from '../hooks/use-workspace';
import { errorMessage } from '../lib/client-api';
import { localBeijing, parseBeijing, newYorkDayAnchor } from '../lib/format';
import { Button, Field } from './ui';

function numeric(data: FormData, name: string) {
  const n = Number(String(data.get(name) ?? '').trim());
  if (!Number.isFinite(n)) throw new Error('请输入有效数字。'); return n;
}
export function SaveForm({ id, onSave, children, label = '保存', onCancel }: { id: string; onSave: (data: FormData) => Promise<void>; children?: ReactNode; label?: string; onCancel?: () => void }) {
  const [pending, setPending] = useState(false); const [error, setError] = useState(''); const inFlight = useRef(false);
  return <form id={id} onSubmit={async event => {
    event.preventDefault(); if (inFlight.current) return; const fields = new FormData(event.currentTarget);
    inFlight.current = true; setPending(true); setError('');
    try { await onSave(fields); } catch (e) { setError(errorMessage(e)); } finally { inFlight.current = false; setPending(false); }
  }}><fieldset disabled={pending}>{children}<div id="form-error" className={`form-error ${error ? '' : 'hidden'}`} role="alert">{error}</div><div className="form-actions">{onCancel && <Button kind="secondary" action="close-modal" onClick={onCancel}>取消</Button>}<Button type="submit" id={id === 'confirm-form' ? 'confirm-action' : undefined}>{pending ? '保存中…' : label}</Button></div></fieldset></form>;
}
interface FormProps { model: WorkspaceModel; onDone: () => void; onCancel: () => void }
export function TradeForm({ model, id, onDone, onCancel }: FormProps & { id?: string }) {
  const t = model.state.ledger?.find(entry => entry.id === id);
  const [recordId] = useState(() => t?.id ?? crypto.randomUUID());
  const [kind, setKind] = useState<Entry['kind']>(t?.kind ?? 'buy');
  const cash = isCash(kind);
  return <SaveForm id="ledger-form" label="保存记录" onCancel={onCancel} onSave={async data => {
    const entry: Entry = { id: recordId, kind, price: numeric(data, 'price'), shares: cash ? 0 : numeric(data, 'shares'), fee: cash ? 0 : numeric(data, 'fee'), at: t?.datePrecision==='day' ? t.at : parseBeijing(String(data.get('at'))), note: String(data.get('note') ?? '') };
    if(!cash)entry.symbol=String(data.get('symbol')??'TQQQ').trim().toUpperCase();
    if(t?.datePrecision==='day'){entry.tradeDate=String(data.get('at'));entry.datePrecision='day';entry.at=newYorkDayAnchor(entry.tradeDate,cash?0:16);}
    if(t?.amount!==undefined&&t.kind===kind&&t.price===entry.price&&t.shares===entry.shares&&t.fee===entry.fee)entry.amount=t.amount;
    await model.save(draft => { draft.ledger = validateEntries([...(draft.ledger ?? []).filter(e => e.id !== recordId), entry]); }); onDone();
  }}>
    <label className="field"><span>记录类型</span><select name="kind" value={kind} onChange={e => setKind(e.target.value as Entry['kind'])}><option value="buy">买入</option><option value="sell">卖出</option><option value="cash">Cash · 现金存入</option><option value="cash-out">Cash · 现金取出</option><option value="dividend">分红到账</option><option value="split">手动拆股</option></select></label>
    {!cash&&<Field name="symbol" type="text" label="证券代码" defaultValue={t?symbolOf(t):'TQQQ'} autoCapitalize="characters" maxLength={10} required/>}
    <div className="form-grid"><Field name="price" label={cash ? '金额 / USD' : kind === 'dividend' ? '税前分红 / USD' : kind === 'split' ? '拆后份数' : '成交价 / USD'} defaultValue={t?.price ?? ''} required/>{!cash && <><Field name="shares" label={kind === 'split' ? '拆前份数' : '数量 / 股'} defaultValue={t?.shares ?? ''} required={kind !== 'dividend'}/><Field name="fee" label="费用 / USD" defaultValue={t?.fee ?? 0}/></>}</div>
    {cash && <p className="section-note">填写实际存入或取出金额。首次补录请填写第一笔交易前的现金，买卖会自动增减余额。</p>}
    <Field name="at" label={t?.datePrecision==='day'?'交易日期（美东，原记录无时分）':'发生时间（北京时间）'} type={t?.datePrecision==='day'?'date':'datetime-local'} defaultValue={t?.tradeDate??(t ? localBeijing(new Date(t.at)) : localBeijing())} required/>
    <Field name="note" label="备注" type="text" maxLength={1000} defaultValue={t?.note ?? ''} placeholder="可留空"/>
    <details><summary>分红与拆股怎么填</summary><p className="small">分红填税前总额与税费，数量可留空。拆股填拆后与拆前份数，例如 2 和 1。历史涉及拆股且行情不可用时请手动补录。</p></details>
  </SaveForm>;
}
export function MarkForm({ model, onDone, onCancel }: FormProps) {
  return <SaveForm id="mark-form" label="保存估值" onCancel={onCancel} onSave={async data => {
    const mark = { price: numeric(data, 'price'), at: parseBeijing(String(data.get('at'))),symbol:String(data.get('symbol')).trim().toUpperCase() };
    await model.save(draft => { draft.valuationMarks = [...(draft.valuationMarks ?? []).filter(m => m.at !== mark.at||(m.symbol??'TQQQ')!==mark.symbol), mark]; }); onDone();
  }}><Field name="symbol" label="证券代码" type="text" defaultValue="TQQQ" maxLength={10} required/><Field name="price" label="价格 / USD" defaultValue={model.market?.price ?? ''} required/><Field name="at" label="报价时间（北京时间）" type="datetime-local" defaultValue={localBeijing()} required/></SaveForm>;
}
export function StrategyForm({ model, onDone, onCancel }: FormProps) {
  const fields: [keyof Omit<Strategy, 'version'>, string][] = [['lookbackDays', '历史观察窗口 / 交易日'], ['entryDipPct', '首次入场回撤 / %'], ['tranches', '最多买入档数'], ['spacingPct', '每档距首次价 / %'], ['takeProfitPct', '成本上止盈幅度 / %'], ['budget', '计划预算 / USD'], ['reserve', '保留现金 / USD']];
  return <SaveForm id="strategy-form" label="保存参数" onCancel={onCancel} onSave={async data => {
    await model.save((draft: AppState) => {
      const next = { ...draft.strategy, version: draft.strategy.version + 1 }; fields.forEach(([key]) => { next[key] = numeric(data, key); });
      const error = validateStrategy(next); if (error) throw new Error(error);
      if ((draft.account?.filledTranches ?? 0) > next.tranches) throw new Error('新档数小于已执行档数。');
      draft.strategy = next; draft.events.unshift({ id: crypto.randomUUID(), type: '策略参数更新', description: `研究参数 v${next.version}`, at: new Date().toISOString() });
    }); onDone();
  }}><p className="section-note">参数用于计划计算，不代表交易建议。</p><div className="form-grid">{fields.map(([name, label]) => <Field key={name} name={name} label={label} defaultValue={model.state.strategy[name]} required/>)}</div></SaveForm>;
}
