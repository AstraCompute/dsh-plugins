# dsh-queue-plus · 排队消息增强

在 DeepSeek Harness Web UI 里增强 **排队消息（QueueDock）**：

- **可以修改排队消息的图片附件**。编辑带图片/文件的排队消息时，附件条里每个附件都有
  「×」可移除，也可以点「添加图片」追加新图片（可多选）；保存后附件与文字一起原子生效，
  原有图片附件不会重新上传。官方 QueueDock 只允许编辑纯文本排队消息
  （含附件的行编辑按钮被禁用，提示「包含非文本内容，暂不支持编辑」）。
  新图片受 DSH 部署的图片限额约束（PNG/JPEG/WebP/GIF，数量/总大小/尺寸），
  被拒绝时不会修改排队消息。
- **可以调整排队顺序**。每行左侧有拖拽把手（按住拖到目标行之前松手），
  同时保留「上移 / 下移」按钮做键盘可达性；顺序改动直接写进 Agent 的持久 Inbox
  （单次 `agent/inbox/spliced` 事件，原子移动）。
- **暂停 / 继续队列**。你按「停止生成」或当前轮报错后，排队消息会被保留并显示
  「队列已暂停（后续消息已保留）」横幅；点「继续」即按原顺序自动发送。
- **删除可撤销**。删除一条排队消息后出现 8 秒撤销条，点「撤销」按原位置恢复。
- 其余行为与官方一致：折叠计数、图片/文件预览、插话发送、发送中占位、
  仅运行中可插话、子代理会话限制等。

> v1.1.0 的排序/暂停/撤销功能设计参考了对 ZCode / ChatGPT(Codex) 队列管理的逆向分析，
> 详见工作区根目录 `ZCODE-CHATGPT-QUEUE-RE.md`；v1.2.0 在此基础上支持图片附件编辑。

## 实现方式（为什么不用改官方包）

| 半边 | 机制 |
| --- | --- |
| Client | 在 `conversation.input.dock` 槽位里注册 **同一个 cell id `queue`**、`priority: -1` 的条目。槽位按 cell 取最低优先级的存活条目，因此本插件在**不改官方包**的前提下替换官方 QueueDock；插件停用/卸载后官方实现自动恢复。队列数据源按 DSH 版本双读（v1.2.4）：0.4.1 用 `session.inbox.queue`（`InboxDisplay`，已由 Session 统一对账本地提交 / Host inbox / 持久历史；v1.2.3 起不再读取已移除的 `pendingSubmissions`）；0.4.0-rc.x 仍用 `useProjection("inbox")` 的 `next-turn` + `state.pendingSubmissions`（与 rc.x 内置 QueueDock 逐行一致）。以 `pendingSubmissions` 是否仍为数组区分两代快照，判定在一次 DSH 构建内恒定。 |
| Host | 插件注册精确 HTTP 路由 `POST /dsh-queue-plus`（actions：`edit` / `move` / `remove` / `undoRemove` / `resume` / `inspect`），通过 Agent 的公开结构性 `Inbox` 接口（`replace` / `splice` / `remove` / `followup`）编辑、移动、暂停与恢复 pending 消息；新图片经 `ctx.attachments.saveImages` 持久化后再一次性替换内容。每次变更都落持久 `agent/inbox/spliced` 事件，与官方排队动作同源。 |

## 安装 / 卸载

- 安装：用 DSH「设置 → 插件」安装本目录（绝对路径），或通过 Plugin Manager RPC 安装。
  安装后刷新一次页面（`Cmd+R`）即可看到新的 QueueDock。
- 卸载/停用：设置 → 插件里停用或移除本插件。排队消息与日志不受影响；
  停用后 QueueDock 立即回到官方实现（官方限制也随之回来）。

## 交互

- **编辑**：点排队消息行的铅笔按钮 → 行内出现输入框；Enter 保存、Shift+Enter 换行、Esc 取消。
  输入框下方是附件条：每个附件带「×」可移除，点「添加图片」可追加图片（PNG/JPEG/WebP/GIF，可多选）。
  保存时文字与附件变更一次性生效；只含附件的消息可以只编辑附件、不填文字。
- **排序**：≥2 条排队消息时，每行左侧出现拖拽把手；拖到目标行上半/下半即插入其前/后。
  同时保留 ↑ / ↓ 按钮（首行不能上移、末行不能下移），Esc 可取消拖拽。
- **暂停/继续**：队列因停止或报错暂停时，面板顶部出现黄色横幅；点「继续」恢复自动发送。
- **撤销删除**：删除后底部出现「已删除一条排队消息｜撤销」，8 秒内有效。
- 排队的消息一旦被 Agent 领取（开始发送），对它的一切操作会收到
  「这条排队消息可能已经开始发送了」并自动从列表消失。

## 安全边界

- 路由只接受 `POST` + `application/json`，并做同源（Origin/Host）校验；
  Host 侧校验 Session 存活、子代理归属与内容非空。
- 路由与官方 API 一样绑定在本机回环地址上；同一台机器上的同用户进程仍可调用它
  （与 DSH 自身其它插件路由相同的信任模型）。
- 不写入新的会话事件类型，不修改历史消息，不新增模型可见内容。

## 开发

- 纯函数单测：`node queue-plus/test/unit.mjs`（15 项）。
- 客户端 bundle 由 Host 在插件 mount 时读入内存：改完 `client.js` 后需在设置里
  停用→启用插件并刷新页面；Host 半边由 Host HMR 热加载或随应用重启生效。
