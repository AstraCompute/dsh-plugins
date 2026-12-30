**简体中文** | [English](./README.en.md)

# dsh-message-recall

> **本地分支（fork）说明**：本包是 **[@kyle123740/dsh-message-recall](https://github.com/kyle123740/dsh-message-recall) v0.3.1**（作者 [kyle123740](https://github.com/kyle123740)，MIT 许可，原 `LICENSE` 原样保留）的本地分支，包名为 `dsh-message-recall-local`，目的是让该插件在 **DSH `0.4.0-rc.1`**（原适配 `0.4.0-alpha.1`）上加载；它不是官方发布，也不代表原作者。
>
> **本地改动清单（`0.3.1-local.1`，2026-12-24）**：
> 1. `engines.dsh`：`^0.1.7-alpha.1 || >=0.2.0-alpha.1 <0.4.0-0` → `>=0.4.0-rc.1 <0.5.0`；`peerDependencies` 里 `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-session` 同步放宽到同一范围（DSH 一旦看到 `engines.dsh` 就只按它判定兼容）。
> 2. 包名改为 `dsh-message-recall-local`；`cordis.patch.yml` 的行 `name` 与 `lib/client.js` 的 `window.__ModuleLoader__.load({ id })` 同步改名。行 id 仍为 `message-recall`，Host/Client 之间的路由 `/dsh-message-recall`、`PLUGIN_ID`、本地化命名空间均不变。
> 3. `lib/client.js`：撤回成功后的 `inputActions.focus()` 改为 `inputActions?.focus?.()`——DSH 0.4.0 的会话级槽 props `InputActions` 只有 `setDraft`，没有 `focus`（它只在 InputBar 私有的 `SessionInput` 上），原写法会在撤回**已成功**之后抛错并弹出「操作失败」。
> 4. `lib/client.js`：行键解析新增 `rowKey()` / `isMainPart()`——DSH 0.4.0 的 `ChatNodeSeat` 把 AI 回复的分组部分（reasoning / process）渲染为 `data-chat-flow-key=JSON.stringify([node.key, part])`，不再是裸的 Node key；原代码按字面匹配，导致 **AI 回复行既没有「重roll / 删除 / 删此后」按钮，也不会被墓碑隐藏**。现在优先读 `data-chat-node-key`、否则解析 JSON 对，且一个 Node 的多个部分行只在主部分行挂按钮、所有部分行一起隐藏。
> 5. `BUILD` 戳更新为 `2026-12-24.1`；新增 `test/`（`node --test`），见下方「本地开发与自动化测试」。
>
> **Host 半边（`lib/main.js`）无需改代码**：它用到的 `createUserMessage`、`SessionId`、`isReplacementSurfaceEvent`（均从包根导入）、`session.append` 的位置 `replace` `SurfaceIntent`、`ctx.sessions`、`ctx.agents`、`ctx.sessionQuery.readSession`、`agent/created` / `agent/pre-step` 事件与 `webServer.register`，在 0.4.0-alpha.1 中均未变化（已对照安装源码与升级指引逐项核实）。

> **一句话介绍：让你在 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/dsh) 里像聊天软件一样随时「撤回提问」「让 AI 重答（重roll）」「删掉某条消息」或「截断后面的对话」，而且不用新建窗口、刷新重启也不会恢复。**

把鼠标放到对话里的任意一条消息上（无需悬停查找），**每条消息与 AI 回复的正下方**都会直接固定显示一组清晰的胶囊按钮：

```text
你的提问        [ ↩ 撤回 ]  |  [ 🗑 删除 ]  [ ✂ 删此后 ]
AI 回复 / 工具  [ ↻ 重roll ] |  [ 🗑 删除 ]  [ ✂ 删此后 ]
```

---

## 四个按钮分别怎么用？

