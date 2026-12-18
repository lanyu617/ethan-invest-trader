# ETHAN INVEST TRADER

私人投资工作台，Next.js App Router + React + TypeScript，部署到 Vercel。手机使用底部导航，桌面使用顶部导航。无演示数据、无公开注册。

## 本地运行

需要 Node.js 22+。

```sh
npm ci
npm run dev
```

打开 http://localhost:4173。本地配置放在被 Git 忽略的 `.env.local`，变量模板见 `.env.example`。

未配置 Supabase 时，开发环境可将记录保存到 `.local-data/store.json`。生产环境及 Vercel 永远不会退回文件存储。

**Next.js 会展开环境变量中的美元符号。** `.env.local` 中密码哈希的每个 `$` 应写为 `\$`。Vercel 网页环境变量使用原始哈希的 `$`，不要加反斜杠。密码仅保存为 scrypt 哈希，不在源码或浏览器中保存明文。

## 功能与收益口径

生产环境从嘉信同步账户净值、持仓、现金及交易流水。收益由应用按成交净额、移动平均持仓成本和嘉信报价计算。缺少报价时待估值部分显示未知。

### Schwab 云端只读同步

本机仅负责使用已登记的回调地址完成浏览器授权。Supabase Cron 通过一次性票据触发 Vercel 同步，浏览器只读最新快照或主动刷新。应用向嘉信交易接口只发 GET 请求，OAuth 换取和刷新令牌使用 POST。嘉信侧的 Accounts and Trading 产品包含交易权限，请保管好凭据。

