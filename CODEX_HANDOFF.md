# ETHAN INVEST TRADER — 接手说明

Next.js App Router + React + TypeScript。浅色响应式界面，手机底部导航，桌面顶部导航。项目根目录的 README.md 仅保存在本机，更新说明时请勿提交或部署该文件。

## 结构

- src/app：页面、全局 CSS、鉴权/记录/行情 Route Handlers。
- src/components：登录、工作台、表单、弹窗及五个页面（含 AI 分析）。
- src/hooks：会话生命周期、CAS 保存、行情和 PWA。
- src/core.ts / src/portfolio.ts：备份兼容、成交校验、持仓及收益算法。
- src/server 与 server：HTTP 校验、单账号登录、Supabase RPC、公开行情。
- public：清单、图标、SW、公开离线提示页。

## 边界

私人单账号、30 天会话、不开放注册。真实配置只在忽略的 .env.local 与 Vercel 环境变量中。Next 本地 env 会展开美元符号，密码哈希需转义；Vercel 网页环境变量使用原始值。不要将任何密钥放入 NEXT_PUBLIC_*。

生产工作台使用嘉信只读账户、持仓及历史流水。原 JSONB 状态保留偏好、笔记和策略参数及版本检查。手工账本仅用于未接入云端的本地测试。美元计价，成交时间按北京时间展示，实盘及模拟盘收益按美东交易日计算。默认回报率按期间收益除以期初净值与期间入金之和计算，TWR、XIRR 与原买入成本口径可切换。收益和总览使用同一 portfolioStats 日估值时间轴。分时图仅查询已对账账户的持仓与当日变动标的，按上一交易日收盘计算盈亏，真实缺价时保留缺口。

AI 使用服务端 Responses API，固定已定价模型 gpt-6.2-sol。Schwab 通过本机 OAuth 回调和云端定时任务提供只读快照。AI 只用精选持仓摘要及计算指标，不向模型发送账号、凭据或完整券商快照。应用不发送实盘订单。

手动报告保存在登录后的本机 IndexedDB（每账户最多 30 份，可下载和清除），定时报告另有当日云端加密副本。退出不删除本机报告，卸载私人工作台且不会后台保存退出后的响应。新闻检索单独发送公开市场主题，不带持仓。服务端 store:false，无自动付费重试。

需额外执行 supabase/ai.sql（或 npm run ai:migrate）。新增费用表/RPC，原子预留、幂等请求、北京时间自然月，$100 名义预算，$99 可用上限。普通调用预留 $0.20，联网调用保守预留 $9，完成结算释放差额；未知费用不自动释放。云端仅记录微美元金额及 token/搜索次数；费用估算不等于官方赠额余额。定价及模型变更必须一起复核预算上界。行情仅作临时分析，不云端归档；npm run ai:cache 将完整行情保存在电脑 .local-data/ai/market。

## 验证与部署

2026-12-06 已在当前 Supabase 执行 AI 增量迁移，并实测并发预留、重复请求、限额拦截与私有权限；测试记录已清理，交易账本摘要保持一致。普通分析及联网新闻分析均真实调用成功，真实费用保留在费用表，报告在忽略的 .local-data/ai/reports。迁移工具使用本地 Session pooler 配置和 Supabase 官方 CA，始终验证 TLS；证书与连接配置仅在忽略的本地文件内。线上需在 Vercel Production 配置 OPENAI_API_KEY。

执行 npm ci、npm run check、npm test、npm run build、npm run test:browser。浏览器测试使用隔离临时账号与本地文件，不能写入真实账本。

Vercel 选择 Next.js，根目录部署，移除 site 输出目录覆盖。保留原域名、数据库与环境变量。无需重录数据。

## 安全与交互

React 自动转义文本，无 innerHTML 渲染旧应用。表单与笔记保持独立状态。保存失败不清空输入，版本冲突拒绝覆盖。

页面不内嵌私人记录，使用 CSP nonce；API 不缓存。SW 只缓存公开离线页和图标，不缓存 HTML/RSC/API，不重放写入。旧本机数据仅手动导入；退出、过期、跨窗口退出及 BFCache 恢复需保护私人页面。
