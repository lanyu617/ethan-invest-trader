import type { WorkspaceModel } from '../hooks/use-workspace';
import { beijingTime } from '../lib/format';
import { Icon, InfoRow } from './ui';
function Row({ title, subtitle, action, onAction }: { title: string; subtitle: string; action: string; onAction: (action: string) => void }) {
  return <button className="setting-row" data-action={action} onClick={() => onAction(action)}><span className="setting-content"><strong>{title}</strong><small>{subtitle}</small></span><Icon name="chevron" size={16}/></button>;
}
export function Settings({ model, onAction }: { model: WorkspaceModel; onAction: (action: string) => void }) {
  const row = (title: string, subtitle: string, action: string) => <Row key={action} title={title} subtitle={subtitle} action={action} onAction={onAction}/>;
  return <><header className="page-intro"><div className="eyebrow">PREFERENCES</div><h1>设置</h1></header>
    <section className="card"><InfoRow label="登录账号">{model.user?.username}</InfoRow><InfoRow label="登录到期">{model.user && beijingTime(model.user.expiresAt)}（北京）</InfoRow>{row('重新载入', '获取云端最新记录', 'reload-cloud')}{row('退出登录', '下次打开需重新登录', 'logout')}</section>
    {model.legacyAvailable && <div className="notice subtle"><span>检测到旧版本机记录。<button className="text-button" data-action="import-legacy" onClick={() => onAction('import-legacy')}>导入云端</button></span></div>}
    <div className="section-heading"><h2>工作台</h2></div><div className="card">{row('策略与资金参数', '预算、档位与成本目标', 'strategy')}{row('金额隐私', model.state.preferences.mask ? '金额已隐藏' : '金额显示中', 'mask')}{row('添加到手机主屏幕', '快捷打开工作台', 'install')}{row('通知', '尚未启用', 'notifications')}</div>
    <div className="section-heading"><h2>数据管理</h2></div><div className="card">{row('导出备份', '成交、笔记与策略参数', 'export')}{row('恢复备份', '从 JSON 文件恢复', 'import')}{row('数据与隐私', '存储与备份说明', 'privacy')}{row('清空我的记录', '删除云端记录', 'reset')}</div>
    <div className="section-heading"><h2>连接状态</h2></div><div className="card"><InfoRow label="记录">云端保存</InfoRow><InfoRow label="行情">{model.market?.source ?? '暂不可用'}</InfoRow><InfoRow label="AI 分析"><button className="text-button" onClick={() => onAction('analysis')}>查看分析与费用</button></InfoRow><InfoRow label="推送">未接入</InfoRow></div>
    <div className="version-footer">ETHAN INVEST TRADER · 0.5.0<br/>Style inspired by Forty / HTML5 UP</div></>;
}
