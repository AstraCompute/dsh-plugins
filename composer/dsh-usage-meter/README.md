# dsh-usage-meter

三个独立的用量计数器：两粒药丸挂在输入框下方官方统计药丸旁边（`conversation.composer.dock`），套餐 / 余额作为右侧 **Session 面板「环境」下方的分区**（`conversation.session.panel.section`）平铺展示，**不替换、不修改**任何官方 cell；卸载即消失。

| 位置 | 显示 | 数据来源 | 操作 |
|---|---|---|---|
| 输入框下方 · `usage-meter-peak` 峰值 | `142 tok/s` | 全局 `session/event`：每个 `assistant/message` 的 输出 token ÷（首 token → 消息完成） | 弹窗：本会话峰值 / 该步输出 / 解码用时 / 模型 / 时间、本会话平均、全程峰值；重置本会话 / 全程 |
| 输入框下方 · `usage-meter-project` 项目 | `1.2M tok`（未扫描历史时带 `未扫描` 徽章） | 按会话 `header.cwd` 累计所有会话（含子代理）的输入 / 缓存读写 / 输出 | 弹窗：分桶明细、请求数、会话数；**扫描历史会话**回填；重置项目计数 |
| 右侧面板「环境」下方 · `usage-meter-quota` 套餐与余额 | `GLM Coding Plan · max` 一个分组，下列内容**嵌套**在它下方（缩进 + 引导线，小一号字）：5 小时 / 本周窗口 `5 小时窗口 ▬▬ 31%` + 下行 `已用 / 总量 · 重置时间 · 倒计时`；**重置卡**按类别一行 `重置卡 · 本周  ×3 · 最近到期 12/22 23:59`（每张卡独立有效期，只计仍可用的；无可用则置灰）；**加油包**每个一行 `10k 积分加油包  已用 1.8K / 10K · 使用中  到期 02/15`（没有则置灰「暂无」）。`DeepSeek 余额 …… ¥501.45` 是与分组同级的独立行 | 窗口 `GET <host>/api/monitor/usage/quota/limit`；重置卡 `GET /api/biz/customer-package-reset/list?targetType=PERSONAL`；加油包 `GET /api/biz/boosterPack/orders?tab=ACTIVE` + `/usage/remaining`（同一 raw key）；DeepSeek `GET /user/balance`（Bearer） | 分区脚注：`15:07 更新 · 每 1 分钟自动刷新`、**立即刷新**（强制立即）、**管理 Key…**（打开 Key 弹窗：填写 / 清除 API Key、余额明细） |

## 为什么这样放

官方 `activity` 药丸显示的是**全程平均** tok/s（`sessionStats.decodeTokens / decodeMs`），`usage` 药丸显示**当前会话**的 token 总量。本插件补的是它们没有的三样：单步峰值记录、跨会话的项目累计、套餐 / 余额。两粒药丸使用全新 id 与官方 `activity` / `usage` 并列（order 2/3）；套餐 / 余额信息量大（两个窗口 + 余额 + 重置时间），塞进 dock 一行会在真实宽度下被省略号截掉，所以放在右侧 Session 面板里作为「环境」正下方的分区（内置 `environment` 分区 order 0，本分区 order 100），用面板自带的 `data-row-part` 行契约排版，始终完整可见。

## 口径

- **峰值**按单次请求计算，与官方平均不同。短回复会让单步速率失真（1 token / 5 ms = 200 tok/s），所以只有 **输出 ≥ `peakMinTokens`（默认 16）且解码 ≥ `peakMinDecodeMs`（默认 100 ms）** 的步骤才计入。重试（`llm/retry-started`）会从重试那次的首 token 重新计时。
- **项目 Token** 的「总计」= 输入（未命中）+ 缓存读取 + 缓存写入 + 输出，与官方 usage 药丸的总计口径一致。
- 实时计数与历史扫描共用每会话的排他水位 `throughSeq`，每个事件**恰好计入一次**。
- **重置卡 / 加油包**与窗口共用同一个 GLM Key，三路读取相互独立：某一路失败只在自己的行上显示错误，不影响窗口和其余项。重置卡的时间是控制台的北京时间字符串（无时区），按 UTC+8 解析；团队套餐（`glm.planType: 2`）的列表需要组织 / 项目头，本插件暂未携带。

