# dsh-git-graph · Git 树

给 DeepSeek Harness 加一个「Git 树」会话页签，排在顶部页签栏的「轨迹」之后：泳道式 SVG 提交图展示分支与合并关系，顶部一条工作区状态摘要，可切换分支、搜索提交、点开任意提交看改动文件。

A Conversation View tab after 轨迹: a gitk-style SVG commit graph with branch lanes, a working-tree status strip, branch chips, search and per-commit file stats.

## 功能

- **提交图**：每行一个提交，左侧 SVG 泳道画出分支、合并（曲线汇入节点）与直线延续；节点按泳道着色，HEAD 所在提交带 `HEAD -> main` 筹码，分支 / 远端 / 标签用不同颜色的筹码区分。
- **工作区状态**：仓库名 · `● main ↑2 ↓1 · 3 个改动`（干净为绿点、有改动为黄点、有冲突为红点；悬停看分类明细）。
- **分支筹码**：`全部`（`--all`）+ 本地分支 + 远端分支；点一个就只看该分支的历史，HEAD 分支带绿点。
- **搜索**：按提交信息 / 作者 / 哈希前缀即时高亮；其余行变暗但保留，泳道不断线；首个命中自动滚入视野。
- **提交详情**：点行展开底部抽屉——完整哈希（可复制）、作者、作者/提交时间、引用、父提交（可点击跳转）、改动文件列表（`+新增 −删除`、比例条、二进制标记），合并提交按第一个父提交比较。
- **加载更多**：默认 300 条，滚到底部自动追加，上限 2000。
- **当前目录不是仓库**时，列出子目录里发现的仓库供选择（有界广度优先，跳过 node_modules 等），选中的仓库会显示「改用当前目录」；同时提供「建立 Git 仓库」的两种发送方式——「填入本会话」把一段初始化仓库的提示词放进当前输入框并聚焦，「新建会话并填入」打开（必要时新建）工作区的空白会话并把提示词作为草稿预填；两种都**不会自动发送**，发送后让 Agent 执行 `git init` 等步骤，回到本页签会自动刷新。
- **仓库还没有提交**时同样提供「完成首次提交」的两种发送方式。输入框不可写时退回到复制提示词到剪贴板。

## 安装

```
github:AstraCompute/dsh-plugins#path:/composer/dsh-git-graph
```

本地开发填本目录绝对路径（软链安装）。装完启用，必要时重启一次 Harness，**新建会话**后顶部页签栏出现「Git 树」。

> DSH 0.4.0 起，会话仍是空白（显示居中的大输入框）时宿主不渲染视图页签栏；发出第一条消息后「对话 · 轨迹 · Git 树」才会出现。这是宿主的 `ConversationHeader` 行为（`blank` 会话 `hideChrome`），不是插件未加载。

## 工作方式

- **Host**（`index.js`）：注册精确路由 `POST /dsh-git-graph`（同源、JSON）。所有 git 调用都走 `execFile("git", args)`——没有 shell、没有网络、只读命令（`rev-parse` / `status` / `for-each-ref` / `log` / `show`），每次调用有超时和缓冲上限；分支名必须出现在 `for-each-ref` 的结果里，哈希必须匹配 `^[0-9a-f]{7,40}$`，`repo` 只能是会话目录下的相对路径。`lib/graph.js` 是纯函数：解析 git 输出、`assignLanes` 分配泳道。
- **Client**（`client.js`）：在 `conversation.view` 列表 slot 注册 `order: 30` 的页签；每行一个小 SVG，窗口化渲染；几何函数 `graphPaths` 以纯函数导出供单测。「填入本会话」走会话作用域的输入框服务（`ctx.sessions.scope(id)` → `conversation.input.for(ctx).setDraft()` + `focus()`，与 queue-plus 的 `notify` 同一路径）；「新建会话并填入」走 `ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })`，与 DSH 自带「新建会话」按钮同一条路。两者都只改草稿不发送。

