# dsh-team-model · 团队模型、类型分流与团队规模

Team model, per-type teammate routing and team size for DeepSeek Harness (DSH) Agent Teams, configured under **Settings › Team model**. Requires DSH `>=0.4.0-rc.1 <0.5.0`; install this directory through **Plugins › Add plugin**, or let an agent run `plugin_manager` `install_bundle`.

给 **智能体团队协作（Agent Teams）** 加四样设置，入口只有一处：**设置 › 团队模型**（侧栏底部的设置面板里多一个导航项；插件页也会列出同一入口）。团队一律按这里的配置走，输入框的模型菜单里不再出现「团队模型」。

| 功能 | 在哪改 | 生效 |
| --- | --- | --- |
| **团队默认模型**（全局兜底） | 设置 › 团队模型 › 团队默认模型 | 对所有会话立即生效 |
| **按主模型配置成员模型**：子代理默认模型 + 子代理「类型」模型 | 设置 › 团队模型 › 按主模型配置成员模型（一次只显示一套，卡头的「主模型」下拉切换 / 新建；团队成员类型卡片里一键加预置类型） | 新启动的成员在第一步之前切到指定模型 |
| **团队规模**（同时运行上限）：全局 + 每套配置可单独设（默认继承，可超过全局） | 设置 › 团队模型 › 团队规模（全局步进器）+ 当前配置卡「成员上限」 | 对所有会话立即生效 |
| **自动上下文压缩百分比**：全局 + 每套配置可单独设（默认继承） | 设置 › 团队模型 › 自动上下文压缩（全局）+ 当前配置卡「压缩百分比」 | 写入 Agent 预设声明，对新会话生效（已打开的会话不变） |
| **「智能体团队」关闭时禁止委派**（默认开） | 设置 › 团队模型 › 它是怎么生效的 › 复选框 | 对所有会话立即生效 |

成员模型的优先级（高 → 低）：**委派时显式指定 › 类型模型 › 该主模型的子代理默认模型 › 团队默认模型 › 跟随主模型**。

**和模型菜单里「使用智能体团队」开关的关系**：DSH 的这个开关只控制共享任务板工具和团队提示，`subagent` / `subagent_fork` 本身在关闭时仍可用。本插件在开关 **关闭** 的会话里不再注入类型提示，并拒绝 `subagent` / `subagent_fork`（主 Agent 会收到「团队已关闭」并自行完成工作），所以开关关掉就是真的没有团队；开关打开后分流照常。想保留 DSH 原生行为（关闭时仍可用普通子代理）就把上面那个复选框去掉。

## 一、入口

### 设置 › 团队模型
打开侧栏底部的 **设置**（⌘,），导航里「智能体预设」之后多出 **「团队模型」**。页面从上到下：

1. **团队默认模型** — 全局兜底：下拉选「跟随主模型」或目录里的模型，选中即保存。
2. **团队规模** — 「全局上限」步进器（− 数字 +），改动即保存；卡片下方显示当前的运行时硬上限。同一主 Agent 下所有层级同时存活的成员总数，主 Agent 不计入。每套主模型配置还可以单独设「成员上限」（见第 4 项）。
3. **自动上下文压缩** — 「全局压缩阈值」下拉（50%–95%），改动即保存：上下文达到模型窗口的这个百分比时自动压缩。
4. **团队成员类型** — 表格：`id` / 名称 / 关键字 / **Agent 预设**（下拉：继承主 Agent，或 ptc / 开发者模式 / 文件编辑模式…），可增删；下方「快速添加预置类型」一键加入 **探索 explore → ptc / 构建 build → 开发者模式 / 审查 review → ptc / 编辑 edit → 文件编辑模式**（自带中英文关键字与预设）。
5. **按主模型配置成员模型**（以主模型为中心，一次只显示一套）— 页面只渲染当前这一套配置卡，卡头的「主模型」下拉就是切换器：列出目录里的模型，**已有配置的标「已配置」**；选一个已配置的 → 切到它那套；选一个没配置的 → 新建一套（全部「跟随 / 继承」）并显示它，保存后生效。卡头还显示「第 N / M 套」和 ✕（删除当前这套，删完显示相邻的一套）。卡内：
   - **子代理默认模型**：该主模型下，未按类型分流的成员使用的模型（留「跟随团队默认模型」= 沿用第 1 项）。
   - **成员上限**：该主模型的成员树里同时存活的成员数（留「跟随全局」= 用第 2 项的全局值）。**可以设得比全局高**：插件把运行时硬上限自动同步为 max(全局, 各套上限)（写进 DSH 自带的 subagent 设置），真正拒绝仍按「本套上限，否则全局」执行。
   - **压缩百分比**：用这个模型的所有 Agent（主 Agent 和跑在它上面的成员）达到该百分比时自动压缩（留「继承全局」= 用第 3 项）。
   - **子代理「类型」模型**：每种类型一行（留「跟随子代理默认」= 沿用上面）。
   **保存 / 放弃** 整体提交（含压缩百分比和配置卡列表本身——所以一套全是「跟随 / 继承」的配置也能保存并恢复），若设置已在别处更新会提示冲突并重新加载。切换配置不算改动（不会点亮「保存」）；保存或放弃后仍停留在当前这套（被放弃的新建配置除外，此时回到第一套）。想把一套配置整个换到另一个主模型上，现在的做法是给新主模型新建一套、填好保存，再删掉旧的那套。