## 安装

在 DSH 的 **Plugins › Add plugin** 里填 `github:AstraCompute/dsh-plugins#path:/composer/dsh-usage-meter`（跟随合集仓库的 `main`）或 `github:AstraCompute/dsh-plugins#dsh-usage-meter`（按插件分支，分支根目录就是本包）；本地开发选择本目录（软链安装），或由 agent 调用 `plugin_manager install_bundle`（target = 任一地址）。要求 DSH `>=0.4.0-alpha.1 <0.5.0`（1.0.1 起；此前为 `^0.3.0-rc.2`）。

## 配置（插件行的 `config`）

```yaml
peakMinTokens: 16          # 峰值候选的最少输出 token
peakMinDecodeMs: 100       # 峰值候选的最少解码时长
quotaRefreshMinutes: 10    # 套餐 / 余额后台刷新间隔
autoRefreshSeconds: 60     # 右侧分区自动刷新间隔；0 = 关闭。多个面板共用一次请求
glm:
  enabled: true
  region: cn               # cn → https://open.bigmodel.cn；intl → https://api.z.ai
  apiKeyEnv: ZAI_API_KEY   # 凭据引用名；在弹窗里填写即可，不写进配置
  planType: null           # 团队套餐读不到数据时可设为 2
deepseek:
  enabled: true
  apiKeyEnv: DEEPSEEK_API_KEY
deepseekPlatform:           # 「官网账户」用量：DeepSeek 的 token 用量只在 Platform 网页接口里，API Key 读不到
  enabled: true
  apiKeyEnv: DEEPSEEK_USER_TOKEN   # 仅作兜底：优先用 DSH 自己登录的 DeepSeek 账号；没登录时可在「管理 Key…」粘贴控制台 userToken
```

API Key 通过 `ctx.credentials.set(name, value)` 写入 Harness 凭据（`$DSH_HOME/.env`），读取时先查凭据再查启动环境；插件自身状态文件不含 Key。

- 每日用量分区汇总行：`本月 X tok · 今日 Y tok · 日均 Z · N 个模型`（今日 = 北京时区当天各模型 token 合计，随 60 秒轮询更新）。

## 官网账户用量（「每日用量」的数据来源开关）

「每日用量」分区默认显示 **官网账户**（标题右侧 `官网账户 ｜ 本机 DSH` 可切换，选择记在页面本地）：

- **智谱 GLM**：控制台用量页同款接口 `GET /api/monitor/credit-usage/usage-detail?startTime&endTime&type=1&usageType=MODEL`，用 Coding Plan 的 raw key，返回每个模型每天的 未命中输入 / 缓存命中 / 输出 token（三者之和 = 控制台的 totalTokens，已用真实账号核对为 1.000）。
- **DeepSeek**：API Key 只能读余额（`api.deepseek.com` 只有 `/user/balance`）；token 用量在 Platform 网页接口 `GET platform.deepseek.com/api/v0/usage/by_api_key/amount?start&end&tz`（按 API Key、按模型、按天；区间 ≤ 31 天且 `start`/`end` 必须是北京 0 点）。鉴权用 **DSH 自己登录的 DeepSeek 账号**（`ctx.deepseekAccount.getPlatformSession()` 的令牌，以 `x-dsh-auth-token` 头发送——该令牌放 Bearer 会被拒 40003）；没登录时退到凭据 `DEEPSEEK_USER_TOKEN`（控制台 `localStorage.userToken`，以 Bearer 发送）。只把 Key 的名字带回页面，不回传 id。
- 两家并行读取、各自失败：某一家读不到只在自己的状态行显示原因，另一家照常。Host 按月、按家缓存 10 分钟；**「未配置 / 未登录」不是读数、不缓存**——DSH 启动时凭据与账号服务可能晚于插件就绪，下一次读取会重新解析并重试，另一家的新鲜读数照常复用；「立即刷新」发 `force:true` 强制重读两家；两家都读不到且用户没有手动选过来源时，自动回退到本机 DSH 日志并提示一次。
- 口径：两家账户在平台上的**全部**用量（含 DSH 之外的调用），按北京时间按天；模型键为 `glm/<model>`、`deepseek/<model>`。

