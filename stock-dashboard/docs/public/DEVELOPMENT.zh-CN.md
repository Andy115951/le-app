# Nasdaq 市场看板开发说明

[English](./DEVELOPMENT.md) | 简体中文

本文中的命令除特别说明外，均在 `stock-dashboard/` 执行。工程不是 npm workspace；根目录依赖用于 Vercel CLI，项目使用自己的测试和维护命令。

## 环境与运行

使用 Node.js 22。在仓库根目录执行 `npm ci` 安装 Vercel CLI，再进入本项目运行：

```sh
node ../node_modules/vercel/dist/index.js dev
```

Node.js 测试和大多数维护脚本不依赖前端构建。修改静态模块时，同时检查 PWA 壳缓存是否覆盖新增的本地模块。

## 工作区导航与加载

客户端把既有面板分成四个可通过 URL 直达的工作区：`#today`、`#calendar`、`#portfolio` 和 `#research`。章节登记集中在 `lib/workspace-navigation.mjs`。每个面板只能归属一个工作区，保证紧凑导航、局部章节地图和移动端 Tab 顺序一致。

默认 `Today` 工作区加载行情和日常上下文。日历与研究 API 会延后到对应工作区打开后再读取。不要恢复为在启动时对全部研究接口执行单个 `Promise.all`：那会让日常页面等待高级且可选的材料。旧章节锚点，例如 `#marketCalendar`，仍然可用；页面会先打开正确工作区，再滚动到对应面板。

新增本地客户端模块时，要同时添加到 `pwa-app-shell.mjs` 并更新 service worker 缓存版本。PWA 缓存策略测试会校验这个约定。

## QQQ 回撤与 VXN 事件研究

使用 Node.js 22 运行本地只读研究：

```sh
npm run study:drawdown-vxn -- /path/to/local-study-input.json
npm run --silent study:drawdown-vxn -- /path/to/config.json /path/to/qqq-export /path/to/vxn.csv
```

设置 `evaluationStart`、`evaluationEnd`（含首尾的美国市场日期，格式 `YYYY-MM-DD`）、`drawdownPercent`（正数，表示回撤幅度）和 `vxnHighPercentile`（默认 90）。直接输入 JSON 时，也要提供按时间升序排列的 `sessions`。每行是 `{ date, adjustedClose, vxn? }`，其中 `vxn` 为 `{ value, observedOn, availableOn }`。使用完整的 QQQ 交易日历，并在评估开始前保留至少 505 个交易日，让回撤和滞后 VXN 分位数都能预热。QQQ 使用统一的拆股、分红调整收盘价。脚本校验数据行，不自带权威交易日历；不要填补缺失值。非合成输入和输出都放在仓库外。