6. **归类与生效** — 编号步骤说明。
7. **最近分流记录** — Host 最近 30 次成员启动的归类结果与原因（最新在上，刷新按钮；重启后清空）。
8. **恢复为插件默认** — 删除已保存的文档，回到 `cordis.patch.yml` 里的 `types` / `rules` / `pairs` / `limits`。被删掉的那一版保留为 `state.json.bak`。

## 二、类型是怎么归类的，分流是怎么生效的

**归类**（按顺序，先命中先赢）：看 **委派描述**（`subagent` 的 `description`）是否命中类型的 **关键字**——英文按词边界（`build` 不会命中 `building`），中文按子串，不分大小写；**类型 id 本身也是关键字**，所以主 Agent 把描述写成「Explore: 找出所有登录入口」就命中 `explore`。配置了类型且 `promptHint: true`（默认）时，会向主 Agent 注册一小段系统提示（列出类型、预设与前几个关键字），教它这样标注；子 Agent 和未配置类型时不出现。

**Agent 预设**：每个类型可指定成员启动时使用的预设（探索 → `ptc`，构建 → 开发者模式 `developer`，审查 → `ptc`，编辑 → 文件编辑模式 `file-edit`）。Host 在成员 **第一步之前** 调用 `agentPresets.select` 切换（DSH 自带的「会话未开始前可换预设」机制），选择写进成员自己的日志，恢复时也按它；留空则继承主 Agent 的预设。预设不存在或被拒绝时只记日志，模型照常分流。

**生效**：主 Agent 调 `subagent` 启动成员时，Host 在该成员 **创建完成、第一步开始之前** 触发 `agent/created`；本插件在这个被 await 的事件里归类 → 应用类型的 Agent 预设 → 取主 Agent **当前** 的模型 → 按「类型模型 › 子代理默认 › 团队默认」选模型 → 用 `llm.isModelInCatalog` 校验 → 调用 `agent.model.select()`（与自带模型选择器相同的持久化机制，写在成员自己的会话日志里）。团队默认模型也由本插件套用，不依赖官方工具层。

**选模型的顺序**（在同一主模型下，高 → 低）：委派时显式指定 › 类型模型 › 该主模型的子代理默认模型 › 团队默认模型 › 跟随主模型。

**不处理**的情况：主 Agent 在委派时显式指定了 `provider`/`model`（官方调动规则屏蔽期间不可能发生，见下）；`subagent_fork` 分叉的成员（共享对话上下文）；恢复（resume）的成员；没有任何一层配置命中的成员；选出的模型不在当前目录中。

**与官方子代理模型调动规则的关系（暂时屏蔽）**：DSH 自带的 `subagent` 工具自己有一条调动链——主 Agent 可显式传 `provider`/`model`（需开启「允许 Agent 为子智能体选择模型」并把路由加入允许列表），否则套用「插件 › 子智能体 › 模型选择 › 子智能体默认模型」（即本页的「团队默认模型」，同一个 `defaultModel` 字段），否则继承主模型。要让本页成为唯一权威，把各 Agent 预设里 `tool-subagent` 行的 `modelSelection` / `modelDiscovery` 改为 `false`（`standard` / `ptc` / `cordis` / `developer` 四个预设有这一行）：官方工具不再暴露模型参数、不再套用默认路由，子代理先继承主模型，再由本插件按上面的顺序改写；「团队默认模型」改由本插件套用。设置页「团队默认模型」卡片会显示当前状态：**已屏蔽**（绿色）或 **仍在生效**（红色，并写明怎么屏蔽）。改回 `true` 并新开会话即恢复官方行为；本插件的分流逻辑不变，只是「委派时显式指定」重新变得可能。