## 启动顺序

所有对 Host 服务的依赖都用 `ctx.inject([...], scope => scope.effect(...))` 声明（`webServer` 路由注册、`sessionData` 历史回填），不在 apply 时用一次性的 `ctx.get(...)` 判断——插件可能比这些服务更早激活，一次性读取会拿到 `undefined` 且永不重试。配额首次探测若查到「未配置」，启动 5s 后会再探测一次（凭据服务可能稍后才就绪）。

## 路由注册

Host 端 HTTP 路由通过 `ctx.inject(["webServer"], scope => scope.effect(() => scope.webServer.register({ kind: "exact", path: "/dsh-usage-meter", handler })))` 注册（与官方插件一致）。**不要用一次性的 `ctx.get("webServer")`**——那会在插件比 webServer fiber 更早 apply 时拿到 `undefined` 并永远不注册，页面所有请求都落到静态 fallback 而返回 HTTP 405。

## 窗口重置时的重置时间

- GLM 的 5 小时窗口是**滑动窗口**（每次请求的额度在 5 小时后过期）：窗口里没有未过期消耗时，API 的 `nextResetTime` 为 `null` → host 标记 `fresh`，界面显示「已恢复 · 使用后 5 小时重置」而不是「重置时间未知」。
- 周窗口是**下单起每 7 天的固定周期**：重置瞬间 API 可能也不给 `nextResetTime` → host 用上一次已知的周重置时间 + 7 天推导（直到未来），界面显示「预计 {time} 重置 · 剩余时间」（`resetAtDerived`）。
- 只有 API 没给、且无法推导、窗口又非空的极端情况才保留「重置时间未知」。

## 数据

`$DSH_HOME/usage-meter/state.json`：每会话水位 / 峰值、每项目累计、全程峰值、最近一次套餐读数。节流 2 s 原子写，卸载时同步落盘。

## 线路

`POST /dsh-usage-meter`（同源、JSON）：`snapshot` · `refreshQuota{force?,maxAgeMs?}` · `resetPeak{scope}` · `resetProject` · `scanHistory` · `scanDailyHistory` · `dailyUsage{since?}`（`since` 只返回该日期及以后的天） · `officialUsage{month:"YYYY-MM",force?}`（官网账户：两家平台该月的 day → model → token 桶 + 各家状态）· `setKey{provider,value}` · `unsetKey{provider}`（`provider` = `glm` / `deepseek` / `deepseekPlatform`）· `usageActivity{startTime?,endTime?,force?}`（GLM 账户视图，保留未用）· `usageByModel{month:"YYYY-MM-DD"}`（同上）· `inspect`。

## 已知限制

- 历史扫描通过列出 `$DSH_HOME/sessions/<项目目录>/` 的**目录名**发现会话 id，再用官方只读打开器读取；若后端不是 JSONL 或目录命名变化，扫描会返回「没有找到」而不报错。
- 一次最多扫描 400 个会话；超过时再点一次继续。
- 重置项目后，已结束会话的历史可在下次扫描重建；当前打开的会话从重置时刻起计。
- 峰值只在 `assistant/message` 带有 `usage.outputTokens` 时计算；供应商未上报用量的请求不计。
- 团队 GLM 套餐若接口要求组织 / 项目头，本插件暂不支持。
- DeepSeek 的用量接口是 platform.deepseek.com 的**私有网页接口**（非公开 API，HTTP 永远 200、错误在 `code` / `biz_code` 里），可能随时变更；DSH 退出 DeepSeek 账号后需要粘贴 userToken 才能继续读用量，余额不受影响。