| 按钮 | 在哪里点 | 点了会怎么样 | 常见使用场景 |
| --- | --- | --- | --- |
| **↩ 撤回** | 你的提问 | **一键生效**：把你这条提问和它后面的 **AI 回复一起撤掉**，并把你原本打的字**自动放回输入框**，改几个字就能重发。 | 问错问题了、漏贴背景了，想顺手连答复一起撤回重问。 |
| **↻ 重roll** | AI 的回复或工具行 | 不删你的提问（保留图片和文件），直接让 AI **原地重新生成回答**。<br>• **最后一条回复**：点 1 下直接重新生成<br>• **中间的历史回复**：点 2 下确认（会清理后面的对话） | AI 这轮没答好、换了新模型想再试一次，不用自己复制重发。 |
| **🗑 删除** | 任意消息 | **点 2 下确认**：只删当前这一条消息。<br>（如果删的 AI 回复带工具调用，会连同那一步的工具结果一起删，防止下轮请求报错。） | 只想删掉某一条多余的提问或某一条回复，保留其他内容。 |
| **✂ 删此后** | 任意消息 | **点 2 下确认**：从这一条消息开始，把后面的所有对话全部清空。 | 前面几轮聊歪了，想直接回到这一步继续往下聊。 |

> **小提示**：如果不希望「撤回」顺便删掉 AI 回复，只想单独撤回你自己的提问，可以在插件配置里关闭 `recallWithReply`（详见下方「[可选配置](#可选配置)」），或者直接用旁边的 **🗑 删除** 按钮。

---

## 三步快速安装

### 第一步：安装插件

打开 DSH 内置终端（或系统终端），复制下面对应的一行命令运行：

```bash
# DSH 桌面版（从 npm 安装最新版）
dsh plugin --profile desktop add @kyle123740/dsh-message-recall

# 或从 GitHub 安装最新版
dsh plugin --profile desktop add github:kyle123740/dsh-message-recall

# 如果你使用的是网页版，把 desktop 改成 web
dsh plugin --profile web add @kyle123740/dsh-message-recall
```

如果你想固定安装 `v0.3.1` 版本：

```bash
dsh plugin --profile desktop add @kyle123740/dsh-message-recall@0.3.1
# 或
dsh plugin --profile desktop add github:kyle123740/dsh-message-recall#v0.3.1
```

> ⚠️ **注意别装错包名**：npm 上有一个同名的无前缀包 `dsh-message-recall` 是其他作者的插件（[Jipcon/DSH-plugins](https://github.com/Jipcon/DSH-plugins)），与本项目**无关**。本插件全名始终带有作用域前缀 **`@kyle123740/dsh-message-recall`**（如果从 npm 安装，请务必确认安装这个全名：`dsh plugin --profile desktop add @kyle123740/dsh-message-recall`）。

### 第二步：开启插件开关

打开 DSH 的 **「设置 → 插件」**，找到 `message-recall`（`@kyle123740/dsh-message-recall`）并打开开关。

### 第三步：重启生效

完全重启一次 DSH 桌面版（或重开对应 profile 并刷新网页），即可在每条消息右上角看到悬停按钮。

### 更新与卸载

```bash
# 本地分支：从本地目录重新安装（或在 DSH「插件 → 添加插件」里选择该目录）
dsh plugin --profile desktop add <message-recall-local 目录路径>

# 卸载插件（卸载时请使用完整包名）
dsh plugin --profile desktop remove dsh-message-recall-local
```

卸载后不会破坏原有会话记录：被隐藏的消息只是恢复显示，会话文件仍然完好可读。

---

## 支持版本

| 项目 | 说明 |
| --- | --- |
| **兼容范围** | 本地分支：DSH `>=0.4.0-rc.1 <0.5.0`（`engines.dsh`）。上游 `0.3.1` 的范围是 `0.1.7`、`0.2.x`、`0.3.x` |
| **已实测通过** | 本地分支：**DSH `0.4.0-rc.1`**（2026-12-27 复核：v0.4.0-alpha.3 `llm-type-map-declarations` 仅影响 TypeScript 的 `declare module`，Host 侧 `createUserMessage` 从包根导入无需改动；alpha.2 `agent-loop-create` 已用 `ctx.agents`；alpha.1 `cordis-event-options` 已用 `{ prepend: false }`）、**DSH `0.4.0-alpha.1`**（隔离 profile：`--dump-config`、启动激活、客户端槽注册、Host 路由；见 `test/` 与本次适配记录）。上游：`0.3.0-rc.1`、`0.2.2-rc.5`、`0.2.1` / `0.2.0` / `0.1.7` |
| **查看本机版本** | 在终端执行 `dsh --version` |

---

## 常见问题（FAQ）

<details>
<summary><b>1. 删掉或撤回的消息，AI 之后还会「记得」吗？刷新/重启会回来吗？</b></summary>

**不会记得，也不会回来。**  
删掉/撤回的内容会同时从**模型上下文**和**聊天界面**里移除，并写入会话持久化日志，重启 DSH 后依然保持删除状态。

</details>

<details>
<summary><b>2. 为什么我鼠标放上去看不到按钮？</b></summary>

最常见有以下几种原因：
1. **AI 正在回复或执行工具**：任务运行期间为了防止上下文损坏，按钮会自动隐藏，等它停止或点「停止」后就会重新出现；
2. **刚安装完还没重启 DSH**：插件后端需要重启一次 DSH 才会加载；
3. **系统提示（System Prompt）本身不允许被删除**；
4. **被历史压缩（Compaction）折叠过的内容**：压缩后的旧历史不能按单条拆删，悬停按钮不可拆分时会弹出中文提示。

</details>

<details>
<summary><b>3. 点错了能撤销吗？原始文字彻底没了吗？</b></summary>

界面上**没有一键撤销**，删了就不会再显示（避免对话里留下「已删除」的视觉垃圾）。  
不过因为 DSH 的会话日志是只追加不覆写的，原始内容其实还安全保存在本地日志文件里（`$DSH_HOME/sessions/<项目>/<会话id>/session.v4.jsonl.zstd`），真有需要可以用本仓库的 `scripts/read-session-log.mjs` 找回。

</details>

<details>
<summary><b>4. 如果我只想撤回我自己的提问，不想删 AI 回复怎么办？</b></summary>

有两种方式：
- 如果不想改动配置：直接点你提问右上角的 **🗑 删除**（它只删那一条），再自己复制修改；
- 如果你习惯「撤回」只撤回自己发的话：在插件配置里把 `recallWithReply` 设为 `false` 即可（见下方配置）。

</details>

---

## 可选配置

大多数人**不需要写任何配置**，安装即用。如果你需要关闭「撤回时连带撤回 AI 回复」，可在 DSH 插件配置中加入：

```yaml
- id: message-recall
  name: '@kyle123740/dsh-message-recall'
  config:
    recallWithReply: false     # 设为 false 后，「撤回」只撤回提问本身，不再连带删除 AI 回复（默认 true）
    emptyContentGuard: true    # 老会话空墓碑兼容兜底开关（默认 true，建议保持开启）
```

---

## 技术原理、接口与开发文档（开发者折叠区）

<details>
<summary><b>展开查看：工作原理与为什么重启不失效、HTTP 接口、测试命令与排查工具</b></summary>

### 1. 工作原理（Append-Only 墓碑机制）

1. **只追加不改写**：DSH 的会话日志是 append-only 的，插件通过官方 compaction 同源的 `Session.append("user/message", ..., { surfaceOp: { op: "replace", startSeq, endSeq } })` 写入替换事件（墓碑），原历史事件仍完整留在磁盘日志中。
2. **格式合法与持久化**：v4 会话格式拒绝 `source.kind: "plugin"`，因此墓碑使用 `source.kind: "user"` 并以 `source.producer: "message-recall"` 标识插件身份，确保 `flush()` 真实落盘。
3. **非空占位防 400**：部分严格校验的 OpenAI 兼容网关会拒绝 `content: []` 的 user 消息（HTTP 400），因此普通墓碑写入 `content: [{ type: "text", text: "[已撤回]" }]`。`reroll` 则直接将原用户提问（含图片/附件）写入新替换节点，避免引入任何 `[已撤回]` 噪音，并通过 `agent.followup` + `agent/pre-step` 将唤醒触发器改写为 `runtime-context` 来就地重生成回复。
4. **客户端派生遮蔽**：DSH 转录本展示来自 append-origin 事件，客户端挂载于 `conversation.input.overlay`，读取会话 `eventSource` 里的墓碑并通过 `shadowRanges` 同步隐藏已被替换的界面行（包含联动清理被清空轮次的 `turn-tail` / `turn-process` 与 `ChatGroupSeat`），同时自动兼容老版本遗留的空墓碑自动迁移与发送前兜底。
5. **安全与能力边界**：客户端仅向本机同源 `POST /dsh-message-recall` 发请求，不访问外部网络；运行时 Host 不直接读写磁盘（持久化全部走 DSH 会话存储 API），无子进程执行、无凭据读取。

### 2. HTTP 接口（供二次开发）

```http
POST /dsh-message-recall
Content-Type: application/json

{ "sessionId": "session-…", "action": "recall" | "delete" | "deleteFrom" | "reroll", "seq": 42 }
// 可选：用 "messageId" 替代 "seq"；action 为 "recall" 时可传可选布尔值 "includeReply"
// 诊断与迁移：{ "sessionId": "session-…", "action": "inspect" | "migrate" }
```

常见错误码：
- `400 INVALID_REQUEST`：参数缺失、类型错误或 action 未知
- `403 FORBIDDEN`：跨站来源请求被拦截
- `409 SESSION_NOT_LIVE` / `TARGET_NOT_FOUND` / `NOT_DELETABLE` / `NOT_A_USER_MESSAGE` / `NOT_AN_ASSISTANT_MESSAGE` / `NO_USER_PROMPT` / `SPAN_NOT_CONTIGUOUS`
- `423 AGENT_BUSY`：当前会话 Agent 正在运行

### 3. 本地开发与自动化测试

```bash
npm test   # node --test "test/**/*.test.mjs" —— 包结构一致性 + Host 半边对真实 0.4.0 导出的可导入性
```

`test/package.test.mjs` 不依赖 `npm install`：它读取本包的 `package.json` / `cordis.patch.yml` / `lib/client.js` 断言名称一致，并以 Electron-as-node（`ELECTRON_RUN_AS_NODE=1`）动态 `import()` 安装目录 `app.asar` 内的 `@deepseek-ai/dsh-llm` 与 `@deepseek-ai/dsh-session` 入口，断言 `createUserMessage`、`SessionId`、`isReplacementSurfaceEvent` 可导入且为函数，再把 `lib/main.js` 本身对着这些导出加载一遍。安装目录默认取 `$DSH_INSTALL_DIR`，否则用 `/Applications/DeepSeek Harness.app` 内的路径。

上游仓库的 `scripts/verify*.mjs` 不随 npm 包发布，本地分支未包含；上游的开发说明：

```powershell
$env:NODE_PATH = "$env:APPDATA\npm\node_modules\@deepseek-ai\dsh\node_modules"
npm test  # 上游：verify.mjs / verify-persistence.mjs / verify-client.mjs
```

### 4. 只读日志排查与网页调试

```bash
node scripts/explain-session.mjs "<会话目录>/session.v4.jsonl.zstd" --rows
node scripts/list-sessions.mjs "$DSH_HOME/sessions" --hours 6
node scripts/scan-replace.mjs "$DSH_HOME/sessions" --hours 24
node scripts/read-session-log.mjs "<会话目录>/session.v4.jsonl.zstd"
```

界面开发者工具 Console 可执行以下语句查看最近一次同步快照与版本戳（`[message-recall] client bundle <BUILD>`）：

```js
JSON.stringify(window.__MCR_DEBUG__, null, 1)
```

</details>

---

## 致谢

设计时参考了社区里的优秀思路：[dsh-turn-hard-delete](https://github.com/shuanzhe/dsh-turn-hard-delete)、[dsh-rewind](https://github.com/SiriLee/dsh-rewind) 与 `dsh-plugin-session-delete`。

## 变更记录

### 0.3.1-local.1（2026-12-24，本地分支）

- **根因**：DSH 2026-12-23 自动升级到 `0.4.0-alpha.1` 后，上游 `0.3.1` 的 `engines.dsh`（`^0.1.7-alpha.1 || >=0.2.0-alpha.1 <0.4.0-0`）与 peer 范围都排除了 `0.4.0`，启动器以 `incompatible-version` 跳过整个 bundle（日志：`skipping profile bundle ... incompatible with dsh 0.4.0-alpha.1`）。更早装的 `0.2.1` 则因 `@deepseek-ai/dsh-session/surface` 子路径不再导出而失效；`0.3.1` 的代码已不碰该子路径。
- **对照升级指引逐项核实**（v0.2.1-alpha.3 `engines.dsh` 优先、v0.2.2-rc.1 `Session.append` 重载、v0.2.2-rc.2 客户端模块元信息 / WebServer 路由默认 `auth: 'required'` / 子路径清理、v0.2.2-rc.5 `sessionQuery.inspectSession` 移除、v0.2.3-alpha.2 React 19 / 标准 props / DOM 根、v0.2.3-alpha.3 `dsh-session-store`、v0.2.3-alpha.4 `ctx.agents`、v0.3.0-rc.2 `ChatSnapshot.legacy` 移除、v0.3.0-rc.3 `session/page` 移除、v0.3.0-rc.4 `agent/request-finish`、v0.4.0-alpha.1 `agentCarrier` / 关联键 `:` / `EventOptions`）：Host 侧用到的表面均未变；客户端侧有两处：`InputActions.focus` 不存在，以及 Chat 对 AI 回复分组部分改用 `JSON.stringify([node.key, part])` 作为 `data-chat-flow-key`（不在升级指引里，是对照安装源码 `ChatNodeSeat.tsx` 与真实页面发现的）。
- **改动**：见文首「本地改动清单」。`package.json`（名称、版本、`engines.dsh`、peer 范围、`scripts.test`）、`cordis.patch.yml`（行 `name`）、`lib/client.js`（模块 id、`BUILD`、`focus` 可选调用、`rowKey()` / `isMainPart()` 行键解析与主部分行装饰）、`README.md` / `README.en.md`（本说明）、新增 `test/package.test.mjs`。`lib/main.js` 与 `LICENSE` 未改。
- **端到端（隔离 profile = dsh-base + dsh-web-app + 本包）**：`--dump-config` 无 skipping；启动日志无 did-not-activate；`window.__DSH_BOOT__.entries` 含本包且 inject 全部可解析；Host 路由无 cookie 401、有 cookie GET 405 / 空 POST 400 / `inspect` 200；真实页面：打开一个只读复制的会话后 4 行（2 提问 + 2 AI 回复）都挂上按钮，删除提问、删除 AI 回复、撤回提问（草稿回填、无报错）各一次均界面移除；Host 重启后重新打开，两条删除仍保持隐藏（墓碑已落盘）。
- **剩余风险**：`session.snapshotEvents()` 在 0.4.0 源码中标记为 `@deprecated`（仍可用，官方说明「既有逻辑可暂不迁移」）；客户端依赖 Chat 的 `data-chat-flow*` DOM 标记，这些标记不是公开 API，Chat 重构时可能变。

## 许可

[MIT](./LICENSE)