**团队规模**：全局上限存在本插件文档的 `globalLimit` 里（没设过时沿用 DSH 自带的 `subagent.maxActiveSubagents`）；每套配置的上限存在 `limits`。插件把 DSH 自带的 `subagent.maxActiveSubagents` 当作**运行时硬上限**自动维护为 max(全局, 各套上限)（`settings.update`，volatile、不重启），所以某套配置可以超过全局；真正拒绝由插件的同步 `tools.guard` 按「本套上限，否则全局」执行，`subagent_fork` 也计入。副作用：「插件 › 子智能体 › 运行限制」里看到的会是硬上限而不是你设的全局值。

**自动上下文压缩**：全局 = DSH 自带 `compaction-basic.thresholdRatio`（默认 0.9，DSH 0.4.0-alpha.2 起；此前为 0.8）；每套配置 = 该主模型在 `compaction-basic.modelPolicies` 里的条目，按**模型**匹配：用这个模型的任何 Agent（主 Agent 和跑在它上面的成员）都按它压缩。

**它存在哪里、怎么改**：当前组合里 `compaction-basic` 挂在每个 Agent 预设的 `compaction` 隔离组内（顶层 `include:compaction-basic` 行是 inactive 的），在预设挂载时一次性读取配置，所以设置文档改不了它。本插件走 DSH 自带的 `configEditor.edit`——和插件页「配置」同一条路——把阈值写进**每个带 `compaction-basic` 行的 Agent 预设声明**（`standard`、`developer`、`file-edit`…，卡片上会列出），预设里的 `!!js` 表达式原样回写。因为预设重组后只对新会话生效，**已打开的会话保持启动时的阈值**。设置页「自动上下文压缩」卡片显示全局阈值（50%–95%）与写入到哪些预设；每张配置卡的「压缩百分比」按主模型写入 `modelPolicies`（留「继承全局」= 删掉该模型的条目），随卡片的「保存」一起提交。没有任何预设带这一行时，卡片显示「不可用」。

## 三、边界

| 场景 | 团队默认模型 | 子代理默认 / 类型模型（按主模型） |
| --- | --- | --- |
| `subagent`（独立启动的成员） | ✅ 没有更高层配置时使用 | ✅ 新启动的成员在第一步之前切换 |
| `subagent_fork`（分叉出的成员） | ❌ 始终跟随主模型 | ❌ |
| 调用时显式传了 `provider` + `model`（仅官方调动规则未屏蔽时可能） | ❌ 显式选择优先 | ❌ 显式选择优先 |
| 正在运行 / 恢复的成员 | ❌ 保持启动时的模型 | ❌ |
| 主 Agent 自己 | ❌ | ❌ |

- 设置页在任意会话（含没有会话）都能打开；Host 没有提供 `subagent` 设置时，「团队规模」卡片显示不可用。
- 模型列表来自 Host 的实时目录，按提供方分组；目录加载失败时保留上一次的列表并提供「重试」。已保存的模型若不在目录中，会在目录加载完成后归入「已保存但当前不可用」，仍可选回。
- **「已保存但当前不可用」只在目录读取完成、且其中确实没有这个模型时才出现。** 目录还在读取或读取失败时，下拉照常显示已保存的「提供方/模型」，卡片单独说明目录状态（读取中 / 读不到 + 重试 / 某个提供方的列表读取失败及原因），不会把能用的配置说成不可用；目录读取失败会自动重试约 5 秒。类型的「Agent 预设」同理，等预设列表读完才判断。Host 的分流只看 Host 自己的目录，不受这个显示影响。
- 「跟随主模型」= 清除用户层的覆盖值；若某组合在部署层自行设置了 `defaultModel`，清除后会回落到部署值（DSH 自带设置页的同一限制）。

## 四、数据存在哪里