## 界面调整：对话内容居中

右侧会话面板（docked）是绝对定位盖在对话列的右侧，官方对话列按整块 frame 宽度 `margin:0 auto`，所以看起来左空右挤、内容贴着面板。插件在客户端样式里补一条规则：**只在面板真的 docked 时**把 `--dsh-chat-end-inset` 设为面板的 reserve 宽度（官方 spanel CSS 的 `--dsh-chat-end-reserve` = panel-clear 40 + panel-edge 8 + panel-min-width 300 = 348px）：

```css
[data-conversation-content]:not([data-conversation-variant=embedded]):has(aside[data-session-panel=docked]) {
  --dsh-chat-end-inset: var(--dsh-chat-end-reserve, 0px);
}
```

- 同一规则下 docked 面板的 `max-height` 改为 `视口高 − 24px`（不再减去输入区高度）：对话列已经缩到面板左边，面板右侧整列空出来，可以把「默认（最大）档」完整展示；overlay / hidden 仍沿用官方 `max-height`。
- 滚动区的 `padding-inline-end` 与宽度拖拽手柄都读这个变量，所以手柄位置和拖拽换算自动同步，面板移动时沿用官方的 0.16s 过渡。
- **gate 必须用 `aside[data-session-panel=docked]`**：`pinned` 或 probe 的 reserve 标记在面板未显示时（窄窗口 / overlay / hidden）也存在，若按它们 gate，会在没有面板时白挤 348px。
- 嵌入选型（`data-conversation-variant=embedded`）显式排除。
- 默认尺寸保持舒适（日历格最大 42px、环形 58px、图例 18px 行高；脚注单行、窄容器下隐藏色阶刻度）。面板被压矮到内容溢出时（输入框多行 / 附件 / 队列或提示出现会抬高 `--dsh-composer-height`）自动降两档紧凑：**1 档**（日历 262px、环形 46px、图例 16/11px，内容约 794px），仍放不下才到**2 档**——每日用量分区**只保留日历**：日历维持 1 档的 262px（不再缩到 170px），月份导航 / 来源切换 / 汇总行 / 官网状态行 / 环形图例 / 连续天数脚注全部隐藏，读数错误仍然显示；套餐分区沿用紧凑行高，**脚注保持单行**（meta 以省略号截断：Windows 字体回退更宽，脚注按基础 `flex-wrap:wrap` 会把按钮折到第二行、多出 20px，600px 面板因此溢出 7px）。降档只在实测放得下时才尝试，避免抖动；`ResizeObserver` + `requestAnimationFrame` + 1.5s 轮询保证升降及时。harness 实测：可用 700px → 2 档放得下（每日用量分区 397px → 203px）；可用 600px → 2 档仍放得下（原 2 档在此溢出 56px）；恢复空间后自动回到默认尺寸。Windows 实测（headless Chrome，字体回退）：可用 850px → 0 档（823px）；800px → 1 档（790px）；780–590px → 2 档（587px）均放得下；再矮则停在 2 档、面板内滚动。
- 复现与验证：`node test/browser/center-check.mjs` 生成最小布局页（官方 `.kiGsTW_body` 变量规则 + docked 面板 + 本插件 CSS），`layout_assert` 实测：docked 时 padding 348px、内容列 880px 居中（左 150 / 距面板 130，差 10px 来自面板 360 vs reserve 348）；overlay / hidden 时 padding 保持官方 48px。

## 测试

