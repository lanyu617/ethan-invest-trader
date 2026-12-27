'use client';
import { useState } from 'react';
import { parseAlerts, type AlertRules } from '../lib/alert-rules';
import type { WorkspaceModel } from '../hooks/use-workspace';
import { errorMessage } from '../lib/client-api';
import { Field } from './ui';
import { WatchSettingsCards } from './watch-settings';
import css from './push-settings.module.css';

export function AlertSettings({model,held,active=true}:{model:WorkspaceModel;held?:string[];active?:boolean}) {
  const [status,setStatus]=useState('');
  const rules=parseAlerts(model.state.preferences.alerts);
  const [selected,select]=useState<AlertRules['mode']>();
  const minute=(selected??rules.mode)==='minute';
  async function save(data:FormData) {
    const read=(key:string)=>data.get(key)===''?null:Number(data.get(key));
    setStatus('');
    try {
      const next=parseAlerts({mode:data.get('mode') as AlertRules['mode'],above:read('above'),below:read('below'),move:read('move'),
        cooldown:Number(data.get('cooldown'))});
      await model.save(draft=>{draft.preferences.alerts=next;});
      select(undefined);
      setStatus('已更新所有订阅设备的提醒条件。');
    } catch (e) { setStatus(errorMessage(e)); }
  }
  return <WatchSettingsCards model={model} held={held} active={active}>
  <section className={'card '+css.card} aria-label="自定义行情提醒">
    <div className="between"><h2>自定义行情提醒</h2><small>TQQQ</small></div>
    {model.state.preferences.mask?<p>显示金额后可查看和修改提醒条件。</p>:<>
      <p>先开启本设备推送。{minute?'每个美股交易日从开盘后第一根完整分钟线开始检查。':'云端按上方时刻采样，每次满足任一条件时提醒。两次采样间的触价可能错过。'}</p>
      <form key={JSON.stringify(rules)} onChange={()=>setStatus('')}
        onSubmit={e=>{e.preventDefault();void save(new FormData(e.currentTarget));}} className={css.rules}>
        <label className="field"><span>推送频率</span>
          <select name="mode" value={selected??rules.mode} onChange={e=>select(e.currentTarget.value as AlertRules['mode'])}>
            <option value="all">全部时段</option>
            <option value="edges">开盘、收盘及条件触发时</option>
            <option value="hits">仅条件触发时</option>
            <option value="minute">分钟触价 · 首次达到时</option>
          </select>
        </label>
        <Field label="价格达到或高于（美元）" min={.01} step=".01" name="above" defaultValue={rules.above??''} placeholder="不限"/>
        <Field label="价格达到或低于（美元）" min={.01} step=".01" name="below" defaultValue={rules.below??''} placeholder="不限"/>
        <Field label="较昨收涨跌幅的绝对值（%）" min={.01} step=".01" name="move" defaultValue={rules.move??''} placeholder="不限"/>
        {minute && <>
          <Field label="同一条件冷却时间（分钟）" name="cooldown" required min={1} max={120} step={1} defaultValue={rules.cooldown??15}/>
          <p>按分钟最高价和最低价检查，持续达标不重复。分钟收盘回到范围内，且冷却期结束后，再次触价才提醒。冷却期内的触价不补发。</p>
          <p>此模式替代上方定时行情推送。仅使用嘉信实时权限下的常规盘完整分钟线，缺失或延迟时可能漏报。触价不代表成交。</p>
        </>}
        <p>留空可取消该条件。仅筛选行情推送，定时 AI 复核、模拟盘与授权提醒继续运行。</p>
        <button type="submit" className="button secondary full" disabled={model.saving}>保存提醒条件</button>
        {status && <p role="status">{status}</p>}
      </form>
    </>}
  </section>
  </WatchSettingsCards>;
}