| 数据 | 位置 | 写入通道 |
| --- | --- | --- |
| 团队默认模型（`defaultModel`） | Harness 设置文档，`subagent-model-selection-settings` 条目 | `ctx.configForms`（修订号栅栏） |
| 团队规模全局值 / 每套上限（`globalLimit` / `limits`）、「智能体团队」关闭时禁止委派（`teamModeGate`，旧文档默认 true） | `DSH_HOME/team-model/state.json` | 同源路由；运行时硬上限由 Host 同步到 `subagent.maxActiveSubagents` |
| 自动压缩阈值（`thresholdRatio` / `modelPolicies`） | 各 Agent 预设声明里 `compaction-basic` 行的 config（profile patch） | `configEditor.edit`（随文档 `write` 一起提交） |
| 配置卡列表、类型（含 Agent 预设）、子代理默认、类型模型与每套上限（`leads` / `types` / `pairs` / `rules` / `limits` / `globalLimit`） | `DSH_HOME/team-model/state.json`（原子写入，带 `revision`，写前重读文件做跨进程栅栏） | 同源路由 `POST /dsh-team-model`（受 Host 登录保护） |
| 被覆盖 / 被删除的上一版配置 | `DSH_HOME/team-model/state.json.bak`（每次保存或「恢复为插件默认」之前复制一份） | 自动；仅供手动找回 |

`cordis.patch.yml` 里的 `config.types` / `config.pairs` / `config.rules` / `config.limits` / `config.globalLimit` / `config.teamModeGate` 只在 **没有文档时** 作为默认值生效。

## 安装

本目录就是一个 DSH bundle。**插件 › 添加插件 › 安装本地目录** 选本目录，或由智能体用 `plugin_manager` 的 `install_bundle`。要求 DSH `>=0.4.0-rc.1 <0.5.0`。安装后 **刷新页面**。之后每次启动（包括换机器后的首次启动）设置页都会自动就绪，不需要先去插件页开关一次。

## 文件

```
team-model/
├── package.json        bundle 清单；dsh.client 声明浏览器半侧及其依赖顺序
├── cordis.patch.yml    插入 Loader 行 team-model；注释里是 config 示例
├── index.js            Host 半侧：agent/created 分流、系统提示、同源路由、JSON 文档（只用 node: 模块）
├── client.js           浏览器半侧：设置页
├── locale/zh.json      插件页标题、说明
├── locale/en.json
├── icon.svg            插件页图标（原创，MIT）
├── README.md
└── test/               node --test test/client.mjs test/host.mjs；test/coldstart.sh 冷启动回路
```

### 实现要点

- **一个 slot**：`settings.section`（id `team-model`，`order: 30`，label 为 locale thunk）。不向模型菜单注册任何东西。
- **可见性**：设置页不受门控；团队默认模型那一行在 Host 不服务 `subagent-model-selection-settings` 时显示不可用。
- **一份 store**：`hooks.teamModel` 是 `{getSnapshot, subscribe}` 快照源，渲染层绑成 `useTeamModel`；切片：`form`（团队默认模型）、`limits`（团队规模）、`catalog`、`config`（`types` / `pairs` / `rules`）、`pendingKey`。
- **保存中不丢焦点**：在飞行中的行用 `aria-disabled` + 点击守卫，而不是 `disabled`。
- **只用主题 token**，不引用任何 Harness Client 包，图标内联 SVG，转圈在 `prefers-reduced-motion` 下停用。
- **Host 半侧零依赖**：profile 插件从自身目录解析 bare specifier，所以不用 schemastery；文档由手写校验器把关。
- **启动契约（防止重启后设置页报 HTTP 405）**：Loader 按树形顺序启动各行、不等异步初始化，所以 `apply` 运行时没有任何 Host 服务处于激活状态。Host 半侧因此 **用到服务时才读取**，凡是需要服务的注册（`webServer` 路由、`tools` 上限 guard、`systemPrompt` 类型提示、`settings` 硬上限同步）都放进各自的 `ctx.inject` 作用域：服务激活时执行，服务重启后再执行一遍，注册随作用域一起撤销。缺少某个服务的组合只是少掉对应的那一块，分流照常。浏览器半侧对「路径尚无路由」的 404/405（无 JSON 信封）会自动重试几秒，仍失败时给出可操作的提示而不是裸状态码。

## 测试

```sh
node --test test/client.mjs test/host.mjs   # 52 个用例，几秒
sh test/coldstart.sh                        # 真实冷启动回路，见下
```