## 配置（插件行 config）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `limit` | 300 | 每页提交数（硬上限 2000）；「加载更多」按此步进 |
| `maxLanes` | 24 | 最多并排画多少条泳道；更宽的历史共用第 0 条而不是无限变宽 |
| `all` | true | 默认显示所有分支（`--all`） |
| `timeoutMs` | 8000 | 每条 git 命令的超时（硬上限 30000），超大仓库超时会以可读错误显示 |
| `initPrompt` | null | 覆盖「建立 Git 仓库」填入输入框的提示词（≤2000 字；null 用内置中/英文案） |
| `firstCommitPrompt` | null | 覆盖「完成首次提交」填入输入框的提示词 |

## 不会拖垮 Harness

- `engines.dsh` 声明为 `>=0.4.0-alpha.1 <0.5.0`：DSH 升到不兼容版本时插件管理器会阻止激活。
- Host 的 `apply` 永不抛错，路由总是 JSON 应答；git 子进程有超时，目录探测有上限。
- Client 的 `apply` 永不抛错，视图根节点是错误边界，样式全部限定在 `.dgg-root` 下。

## 变更记录

### 1.0.1 · 2026-12-24

- 适配 DSH `0.4.0-alpha.1`。根因：`engines.dsh` 仍声明为 `^0.3.0-rc.2`，启动器判定整个 bundle 与运行版本不兼容而直接跳过（日志 `skipping profile bundle "dsh-git-graph": ... incompatible with dsh 0.4.0-alpha.1`），页签与 `/dsh-git-graph` 路由都不会加载。
- 改动：`engines.dsh` 改为 `>=0.4.0-alpha.1 <0.5.0`；版本号 1.0.0 → 1.0.1；BUILD 戳更新为 `2026-12-24.01`。
- 已对照升级指引（v0.3.0-rc.2 → v0.4.0-alpha.1 各节）与 0.4.0 安装源码逐项核对插件用到的表面，均未变化、无需改代码：Host 侧 `ctx.sessions.get(id).header.cwd` / `ctx.sessions.list()`（`dsh-session` 的 `SessionStore.get/list`、`SessionHeader.cwd`）、`webServer.register({ kind: "exact" })`（`dsh-host-webserver`）；Client 侧 `conversation.view` 列表槽（`kind: 'list', scope: 'session'`）、`slots.inject` / `slots.register({ id, order, label, inject })`、`ctx.sessions.scope(id)`、`conversation.input.for(actx).setDraft()/focus()`、`ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists })`、`data-conversation-composer-overlay` 与 `--dsh-composer-height`。本插件不引用 `/client/directories` 入口（v0.3.0-rc.4 移除）、workflow/Ralph 包或 `agentCarrier`。
- 测试新增「清单声明」用例，固化 `engines.dsh` 与 `package.json` 版本 / `VERSION` 的一致性。

## 开发与验证

```bash
npm test                        # 纯函数 / 路由 / 错误分类 / apply 防御 + 真实临时 git 仓库集成用例
node test/browser/harness.mjs   # 用真实 git 造一个带分支与合并的仓库，走真实 Host 服务生成 mock
layout_audit  "<url>"           # 溢出 / 裁剪 / 对比度（用内容放得下的高度，如 ?h=1100）
layout_assert "<url>"           # 泳道几何、筹码、抽屉、搜索、非仓库态、启动期 405 重试、滚动裁剪
```

`?branch=feature/graph` 预选分支，`?q=lanes` 预填搜索，`?norepo=1` 看仓库选择器与「建立 Git 仓库」，`?empty=1` 看空仓库，`?nofill=clipboard|fail` 模拟输入框不可写，`?nostart=1` 模拟无法新建会话，`?err=GIT_TIMEOUT` 看错误态，`?w=520&h=480` 看窄栏。`DSH_GG_REPO=<path>` 可改用真实仓库生成 mock。

> 说明：`layout_audit` 的 overlap 规则按几何矩形判定，不感知滚动容器裁剪，所以窗口化列表在滚动区之外的行会被标记；请用内容完整放得下的高度做全量审计，并在常规高度用 `layout_assert` 验证裁剪（仓库内已有现成断言）。

## License

MIT © RichardDou0607
