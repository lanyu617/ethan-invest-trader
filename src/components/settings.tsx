import { useState } from 'react';
import { RiskCenter } from './risk-center';
import type { WorkspaceModel } from '../hooks/use-workspace';
import { beijingTime } from '../lib/format';
import { Icon, InfoRow, Intro } from './ui';
import { PushSettings } from './push-settings';
import { AlertSettings } from './alert-settings';
import { SchwabPanel } from './schwab-panel';
import type { useSchwab } from '../hooks/use-schwab';
import { DataHealth } from './data-health';
import { SectionNav } from './section-nav';
import { DeviceBackup } from './device-backup';

const sections=[['account','账户偏好'],['risk','风险管理'],['alerts','消息通知'],['data','数据管理']] as const;

export function Settings({model,onAction,schwab,managed,homeEditor,section,select}:{
  homeEditor?:React.ReactNode;managed?:boolean;model:WorkspaceModel;onAction:(action:string)=>void;
  schwab:ReturnType<typeof useSchwab>;section:string;select:(name:string)=>void;
}) {
  // Avoid checking push subscriptions until the user opens notifications.
  // Keep the editor mounted after that so drafts survive section changes.
  const [visitedAlerts,visitAlerts]=useState(section==='alerts');
  const row=(title:string,action:string,subtitle?:string)=>
    <button className="setting-row" data-action={action} onClick={()=>onAction(action)}>
      <span>{title}</span>{subtitle && <small>{subtitle}</small>}<Icon name="chevron" size={16}/>
    </button>;
  return <><Intro>设置</Intro>
    <SectionNav label="设置分区" items={sections} value={section} onChange={key=>{
      if(key==='alerts')visitAlerts(true);
      select(key);
    }}/>
    <div className="settings-grid" hidden={section!=='account'}>
      <div>
        <SchwabPanel connection={schwab} masked={model.state.preferences.mask}/>
        <section className="card">
          <h2>账户</h2>
          <InfoRow label="用户名">{model.user?.username}</InfoRow>
          <InfoRow label="登录有效期">{model.user && beijingTime(model.user.expiresAt).split(' ')[0]}</InfoRow>
          {row('退出登录','logout')}
        </section>
      </div>
      <div>
        <section className="card">
          <h2>偏好</h2>
          {row('金额隐私','mask',model.state.preferences.mask?'已隐藏':'已显示')}
          {row('添加到主屏幕','install')}
        </section>
        {homeEditor}
      </div>
    </div>
    <div className="settings-grid" hidden={section!=='risk'}>
      {managed && <RiskCenter connection={schwab} masked={model.state.preferences.mask}/>}
      <section className="card">
        <h2>策略试算</h2>
        {row('策略与资金参数','strategy')}
        <p className="section-note">调整计划使用的资金和仓位参数。同步后重新计算生效，已有委托不受影响。</p>
      </section>
    </div>
    {(visitedAlerts||section==='alerts')&&<div className="settings-grid" hidden={section!=='alerts'}>
      <div>
        <PushSettings/>
      </div>
      <AlertSettings model={model} held={schwab.view?.snapshot?.accounts[0]?.positions.map(p=>p.symbol)} active={section==='alerts'}/>
    </div>}
    {section==='data'&&<div className="settings-grid">
      <DataHealth model={model} schwab={schwab}/>
      <section className="card">
        <h2>数据管理</h2>
        {!managed && model.legacyAvailable && row('导入旧版记录','import-legacy')}
        {row('从云端重新载入','reload-cloud')}
        {!managed && row('导出备份','export')}
        {!managed && row('恢复备份','import')}
        {row('数据与隐私','privacy')}
        {!managed && row('清空我的记录','reset')}
      </section>
      {managed&&model.brokerOnly&&!model.state.preferences.mask&&schwab.view?.snapshot?.accounts.length===1&&
        !schwab.view.snapshot.accounts[0].mismatch&&<DeviceBackup owner={model.user!.username}
          key={schwab.view.snapshot.accounts[0].id} account={schwab.view.snapshot.accounts[0].id}/>}
    </div>}
  </>;
}
