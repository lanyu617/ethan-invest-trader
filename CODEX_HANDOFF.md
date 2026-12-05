# ETHAN INVEST TRADER — 接手说明

当前为 0.4.0，Next.js App Router + React + TypeScript。仅面向移动端，深蓝 Forty 风格，不使用彩色色块。当前配置与部署以 README.md 为准。

## 结构

- src/app：页面、全局 CSS、鉴权/记录/行情 Route Handlers。
- src/components：登录、工作台、表单、弹窗和四个页面。
- src/hooks：会话生命周期、CAS 保存、行情和 PWA。
- src/core.ts / src/portfolio.ts：备份兼容、成交校验、持仓及收益算法。
- src/server 与 server：HTTP 校验、单账号登录、Supabase RPC、公开行情。
- public：清单、图标、SW、公开离线提示页。

## 边界

私人单账号、30 天会话、不开放注册。真实配置只在忽略的 .env.local 与 Vercel 环境变量中。Next 本地 env 会展开美元符号，密码哈希需转义；Vercel 网页环境变量使用原始值。不要将任何密钥放入 NEXT_PUBLIC_*。

本次保持原 JSONB 账本及版本检查，无数据库迁移。旧快照不自动作为完整历史。用户录入买卖、费用、分红和拆股；美元、北京时间。累计收益率以历次买入总支出为分母，不是年化、TWR 或 IRR。缺少行情不伪造收益。

AI 和推送未接入；无演示入口，不连接券商，不自动下单。行情可能延迟或不可用，有手动估值。

## 验证与部署

执行 npm ci、npm run check、npm test、npm run build、npm run test:browser。浏览器测试使用隔离临时账号与本地文件，不能写入真实账本。

Vercel 选择 Next.js，根目录部署，移除 site 输出目录覆盖。保留原域名、数据库与环境变量。无需重录数据。

## 安全与交互

React 自动转义文本，无 innerHTML 渲染旧应用。表单与笔记保持独立状态。保存失败不清空输入，版本冲突拒绝覆盖。

页面不内嵌私人记录，使用 CSP nonce；API 不缓存。SW 只缓存公开离线页和图标，不缓存 HTML/RSC/API，不重放写入。旧本机数据仅手动导入；退出、过期、跨窗口退出及 BFCache 恢复需保护私人页面。