52 个用例：**设置页一次只渲染一套配置：卡头下拉切换已配置的主模型（不弄脏「保存」）、选未配置的主模型即新建一套、✕ 删除后显示相邻一套、空态提示、保存 / 放弃后停留在当前这套、离开目录的主模型仍可切回；下拉组件给已配置的键加标记并按需省略占位项**；已保存模型的「不可用」只在目录就绪且确实缺少时才标注，目录读取中 / 失败 / 个别提供方失败各有说明与重试，目录读取失败自动重试，预设下拉同理；每次保存与重置保留上一版为 `state.json.bak`；Host 的类型（含预设 id 校验）/配对/规则/上限校验、关键字边界、分类顺序、选模型决策（显式 › 类型 › 配对）、请求解码、文档存储（原子写入、冲突、跨进程重读、旧文档无配对）、`agent/created` 对各类子 Agent 的处理（含预设切换与切换失败不阻塞分流）、最近记录、每套上限的 guard 与运行时硬上限同步；**冷启动**（用一个按 Cordis 语义写的上下文：`apply` 时没有任何服务激活、之后逐个激活）——路由 / guard / 类型提示 / 硬上限同步各自在自己的服务激活时才注册、服务重启后重新注册且不泄漏、没有 `webServer` 的组合照样分流、读取视图在对应服务激活后才报告运行时上限与压缩可用；浏览器侧的加载器契约、`defaultModel` 解码、目录合并、规则/配对/上限语义、预置类型、阈值解析、`apply` 只注册设置分区、默认模型/全局上限/阈值的写入与失败反馈、路由暂时不存在时自动重试与错误提示、用最小 hooks 运行器渲染设置页；**官方调动规则**：`decideRoute` 的团队默认一步（含官方已套用默认路由时的 `already`、配对仍优先）、`officialRoutingOf` 读取预设分组内与顶层的 `tool-subagent` 行、读取视图携带 `officialRouting`、`agent/created` 在子代理继承主模型后由本插件套用团队默认、设置页显示「已屏蔽 / 仍在生效」、最近记录标注团队默认来源、运行时文档投影该状态。

### 冷启动回路（`test/coldstart.sh`）

单测到不了真正的启动路径，所以另有一条真实回路：脚本用 `mktemp -d` 新建一个一次性 `DSH_HOME`（并显式导出给子进程——**绝不继承环境里的 `DSH_HOME`**，在 Harness 的 shell 里那指向用户真实的 `~/.dsh`），在里面用自带的 web 模板建 profile、把本目录 link 进去，`dsh --no-open --port 0` 冷启动，等它打印入口 URL，用启动令牌换取会话 cookie，然后发送设置页加载时发出的同一个请求 `POST /dsh-team-model {"action":"read"}`。路由返回 `200` + `{"ok":true}` 即通过；`405` 表示路径尚无路由（静态回退在应答——修复前每次冷启动都是这样）。退出时只删除自己刚创建的那个临时目录。需要已安装的 DeepSeek Harness（可用 `DSH=`、`PROFILE=` 覆盖），每次约 5 秒。

## 变更记录

### 1.0.3（2026-12-27）— 适配 DSH 0.4.0-rc.1

- **背景**：DSH 从 0.4.0-alpha.1 升到 0.4.0-rc.1，升级指引 v0.4.0-alpha.1 `compaction-pressure-trigger` 把自带 `compaction-basic` 的默认 `thresholdRatio` 从 0.8 提到 0.9（并改为不再扣除请求输出上限）。本插件两处「自带阈值」镜像常量——Host 的 `COMPACTION_DEFAULT_RATIO` 与浏览器半侧的 `RATIO_DEFAULT`——在预设行未配置时用来显示/回退，仍写着 0.8，会把 DSH 实际 90% 的压缩点报成 80%。
- **改了什么**：两处镜像常量改为 0.9；`engines.dsh` 改为 `>=0.4.0-rc.1 <0.5.0`（下界原样带预发布后缀）；Host 与 Client 的 BUILD 戳同步为 `2026-12-27.16`。
- **逐条核对过的升级指引**（从 0.4.0-alpha.1 读到 v0.4.0-alpha.3 节，并对照 rc.1 源码）：`auxiliary-models`（本插件不碰标题/翻译/时间线请求）、`cordis-associate-colon`（1.0.1 已迁）、`cordis-event-options`（无布尔第三参）、`agent-loop-create`（只用 `agents.get`）、`team-menu-default`（`TeamService.Config` 的 `defaultEnabled` 变为实时引用；本插件不读该解析结果，只经 `configEditor` 写 `tool-subagent` 行）、`subagent-fork-step`（`agent/created` 监听器在 fork 路径上提前返回、不调用 `agentPresets.select`；spawn 路径的 `select` 仍有 try/catch 兜底，且 spawn 不继承父级历史，不受 `agent-preset/locked` 影响）、`transcript-width-variables`（本插件样式挂在设置页，不在消息列内）、`client-commands`（标准 Web 组合已含两行）、`cordis-std-timer`（不注入 `timer`）、`llm-type-map-declarations`（纯 JS，无 `declare module`）——以上均不涉及本插件用到的表面，无需改动。
- **测试**：`test/client.mjs` 的 `ratioPercent(undefined)` 断言改为 90，`test/host.mjs` 的未配置默认阈值断言改为 0.9。

