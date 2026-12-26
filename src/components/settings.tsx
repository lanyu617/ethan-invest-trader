import { RiskCenter } from './risk-center';
import type { WorkspaceModel } from '../hooks/use-workspace';
import { beijingTime } from '../lib/format';
import { Icon, InfoRow, Intro } from './ui';
import { PushSettings } from './push-settings';
import { AlertSettings } from './alert-settings';
import { SchwabPanel } from './schwab-panel';
import type { useSchwab } from '../hooks/use-schwab';
import { DataHealth } from './data-health';

export function Settings({model,onAction,schwab,managed,homeEditor}:{homeEditor?:React.ReactNode;managed?:boolean;model:WorkspaceModel;onAction:(action:string)=>void;schwab:ReturnType<typeof useSchwab>}) {
  const row=(title:string,action:string,subtitle?:string)=>
    <button className="setting-row" data-action={action} onClick={()=>onAction(action)}>
      <span>{title}</span>{subtitle && <small>{subtitle}</small>}<Icon name="chevron" size={16}/>
    </button>;
  return <><Intro>设置</Intro>
    <div className="settings-grid">
      <div>
        {managed && <RiskCenter connection={schwab} masked={model.state.preferences.mask}/>}
        <section className="card">
          <h2>账户</h2>
          <InfoRow label="用户名">{model.user?.username}</InfoRow>
          <InfoRow label="登录有效期">{model.user && beijingTime(model.user.expiresAt).split(' ')[0]}</InfoRow>
          {row('退出登录','logout')}
        </section>
        <SchwabPanel connection={schwab} masked={model.state.preferences.mask}/>
        {homeEditor}
        <section className="card">
          <h2>偏好</h2>
          {row('金额隐私','mask',model.state.preferences.mask?'已隐藏':'已显示')}
          {row('策略与资金参数','strategy')}
          {row('添加到主屏幕','install')}
        </section>
      </div>
      <div>
        <DataHealth model={model} schwab={schwab}/>
        <PushSettings/>
        <AlertSettings model={model}/>
        <section className="card">
          <h2>数据管理</h2>
          {!managed && model.legacyAvailable && row('导入旧版记录','import-legacy')}
          {row('从云端重新载入','reload-cloud')}
          {!managed && row('导出备份','export')}
          {!managed && row('恢复备份','import')}
          {row('数据与隐私','privacy')}
          {!managed && row('清空我的记录','reset')}
        </section>
      </div>
    </div>
  </>;
}