```sh
npm test        # test/unit.mjs（Host 侧 fold / quota / history / store）
               # test/client.mjs（按真实 loader 契约物化 client.js：注册、文案、格式化）
```

客户端渲染级检查（真 Chromium + DSH 自带 React）：`node test/browser/harness.mjs` 会从 `app.asar` 抽出同版本 React 和官方面板样式，用 `DSH_HOME` 环境变量（未设置时 `~/.dsh`）下 `usage-meter/state.json` 的真实数据生成 `test/browser/.cache/index.html`，再用 `layout_audit` / `layout_assert` 打开它（支持 `?w=<dock宽>&panel=<面板宽>`、`?auto=<秒>`、`?packs=none`）。Windows 上 harness 会自动在 `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\` 与 `%ProgramFiles%\DeepSeek Harness\resources\` 下找 `app.asar`，装在其他位置用 `DSH_ASAR` 环境变量覆盖。

对话内容居中的最小复现页：`node test/browser/center-check.mjs` 生成 `test/browser/.cache/center-check.html`，用 `layout_assert` 检查（见上节）。

2 档「只留日历」：`node test/browser/harness.mjs` 后用 `layout_assert` 打开 `index.html?w=864&maxh=700`（`maxh` 压矮面板，触发 2 档），断言 `[data-usage-meter=daily]` 内 `.dum-dayHead / .dum-daySummary / .dum-srcStatus / .dum-donutRow / .dum-dayFoot` 的 `display` 均为 `none`、`.dum-cal` 宽 262px、面板 `scrollHeight <= clientHeight`；`test/client.mjs` 另有静态契约测试锁定这组选择器与 2 档脚注的 `flex-wrap:nowrap`。没有 `layout_audit`（未装 `dsh-layout-guard`）的机器——包括 Windows——用 Edge / Chrome 打开 harness 打印的同一 URL（再加 `&maxh=600`）目视核对：只应剩日历，脚注单行、无滚动条。


## 变更记录

### 1.0.1 — 2026-12-24

- **适配 DSH 0.4.0-alpha.1**。根因：`engines.dsh` 仍声明 `^0.3.0-rc.2`，0.4.0-alpha.1 的启动器把整个 bundle 判为不兼容并跳过（`skipping profile bundle "dsh-usage-meter": ... incompatible with dsh 0.4.0-alpha.1`），Host 行与客户端模块都不加载。
- 改动：`engines.dsh` 改为 `>=0.4.0-alpha.1 <0.5.0`；版本号 1.0.0 → 1.0.1；诊断用构建戳 2026-12-20.1 → 2026-12-24.1（`index.js` 与 `client.js` 同步）。
- 已按升级指引逐节核对（v0.3.0-rc.2 → v0.3.0-rc.3 → v0.3.0-rc.4 → v0.4.0-alpha.1）：本插件用到的表面均未变更——Host 侧 `sessions` 服务（`list` / `get`）、`session/event` 事件（`(session, event)`，未打标签的监听器保持全局）、`sessionData.open(id, { mode: 'read' })`、`credentials` 的 `resolve` / `set` / `unset`、`deepseekAccount.getPlatformSession()`、`webServer.register({ kind: 'exact', ... })`、会话持久化目录 `$DSH_HOME/sessions/<projectKey>/<id>/`；Client 侧 `slots` / `locale` 服务、`conversation.composer.dock` 与 `conversation.session.panel.section` 两个 list 槽、标准 props `sessionId` / `t` / `useProjection`、投影 `sessionStats` / `tokenUsage`。`ctx.on` 未使用布尔 prepend 简写，注入的服务键均为普通标识符（无 `remote.` / `connection.` / `uiSession.` 关联键），因此指引中的 `cordis-event-options` 与 `cordis-associate-colon` 两条无需改动代码。
- 测试：`npm test` 44 项通过（基线与修复后一致）；测试未固化旧版本契约，无需改动。