### 1.0.2（2026-12-25）— 统一由本插件调度：暂时屏蔽官方子代理模型调动规则

- **背景**：DSH 0.4.0-alpha.1 新增「辅助模型」（标题 / 时间线 / 翻译 / 自动审查），与子代理无关、与本插件不冲突；真正重叠的是官方 `subagent` 工具自己的调动链——显式 `provider`/`model`（受「允许 Agent 为子智能体选择模型」门控）与「子智能体默认模型」（`defaultModel`，与本页「团队默认模型」是同一个字段）。
- **做法**：profile 里 `standard` / `ptc` / `cordis` / `developer` 四个预设的 `tool-subagent` 行改为 `modelSelection: false`、`modelDiscovery: false`（官方工具不再暴露模型参数、不再套用默认路由；`list_subagent_models` 也不再注册）。Host 的 `decideRoute` 在配对之后新增「团队默认模型」一步，由本插件自己套用；官方路径若仍开着，它套用的默认路由会落在 `declared` 里，与这一步相遇时判为 `already`，两种模式行为一致。Host 新增 `officialRoutingOf`：读取配置编辑器里各预设（含分组）与顶层的 `tool-subagent` 行，报告 `active` / `bypassed` / `none` / `unknown`，随 read / write / reset 响应返回并在 Host 日志打印；设置页「团队默认模型」卡片据此显示绿色「已屏蔽」或红色「仍在生效」（附操作方法）。
- **恢复**：把四行改回 `true`，新开会话即恢复官方调动；本插件不改。
- **验证**：`node --test` **52 / 52**（新增 3 个用例、扩展 3 个既有用例；对 HEAD 代码 6 红）。真实冷启动回路 `sh test/coldstart.sh` PASS。运行中 Host 重载后读取视图报告 `bypassed`（见交付文档）。
- **未验证**：设置页新增状态行的真实浏览器布局（审计浏览器未登录；两行复用既有 `.dtm-footStatus` 样式，无新 CSS）。

### 1.0.1（2026-12-24）— 适配 DSH 0.4.0-alpha.1

- **根因**：`engines.dsh` 仍声明 `^0.3.0-rc.2`，DSH 0.4.0-alpha.1 启动器直接跳过整个 bundle（`dsh: skipping profile bundle "dsh-team-model": ... incompatible with dsh 0.4.0-alpha.1`），设置页因此没有「团队模型」分区。
- **改了什么**：`engines.dsh` 改为 `>=0.4.0-alpha.1 <0.5.0`（下界原样带预发布后缀）；浏览器半侧的 Cordis 关联服务键名按升级指引 v0.4.0-alpha.1 `cordis-associate-colon` 从 `.` 改为 `:`（`inject` 里的 `remote.models` → `remote:models`，`ctx.inject(["remote.agentPresets"])` → `remote:agentPresets`；属性访问 `ctx.remote.models` 不变）；Host 与 Client 的 BUILD 戳同步为 `2026-12-24.14`。
- **逐条核对过的升级指引**（从插件起点 0.3.0-rc.2 读到 v0.4.0-alpha.1 节，并回查 v0.2.1-rc.1 / v0.2.2-rc.1 的 subagent 条目）：`subagent-parent-options`（本插件不导入 `parentAgentOptionsForDelegation`，已按指引用 `parent.model.current()`）、`agent-carrier`、`cordis-event-options`（`ctx.on` 无布尔第三参）、`agent-request-finish-event`（不监听 `agent/request-error`）、`subagent-results`（不使用 `outputSchema`）、`agent-factory-start`（只用 `agents.get`）、`compaction-basic-retain-keys`（只写 `thresholdRatio` / `modelPolicies`，不写 `compactionRetries`）、`workflow-ralph-removal`、`subagent-interrupt-default`、`subagent-control-tools`（本插件不配置 `modelSelectionSettings`，只消费 Host 的 `subagent-model-selection-settings`，该子路径与服务名 `subagentModelSelection` 在 0.4.0-alpha.1 仍存在）——以上均不涉及本插件用到的表面，无需改动。
- **测试**：`test/client.mjs` 的加载器契约断言改为 `remote:models`，并新增断言 `ctx.inject` 以 `remote:agentPresets` 请求可选的预设列表。49 个用例全部通过。

## 许可

MIT