1. 在 [嘉信开发者后台](https://developer.schwab.com/) 确认应用为 Ready For Use，已选 Accounts and Trading Production 和 Market Data Production，回调地址精确填写 `https://127.0.0.1:8182`。把 Client ID 和 Client Secret 分别填入本机 `.env.local` 的 `SCHWAB_CLIENT_ID` 与 `SCHWAB_CLIENT_SECRET`。不要放入前端、聊天、部署配置或 Git。
2. 在项目根目录运行 `npm run schwab:login`。使用 Git for Windows 自带的 OpenSSL 或 PATH 中的 OpenSSL 生成临时证书，只在本机 8182 端口监听 5 分钟。在同一台电脑打开终端给出的一次性链接。如浏览器提示自签名证书，仅在核对地址为 `https://127.0.0.1:8182` 且 SHA-256 指纹与终端完全一致后继续。任何嘉信网站出现证书警告都应停止。只在嘉信官方页面登录，选择要授权的证券账户。授权完成后关闭该标签页，不要复制回调链接。
3. 在已部署的工作台打开「设置 → 嘉信账户」。授权后云端每 5 分钟同步一次，关闭浏览器、退出工作台或电脑关机后继续运行。可点「立即同步」，10 秒内复用刚取得的快照。访问令牌自动刷新，嘉信要求重新授权时需再运行登录命令。

每个账户单独展示余额、持仓、近 60 天 TRADE 交易与近 180 天提交的未完成订单（每账户最多查询 5000 条订单，含终态，达到上限会提示）。超过该时间范围的长期委托需在嘉信核对。金额以美元显示，时间为北京时间，缺失值显示为「—」。同步失败时查看提示和快照时间。请先与嘉信逐项核对，尤其是部分成交、未完成订单、现金和购买力。

总览、成交、收益和分析使用一个已授权账户。首次查询近 360 天流水，每次更新保留更早已拉取的记录。按活动编号去重并抵消内部划转，核对现金和持仓股数，遇到无法识别的流水或差异时暂停收益统计和交易试算。多个账户可在设置中分别查看。生产页面关闭手工录入、导入、恢复和原账本导出。云端应用状态仅保存偏好、笔记与策略参数。各设备登录时清理旧账本缓存、旧版计划和当前用户的旧版分析报告。断开连接会删除同步历史，重新授权后只能从查询窗口重新开始。

常规交易时段页面可见时每 15 秒查询 TQQQ、QQQ、SPY 和持仓报价，盘外每 5 分钟查询。点击行情可看成交时间、买卖报价和成交量。实时标志由嘉信返回，盘中超过两分钟标为旧报价。账户净值和持仓市值采用每 5 分钟的账户快照，收益按最新可用报价估算。交易试算要求新鲜实时报价和已核对的账户，遇到未完成委托、账户快照超过 12 分钟或缺少可用现金会暂停生成新委托。分析使用账户摘要和行情，不向模型传递券商凭据。

授权助手把嘉信应用凭据和令牌用 AES-256-GCM 加密后存入 Supabase。Vercel 使用从 APP_SESSION_SECRET 和账户配置派生的密钥解密，再加密保存刷新后的令牌和最近完整快照。本机与线上登录配置必须一致，变更前先断开。授权失效时停止轮询，页面会标明旧快照。在「设置 → 嘉信账户 → 断开云端连接」可停用同步并清除云端凭据、令牌和快照。若需撤销嘉信端授权，另在嘉信账户中办理。删除或迁移本机前也要清理 `.env.local` 中的嘉信凭据。

#### 云端部署

需要现有 Supabase 的 pg_cron、pg_net、服务端角色及与行情提醒一致的数据库连接配置。SQL 中回调地址固定为本项目的 Vercel 域名，其他部署须先更换。执行 `npm run schwab:cloud -- --validate` 在回滚事务内校验，接着执行 `--install`。应用部署完成后执行 `npm run schwab:cloud -- --enable`，它在验证生产回调和密钥匹配后注册独立任务 `ethan-schwab-read-v1`。未授权时不向外发起请求。使用 `--status` 检查调度和最近回调，`--probe` 单独测试回调。若云端应用与本机配置不匹配，不要重复授权，先排查配置。

### 旧账本离线工具（生产应用已停用导入）

`node --import tsx scripts/import-schwab.mjs --file=<本地导出.json>` 生成导入预览；可用 `--supplement=<本地补录数组.json>` 合并经确认的遗漏记录。当前支持 Buy、Sell、Wire Received，其余类型会停止导入以便核对。使用导出的实际金额对账，保留价格的小数精度。相同来源记录具有稳定 ID，重复导入不重复记账；可能与手工记录重复时停止处理。

导出仅含日期时保留美东交易日期，不显示虚构的成交时分。内部以当地收盘时刻作为交易排序与日末估值的计算锚点，入金以当地零点为锚点，不能用于还原日内成交顺序；带 `as of` 的记录保留有效日期和入账日期。收益仍按北京时间分组，日期不一定与券商交易日一致。

检查预览后加 `--apply --origin=<生产HTTPS域名>` 写入。脚本先验证线上支持多证券账本，再备份、按数据库版本写入并回读核对，最后生成新备份；所有原始文件、预览、补录和备份仅保存在被忽略的 `.local-data/`。多证券账本使用 schema 2，旧客户端会拒绝读取，防止保存时丢失证券代码。无需变更 Supabase 表结构。

- 逐笔录入、编辑、删除买入、卖出、分红和拆股；含费用、北京时间与备注。
- 动态计算移动加权平均成本、持仓数量、市值、浮盈亏、已实现收益和累计收益。
- 首页用可交互的累计收益曲线、浮动盈亏和成交收益表展示账户表现，金额和收益率分别记录峰值。
- 日、周、月、年收益明细与年度金额/率曲线；周从周一开始，跨年周显示完整区间。
- 策略参数、复盘笔记和金额隐藏。
- AI 分析支持持仓与市场的条件式策略比较、可选新闻检索和费用预算。设置中可按设备订阅开盘提醒。委托和实际成交仍在券商处理。

所有金额为 USD，展示与分组时间为北京时间。

点击「记一笔」选择「现金存入」或「现金取出」。首次录入第一笔交易前的现金及对应时间。现金余额＝累计存入－累计取出－买入支出（含费）＋卖出净收入＋净分红。总资产＝现金＋持仓市值。现金存取不计入收益。未补录资金时余额显示未知。编辑、删除记录后按时间重算，现金与交易一起保存到原云端账本和备份。

累计收益＝已实现收益＋净分红＋持仓浮盈亏；累计收益率＝累计收益÷历次买入总支出（含费用及重复投入）。区间收益率＝区间收益÷（期初持仓市值＋区间买入支出）。它们不是年化、TWR 或 IRR。

累计最高浮盈按有持仓时的日末估值和最新报价计算，浮盈率按当时的持仓成本计算。累计最高成交收益按每笔卖出后的累计已实现收益计算，收益率分母为历次卖出对应的移动加权成本。两项都计入已录手续费，排除现金存取及分红。各自的金额和比例峰值可能发生在不同时间。无有效观测时显示「—」。分红填税前总额与实际税费。

实盘 `/api/market` 和分析使用嘉信报价及近两年日线，缺失时不补入其他供应商数据。生产环境中，TQQQ 模拟使用嘉信常规时段分钟线，期权及期货模拟使用嘉信指定合约的买卖报价。历史实验保留原采样结果。新闻、AI 研判和统计指标由应用另行获取或生成。

旧账户快照保留用于备份兼容，不自动作为首次买入。请补录完整历史成交，避免重复计账。

## 账户与 Supabase

只允许环境变量配置的单个账号登录，不使用 Supabase Auth 注册。会话有效期 30 天，到期重新登录，不自动延期。正式环境使用 Secure、HttpOnly、SameSite=Strict Cookie；数据库只保存随机会话令牌摘要。退出使当前会话失效，修改密码哈希或会话密钥会使旧会话失效。

1. 创建 Supabase 项目，在 SQL Editor 执行 `supabase/schema.sql`。已有项目和表无需重新执行。
2. 从 API 设置取得 URL 和服务端 Secret Key（`sb_secret_...`），填入 `SUPABASE_URL` 和 `SUPABASE_SERVICE_ROLE_KEY`。旧版 service_role key 也可使用，不能用 publishable/anon key 替代。
3. 表启用 RLS，撤销匿名及普通用户权限，仅服务端可调用 RPC。前端不持有数据库密钥。
4. 在 Supabase Auth 设置中关闭新用户注册，保持私人项目设置。

登录入口每 15 分钟最多允许 10 次尝试，成功尝试也计数。保存策略参数、偏好和笔记时进行版本检查，冲突时拒绝覆盖。

未配置云端的本地开发环境保留旧账本测试功能。

## Vercel 部署

使用**仓库根目录**作为 Root Directory，Framework Preset 选择 **Next.js**。Build Command 使用 `npm run build`，Output Directory 恢复默认；移除旧的 `site` 输出目录覆盖。旧静态 ZIP 不再适用。

| 环境变量 | 配置 |
| --- | --- |
| `APP_USERNAME` | 私人账号名 |
| `APP_PASSWORD_HASH` | 完整原始 scrypt 哈希，美元符号不用转义 |
| `APP_SESSION_SECRET` | 现有随机会话密钥 |
| `APP_SESSION_DAYS` | `30`，允许 1–30 |
| `CRON_SECRET` | 本地已生成的独立任务密钥，复制到 Vercel Production 环境变量 |
| `APP_ORIGIN` | 实际访问的 HTTPS 域名，必须与浏览器地址一致 |
| `SUPABASE_URL` | 现有 Supabase 项目 URL |
| `SUPABASE_SERVICE_ROLE_KEY` | 服务端 Secret Key 或旧版 service_role key |

Vercel 不配置 `LOCAL_DEV`、`LOCAL_DATA_FILE`。不要为密钥添加 `NEXT_PUBLIC_` 等公开前缀。`.env.local` 不会通过 Git 自动同步到 Vercel。

若登录提示「登录配置有误」，按提示中的变量名检查 Production 配置，保存后重新部署。提示只包含变量名和格式要求，不包含配置值。`APP_PASSWORD_HASH` 必须是完整的 scrypt 哈希；服务端兼容复制时保留的 `\$`、外层引号和首尾空白，但无法恢复已丢失的哈希内容。`APP_SESSION_SECRET` 至少 64 个字符，`APP_ORIGIN` 必须是实际使用的 HTTPS 域名。

保持现有域名、数据库和环境变量，可继续使用原账号、云端记录及未过期会话。预览环境若需登录，应单独配置准确域名，建议使用独立数据库。

`npm start` 运行生产构建，生产配置必须使用 HTTPS `APP_ORIGIN` 及云端数据库；本地文件存储仅供 `npm run dev` 使用。

## PWA 与缓存

安装清单和 `/sw.js` 路径保持兼容。新版 Service Worker 激活时删除旧版缓存；已有安装如提示新版本，点击更新。

只缓存公开离线提示页与图标，不缓存 Next.js HTML、RSC、私人 API 或令牌，不排队重放写入。离线重开显示连接提示，恢复网络后重新验证登录。页面不内嵌私人记录，使用每次请求的 CSP nonce；接口使用 `no-store`。

## 验证

```sh
npm run check
npm test
npm run build
npm run test:browser
npm run test:production
```

单元测试直接执行 TypeScript 业务代码及请求处理器，覆盖收益、鉴权、30 天会话、撤销、限流、同源、版本冲突和缓存边界。

浏览器测试在 4174 端口启动隔离的 Next.js 开发服务，使用随机临时账号和本地测试文件，不使用真实密码或云端记录。默认使用已安装的 Chrome，可用 `CHROMIUM_PATH` 指定浏览器。覆盖移动布局、成交增删改、笔记、备份恢复、冲突和跨窗口退出。截图输出到被忽略的 `.local-data/test-evidence/`。

生产冒烟测试在构建后运行，使用 4175 端口和临时配置，检查页面可交互、CSP nonce、未登录 API 边界以及服务端 HTML 不包含私人数据；不连接数据库。

## 目录与密钥

### 本地备份与恢复

```sh
npm run backup:db
npm run backup:verify -- .local-data/backups/<备份目录>
```

备份脚本只从真实 Supabase 读取数据，拒绝退回本地测试数据库。每次生成独立的 `.local-data/backups/<UTC时间>-<随机后缀>/`，目录包含：

- `portfolio.backup.json`：原账本的账户、成交、估值、笔记和参数。
- `database-state.json`：导出时的完整应用状态与数据库版本。
- `schema.sql`：重建本项目表、RLS 权限和 RPC 的脚本。
- `manifest.json`：北京时间、记录数量及各文件的 SHA-256 校验值。
- `RESTORE.txt`：恢复顺序及备份范围。

备份写入临时目录并校验后才发布为完整备份。不会包含密码、服务端密钥、会话令牌或登录限流记录；这是本项目的应用数据备份，不是整个 PostgreSQL / Supabase Storage 备份。`.local-data/` 已被 Git 与 Vercel 排除。备份包含私人账本，请妥善保管。

`npm run backup:db -- --initialize-empty` 仅在云端 `state` 为 `null` 时，先备份原始快照，再以版本校验建立默认空账本；已有账本一律保留。若需要新建项目，先执行 `schema.sql`，配置服务端环境变量，再在应用中恢复 `portfolio.backup.json`。恢复会覆盖当前账本，请先备份当前数据。

### Free 计划暂停

根据 [Supabase 暂停规则](https://supabase.com/docs/guides/platform/free-project-pausing)及[官方 FAQ](https://supabase.com/kb/faqs/platform/free-project-pausing)，Free 项目在一周内数据库活动过少可能暂停；暂停保留数据与配置，应优先在控制台 Resume，而不是删除或重建项目。

每天少量真实数据库请求通常足以保持活动，但官方不保证。日常使用应用会产生数据库读请求；使用频率低时，可由外部定时器进行少量只读健康检查或备份，不必写入垃圾数据。仅请求静态首页不等于访问数据库。任务失败、项目已暂停时仍需人工处理。项目已加入下述三次定时检查配置，正式部署并设置密钥后生效。

需要稳定避免闲置暂停，可使用付费计划；[Pro 当前从 $25/月起](https://supabase.com/pricing)，实际总费用受项目数和用量影响。使用 Free 时应关注暂停邮件，并另外保留本地备份。规则核对日期：2026-12-06。

### 嘉信自动核单与分钟指标

今日交易计划按美东交易日对照同一账户 TQQQ 独立 Day 单，买入看 Limit、卖出看 Stop。委托必须在计划生成后、有效期内进入嘉信，方向、价格和股数须一致。外部下单没有本应用的关联编号，匹配属于推断。同价多单、改价、数量差异或时间不符时请在嘉信核对。账户快照每 5 分钟更新，可点「同步嘉信」提前刷新。撤单、拒绝、部分成交和过期按券商状态显示。应用无实盘订单写入功能。

策略试算、手动 AI 和定时复核取 TQQQ 和 QQQ 的常规盘完整分钟数据，显示最近 1、5、15、30 分钟涨跌、开盘区间、分钟收盘回撤及典型价估算 VWAP。量比对照最近最多五个可用交易日的同期累计量，少于三个样本时留空。分钟序列有缺口时不补价。指标按分析生成时点保存，不增加模型调用次数。

### 美股交易提醒

登录后在「设置 → 开盘提醒」开启本设备推送。iOS 16.4 及以上需[从主屏幕打开应用并授权](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)。在「今日交易计划 → 行情提醒」可回看最近 8 次摘要。隐私模式下新通知仅含公开行情。

交易日美东 09:32、10:00、10:30、11:00、11:30、12:00、12:30 和收盘时各运行一次。常规收盘为 16:00，早收日为 13:00。首轮和收盘报价未到时，最多在两分钟和四分钟后各重试一次。历史消息按生成时的行情和标记展示。限价触及和实际成交须分开核对。

「设置 → 定时 AI 分析」是独立的账户开关。启用后，每个交易日美东 10:30 的提醒加入一次带新闻的 AI 复核，沿用现有试算、风险参数和月预算。结果同步到「今日交易计划」和本机报告，隐私模式下通知仍只含行情。分析失败或预算不足时继续规则提醒。模型请求不重复派发。启用定时分析后，关闭设备推送仍会运行分析。

调度使用 [Supabase Cron](https://supabase.com/docs/guides/cron/quickstart) 与 [pg_net](https://supabase.com/docs/guides/database/extensions/pg_net)。仅在此应用的生产项目执行部署脚本。迁移中的 HTTPS 地址固定指向本项目，其他环境应先核对。按顺序运行 `node scripts/market-alerts.mjs --validate`、`--install`，部署应用后再运行 `node scripts/market-alerts.mjs --enable`。启用会先验证单次票据回调，不会向设备发送测试消息。`--status` 查看计划与执行计数。`--probe` 单测线上回调，不请求模型。调度任务名为 `ethan-market-watch-v1`。

服务端使用现有 APP_SESSION_SECRET 分域派生 VAPID 签名密钥，轮换后需重新订阅。订阅按账户隔离，推送端点到期或用户关闭时删除。云端保存最近的风险参数、当日 AI 暂缓标志和已处理价位的标识。巡检摘要和发送状态保留约七天。摘要发送给已授权设备，通知内容可能显示在锁屏。

### 五组模拟账户

进入「AI 分析 → 策略表现」查看长持、纯量化和量化 + AI 的模拟收益、回撤、资金利用率及每日成交。每组从 10,000 美元起步。交易日历、定时复核和推送共用已有行情任务。模拟结果与真实账本分开保存，不会操作券商账户。详见[计算方式和数据范围](docs/ai-analysis.md#策略表现)。

「纳指期权与期货」另设 QQQ 临期期权和 MNQ 微型纳指期货两个 10,000 美元模拟账户，使用同一早盘信号，配有同日反向试算。首次从美东 09:32 开始采样，独立于 TQQQ 三组净值。已有模拟数据库和调度的部署无需迁移或新增计划。详见[合约规则与首轮回放](docs/derivatives.md)。

在现有 Supabase 项目先执行 `node scripts/performance.mjs --validate`，验证通过后执行 `node scripts/performance.mjs --install`。重复安装会保留模拟历史。部署后执行 `node scripts/market-alerts.mjs --probe` 检查 `paperReady`、`aiEnabled` 和调度状态。探针不会建立模拟仓位。用 `node scripts/performance.mjs --status` 检查记录数量。在没有有效交易日行情前，页面显示等待首个交易日。

### 部署后的定时检查

`vercel.json` 配置了三条独立的每日任务，均调用受保护的 `/api/cron/check/[slot]`：

| 任务 | UTC cron | 北京时间 |
| --- | --- | --- |
| morning | `0 22 * * *` | 约 06:00 |
| afternoon | `0 6 * * *` | 约 14:00 |
| evening | `0 14 * * *` | 约 22:00 |

每次任务检查嘉信的 TQQQ 报价和日线，并独立读取一次 Supabase 状态。不记录账户、笔记、会话或密钥。

启用步骤：

1. 在 Vercel 项目 **Settings → Environments → Production → Environment Variables → Add Environment Variable** 添加 `CRON_SECRET`，Type 选择 Secret，值为 `.env.local` 中对应的值。保留已有数据库及账户变量，不要公开密钥或放入 URL。
2. 从仓库根目录部署 Next.js。定时调用由 Vercel 发起，电脑关闭也能运行；无需复制本机代理或临时 DNS 设置。
3. 在 Vercel 项目的 Observability → Schedules → Cron Jobs 查看三条任务，先手动 Run 一次并检查日志中的 `database.ok` 和 `market.ok`。

任务用独立 Bearer 密钥鉴权，不需要用户登录 Cookie；缺失/错误密钥返回 401，也不会访问数据库或嘉信。只在生产部署注册，配置文件本身不表示已上线。嘉信接口仍可能限流或超时。

按照 [Vercel Cron 限制](https://vercel.com/docs/cron-jobs/usage-and-pricing)，Hobby 单条任务每天最多一次，不能把它改成 `0 */8 * * *`；这里三条表达式各自每天执行一次。Hobby 时间精度为小时级，例如 06:00 任务可能在 06:00–06:59 运行。[Cron 鉴权及运行管理](https://vercel.com/docs/cron-jobs/manage-cron-jobs)说明失败任务不会自动重试，可在控制台手动重跑。更高频或严格准点需求需重新选择调度方案。

本地可用 `npm run check:schedule` 调用同一处理器进行实测，不会创建线上任务。网络诊断参数与备份脚本一致。

### AI 分析

底部新增 AI 分析页：读取持仓与行情，聚焦短线机会、入场与退出条件；可选新闻检索。报告可在当前设备保存和下载。定时报告另有按账户加密的当日同步副本，AI 费用账本和行情提醒摘要保存在 Supabase。每次显示用量估算、预算余额和预留金额；北京时间自然月 $100 上限，预留 $1 安全余量。需要额外执行 `supabase/ai.sql` 并在 Vercel Production 配置 `OPENAI_API_KEY`。详见 [AI 配置、存储及费用规则](docs/ai-analysis.md)。

### 服务诊断

真实服务诊断可运行 `npm run check:services`。它读取 `.env.local`，调用实际行情及 Supabase；仅对随机、无法登录的短期测试会话记录执行增删改查并清理，不修改真实账本或登录限流。真实账本只读并校验前后状态，另验证冲突版本不会覆盖记录。

本机若直连失败，应先检查网络和 DNS。Node 默认不使用 Windows 系统代理；Node 24 可在启动前设置 `HTTP_PROXY`、`HTTPS_PROXY`、`NODE_USE_ENV_PROXY=1` 使用已信任代理，不要将本机代理地址配置到 Vercel。诊断脚本支持 `--supabase-ip=<临时IPv4>`：仅用于核对 DNS 故障，保留原域名与 TLS 校验；应使用刚查询的可信 DNS 地址并确保该域名直连，不能把临时 IP 固定到应用配置中。

若接口返回 `PGRST202` / `PGRST205`，表示相应函数/表未出现在数据库 API 中，检查是否已在正确项目执行 `supabase/schema.sql`。这类错误会显示「云端存储尚未初始化」，与网络连接失败区分。

- `src/app/`：Next 页面、全局 CSS、API 路由。
- `src/components/`：React 页面、表单、弹窗及图表。
- `src/hooks/`：会话、云端状态、行情和 PWA 生命周期。
- `src/server/`：请求解析、同源校验、API 业务处理。
- `server/`：复用的鉴权、存储及行情模块。
- `src/core.ts`、`src/portfolio.ts`：独立账本、校验与收益规则。
- `public/`：图标、安装清单、SW 和公开离线页。
- `supabase/schema.sql`：数据库初始化脚本。
- `.next/`：忽略的构建产物。

`.gitignore` 排除 `.env*`（仅保留无密钥的 `.env.example`）、`.local-data/`、构建产物、自动生成的 `next-env.d.ts`、测试报告、日志及常见私钥和数据库导出文件。`.vercelignore` 同样排除私人文件、文档和测试材料。不要把真实密码、哈希、令牌或数据库密钥写入源码、SQL 或前端产物。