直接输入时，只使用美国市场信号日结束前确实已知的最新合格 VXN 观测；无法确认可用时间则省略。可选的本地导入支持 QQQ 日线 Yahoo Finance 图表 JSON 或 `Date,Adj Close` CSV，以及 [FRED VXNCLS](https://fred.stlouisfed.org/series/VXNCLS) CSV。按观测交易日对齐后，采用声明的**发布时间近似**，并非逐日核验过的历史发布时间：`vxnLagSessions: 1`（默认）使用上一交易日观测；`0` 用于当日可用的敏感性检查。`vxnNonSessionDates` 可列出已核实的非交易日；否则无法对齐的日期报错，不会把观测挪到其他日期。导入前需确认数据使用权；脚本不下载数据、不写数据库。

- 只标记每次首次触及或跌破 252 日回撤价格边界的交易日。收盘回到边界上方后才可重新触发。预热时已在回撤中的情况，不会重新计数；多次穿越边界也可能仍属同一轮大跌。
- 在首次达标日取当时可用的 VXN，以观测日之前 504 个交易日中严格低于该值的观测占比作为分位数。至少需要 454 个观测，每个观测日期只算一次，不包含待排名的数值。把同一批回撤事件分为高分位、非高分位和缺失/历史不足三组。默认不输出固定点位对照；仅在显式提供正数 `vxnThreshold` 时启用，不影响分位数组。缺失不会让信号延后。
- 以下一交易日调整收盘价为起点，统计再过 22、126、252 个交易日的上涨比例、收益中位数和下尾分位，以及途中最差收盘收益的下尾分位。高分位与非高分位对比，同时以有分位数覆盖的回撤样本作为基准。共用的不重叠检查先按日期选不重叠窗口，**再**按 VXN 分组。未成熟结果不计入；不重叠不代表样本独立。
- 查看后段评估结果前先固定参数。首次历史留出检验使用 2015-01-01 至 2025-12-31，回撤 10%、VXN 分位数 90，主口径滞后 1 日、敏感性口径滞后 0 日。VXN 30 是探索性对照，不是默认阈值。这是历史检验，不是前瞻实盘验证。样本少或集中在少数行情阶段时不下结论；不模拟执行、成本、税费或汇率，也不是预测。

## 基金截止前的纳指期货研究

`npm run study:nq-cutoff -- /path/to/local-input.json` 运行独立的本地 QQQ 方向研究。NQ 只作为市场参考，不是基金净值或申购建议。查看历史结果前，先固定 `cutoffBeijing`（`HH:mm`，例如 `14:55`，不是基金官方截止时间）、`evaluationStart` 和 `evaluationEnd`。研究具体基金时只保留该基金接受相应申请、且能匹配美股交易日的日期；脚本不包含基金日历或申购规则。

`rows` 按美国市场 `date`（`YYYY-MM-DD`）升序排列，每个合格交易日一行。每行包含 `qqq: { previousCloseAt, openAt, closeAt, previousClose, open, close }`，可选 `nq: { reference, snapshot }`。时间字段都用以 `Z` 结尾的 UTC ISO 时间，注意实际开收盘时间，包括提前收盘；QQQ 开盘与两次收盘使用一致的价格调整口径。两份期货报价均为 `{ contract, price, observedAt, availableAt }`，使用同一具体 E-mini 合约（如 `NQZ25`）：`reference` 取前一美股收盘或略早，`snapshot` 取北京时间截止或略早。不得用未来信息选合约或报价。脚本排除跨合约、截止时尚不可见，以及比对应参考时点早超过 15 分钟的报价。延迟行情的观测时间不能直接当成可用时间。

分别比较 NQ 变动与 QQQ 开盘跳空、收盘相对昨收、收盘相对开盘的方向。每项用同一批非持平样本与「总猜涨」对照，并报告排除原因和样本数。历史盘中报价与可用时间需要独立核实，日线不能代替；原始数据不进仓库。实际基金的净值归属日、节假日、汇率与跟踪误差须另行处理。

## 数据与配置

个人自选、偏好和日志默认保存在浏览器。云同步的 Supabase URL 与公开 key 由页面配置，登录会话也在浏览器保存。服务端密钥只用于 API 和维护任务。

复制 `.env.example` 为 `.env.local`，按需要填写：

| 变量 | 用途 |
| --- | --- |
| `SUPABASE_URL` | 服务端连接的 Supabase URL |
| `SUPABASE_SECRET_KEY` | 仅供服务端的数据库 Secret Key |
| `CRON_SECRET` | 定时采集及受控维护接口的鉴权值 |
| `SEC_USER_AGENT` | 可选 SEC 采集标识，使用自己的应用名和联系邮箱 |
| `FRED_API_KEY` | 可选宏观数据采集密钥 |
| `DEEPSEEK_API_KEY`、`DEEPSEEK_API_URL`、`DEEPSEEK_MODEL` | 可选模型服务配置 |

`CRON_SECRET` 使用独立随机值。通过本机环境或 Vercel Development 环境提供变量，不在终端输出、截图或代码中保存真实值。

### 可选模型功能

`.env.example` 中各开关控制不同能力，不能用其中一个代替其他开关：

- `DEEPSEEK_RESEARCH_ENABLED` 与 `DEEPSEEK_RESEARCH_DATA_APPROVED`：研究叙事调用及研究包出站许可。
- `DEEPSEEK_MAX_DAILY_REQUESTS`：研究叙事的每日请求上限。
- `DEEPSEEK_GATEWAY_COMPATIBILITY_ENABLED`：固定探针的网关兼容性检查。
- `DEEPSEEK_BEGINNER_READING_ENABLED`：页面手动触发的说明文字生成；不使用上述研究叙事每日额度。

独立部署时显式确认模型 URL、模型名和启用范围。默认保持这些开关关闭，基础行情页面与模型服务分开验证。

## 数据库初始化

完整结构在 [supabase/migrations/](../../supabase/migrations/) 中，包含个人状态、公共行情、采集记录、事件与研究归档。

新安装使用自己的空 Supabase 项目，按文件名时间顺序审阅并执行迁移。已有数据库核对迁移记录后仅应用缺少的文件。不要将某个运行环境的表数据、账号或采集日志当作初始化 seed。

- 个人状态表按 `auth.uid()` 隔离。
- 服务端行情、采集和研究表按迁移中的授权访问。
- 页面云同步使用 Supabase Auth 邮件登录，需要在自己的 Auth 配置中允许应用回跳地址。

初始迁移之后还有观察记录、决策日志等增量字段；仅创建初始状态表不足以覆盖全部功能。

## 测试与维护命令

```sh
npm test
```

以下命令属于可选维护流程，执行前确认目标环境和输入范围：

| 命令 | 用途 |
| --- | --- |
| `npm run backfill:qqq`、`npm run backfill:ndx` | 获取并回填历史价格 |
| `npm run fred:macro`、`npm run sec:filings` | 宏观数据与公开文件采集 |
| `npm run research:rebuild-derived` | 预览派生数据重建，实际写入需显式参数 |
| `npm run ndx:discover`、`npm run ndx:source-check` | 成分候选发现与来源检查 |
| `npm run ndx:review` | 检查成分变动 |
| `npm run ndx:import`、`npm run earnings:import` | 经过审核后的资料导入 |

这些命令不属于启动应用的必需步骤。回填、采集和导入可能访问外部数据源或写数据库；先查看对应 `scripts/` 实现与参数，不批量执行所有 npm scripts。

成分和财报候选需保留原始来源和审核状态；缺失值保持缺失，未经确认的事项不能当作已经发生的事实。

## 部署

在自己的 Vercel 项目中把 Root Directory 设为 `stock-dashboard`，保留项目内 `vercel.json` 的函数及 Cron 配置。

当前 Cron 表达式为 `0 22 * * 1-5`，按 UTC 调度。若调整为本地市场收盘逻辑，需同时考虑交易日与夏令时。项目中有只读覆盖状态和采集运行查询，可用于检查任务结果。

部署前先运行本地测试，再分别验证公共行情、个人云同步和受控采集接口。部署代码本身不等于历史已经回填或候选已经导入。

## Vercel 环境变量

1. 打开该应用对应的 Vercel 项目，Root Directory 使用 `stock-dashboard`，进入 **Settings → Environment Variables**。只添加实际启用功能所需的变量。
2. 基础公开行情、缺失行情回退和公开新闻不需要个人 API key。浏览器云同步在页面填写自己的 Supabase URL 与公开 anon key，不要在该表单填数据库管理密钥。
3. 数据库历史、日历和研究功能先按上文初始化表结构，再在服务端设置 `SUPABASE_URL` 和 `SUPABASE_SECRET_KEY`。定时采集与受控维护接口另配独立随机 `CRON_SECRET`；`FRED_API_KEY` 和 `SEC_USER_AGENT` 只在使用对应可选采集器时配置。
4. 启用页面的可选模型解读时，配置以下变量。替换 key 和模型名占位值；如果使用其他服务商，改为其 HTTPS chat-completions 接口。该功能还需要已配置的数据库来保存审计记录：

```dotenv
DEEPSEEK_API_KEY=replace-with-your-model-key
DEEPSEEK_API_URL=https://api.deepseek.com/chat/completions
DEEPSEEK_MODEL=your-supported-model
DEEPSEEK_BEGINNER_READING_ENABLED=true
```

5. 研究叙事和网关检查有独立开关，无意启用时继续关闭，页面解读开关不会自动启用它们。研究请求上限及数据出站开关见上文的功能开关说明。
6. 按用途选择 **Production**、**Preview** 和 **Development**，尽量使用独立测试资源；只勾选 Production 的变量不会出现在 Preview。保存后部署或重新部署，使新值生效。

本地配置放在被 Git 忽略的 `.env.local`，或通过 shell / Vercel Development 环境提供。模板列出所需变量名，已有本地文件应保留，不要直接覆盖。复制仓库不会把 Vercel 项目变量及绑定自动带到新部署项目。

模型 key、`SUPABASE_SECRET_KEY` 和 `CRON_SECRET` 只能放服务端，不添加 `NEXT_PUBLIC_`、`EXPO_PUBLIC_` 或 `VITE_` 前缀。控制台分别填写变量名和值，不要把整行 `NAME=value` 粘到值输入框。公开站配置了你的模型 key 后，用户请求已开启的解读功能会消耗你的模型额度。

Vercel 参考：[环境变量文档](https://vercel.com/docs/environment-variables)。

## 贡献约定

- 为规则变化增加能区分新旧行为的测试，注明市场日期与时区。
- 保留新闻、财报和成分信息的来源，避免用采集时间冒充发布时间。
- 不在测试、截图或导出里使用真实持仓、邮箱、个人日志或密钥。
- 新增客户端模块时更新相关 PWA 壳缓存与测试。

## 行情可用性

浏览器直接请求公开 Eastmoney 行情和趋势，不需要个人 key。缺失美股行情会回退到 `/api/global-stock/quote`，由只读服务端处理器请求公开 Yahoo 图表数据。两条链路都设置超时，回退处理器会校验代码并仅返回行情字段。在 Vercel 部署静态页面时需保留该处理器，纯静态预览不能执行回退接口。

仍缺失的标的会标注为部分结果，不用零价格替代。PWA 发布修改客户端模块时，需要同时更新缓存清单和版本。
