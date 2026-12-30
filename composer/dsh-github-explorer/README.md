# dsh-github-explorer

在 DeepSeek Harness（DSH）左侧栏「插件」「自动化任务」旁新增 **GitHub** 面板，图形化浏览你能访问的 GitHub 仓库——个人仓库与组织仓库——包括可见性、你拥有的权限角色、协作者、Stars / Forks / Issues 与最近推送时间。

> 一个用于 DSH 的插件，用于在侧边栏插件和自动化任务旁边浏览你的 GitHub 仓库——个人及组织所属——的可见性、你的权限角色、协作者、星标/复刻/问题以及最近推送。

自 **1.1** 起，它还是 **DSH 的 GitHub 推送权限管理器**，1.2 起以**仓库为主体**配置：给某个仓库（或整个组织 `owner/*`）选一种门禁——放行 / 需要允许 / 禁止 / 自定义——DSH（Agent）在执行 `git push`、`gh pr merge` 这类 GitHub 写操作之前就按它放行、弹卡询问或拒绝；bundle 同时挂载一个权限感知的 `github` 技能和 `github_permission` 查询工具。浏览部分仍然只读——它自己不会修改 GitHub 上的任何内容。

## 功能

- **概览统计**：仓库总数、公开 / 私有 / 内部数量、组织数、Stars 与 Forks 合计。
- **所有者视图**：按所有者（个人或每个组织）筛选，带数量与分布条。
- **仓库列表**：名称、描述、可见性徽章（Public / Private / Internal）、你的角色（Admin / Maintain / Write / Triage / Read）、Fork / 模板 / 已归档标记、主要语言、Stars、Forks、Issues、最近推送；支持搜索（名称、描述、语言、主题）、可见性过滤与排序（最近推送 / Stars / 名称）。
- **仓库详情**：你的五项能力（管理员 / 维护 / 写入 / 分诊 / 读取）逐项亮灯；仓库信息（默认分支、许可证、大小、创建时间、最近推送、可一键复制的 HTTPS / SSH 克隆地址、主题）；协作者及其角色（组织团队单独标记）；**DSH 推送权限**卡——跟随默认规则，或为此仓库单独设置。
- **令牌管理**：在面板里粘贴一次即可。令牌先在 GitHub 上探测再写入 DSH 凭据存储，页面只看到掩码与来源；可随时替换或断开。
- **推送权限（1.1，1.2 改为仓库为主体的门禁）**：
  - **门禁类型**：每个仓库（或整个组织 `owner/*`）选一种——**放行**（全部允许）、**需要允许**（普通 push 与 PR 写操作询问，其余拒绝）、**禁止**（全部拒绝）、**自定义**（逐项设置 7 类操作：推送分支、推送到受保护分支、强推 / 删远端分支、PR 写操作、合并 PR、发版 / 推标签、仓库管理 / API 写；未设置的继承默认）。在仓库列表行、仓库详情页的「DSH 推送权限」卡、以及「推送权限」页的「仓库门禁」列表里都能直接切换。选「跟随默认规则」只是让该条目不生效（行保留），要删掉条目用「移除」。保存后页面保持原位，卡片内闪现「已保存」。
  - **默认门禁**：未单独设置的仓库按它处理（出厂为「需要允许」），也可一键换成放行 / 禁止或自定义。
  - **总开关**：关闭后门禁不拦截任何命令。
  - **决策记录**：最近 100 次裁决（时间、操作、仓库@分支、命令、允许 / 询问 / 拒绝），可清空。
  - **运行状态**：门禁是否已挂载、`github_permission` 工具是否已注册、`github` 技能是否已挂载。
  - 解析顺序：仓库 → `owner/*` → 默认，逐项取值；拒绝说明会写明命中的门禁。
- **`github` 技能（1.1）**：随 bundle 挂载到全局技能层，教 Agent 在门禁下工作——推送前先查 `github_permission`、`ask` 时等用户在卡片上确认、被拒（`GITHUB_PUSH_POLICY`）后不换写法重试而是请用户给仓库换门禁或手动执行——以及分支 → 提交 → 推送 → PR → CI → 合并的流程、提交规范与安全清单。改写自 MIT 开源的 [Arete-Consortium/ai-skills › github-operations](https://github.com/Arete-Consortium/ai-skills/blob/main/agents/integrations/github-operations/SKILL.md)（署名见 `skills/github/LICENSE-arete.txt`）。
- 支持 GitHub Enterprise Server：把 `apiBase` 与 `webBase` 指向你的服务器。

## 使用

1. 在左侧栏点击 **GitHub**。
2. 首次使用会显示「连接 GitHub」：粘贴一个个人访问令牌，点「保存并连接」。
   - classic 令牌：勾选 `repo`（读私有仓库）。
   - fine-grained 令牌：仓库权限 *Metadata: Read-only*。
   - 要查看组织仓库的协作者列表，还需要 `read:org`（classic）或组织 *Members: Read-only*（fine-grained）；协作者列表本身只对拥有写入权限的仓库开放。
   - 也可以不粘贴，直接在启动 DSH 的环境里设置 `GITHUB_TOKEN`（见下方 `tokenRef`）。
3. 列表按 Host 端缓存（默认 60 秒）提供；工具栏「刷新」强制重新拉取，页面打开期间每 5 分钟后台刷新。
4. 推送权限不需要令牌：在仓库列表或「推送权限」页里给仓库选门禁即可。想免掉某个仓库的询问，把它设为「放行」；想禁止 Agent 碰某个组织，加 `org/*` 设为「禁止」；要精细控制就选「自定义」再逐项调；想暂时恢复默认行为选「跟随默认规则」，不再需要这一行就点「移除」。

## 门禁如何裁决

Host 监听 DSH 的 `tools/pre-execute`，只看 `bash` / `pwsh` 的 `command`（以及 `cua_run_code` 的程序文本）：

1. **解析**：按 shell 语义切分命令（引号、`;`、`&&`、`||`、`|`、换行、`$(…)`），剥掉 `sudo` / `env` /`time` / `command` 前缀，展开 `bash -c "…"` / `eval "…"`，跟踪 `cd` 与 `git -C`；heredoc 正文视为数据不扫描（提交信息、PR 正文里提到 `git push` 不会被误判）。识别 `git push`（refspec、`--force` / `-f` / `--force-with-lease` / `+ref`、`--delete`、`--tags`、`--all` / `--mirror`、`--dry-run`）与 `gh` 子命令（`pr` / `release` / `repo` / `secret` / `variable` / `workflow` / `run` / `label` / `gist` / `ruleset` / `api -X …`，`-R` / `--repo` 指定仓库；未识别的 `gh` 子命令按仓库管理处理）。
2. **定位**：`git push` 与未带 `--repo` 的 `gh` 通过 `git remote get-url` 解析目标仓库（ssh / https / 企业版主机；URL 里的凭据会被丢弃、不落日志），`rev-parse --abbrev-ref HEAD` 取当前分支，远端 `HEAD` 或面板缓存的默认分支判定「受保护分支」。
3. **裁决**：每个操作按仓库的门禁（仓库 → `owner/*` → 默认门禁）得到允许 / 询问 / 拒绝，取最严者。**拒绝**立即返回，命令不执行，错误带 `code: GITHUB_PUSH_POLICY` 与中英双语说明；**询问**先让下游（沙箱、其他门禁）裁决，再弹出 DSH 审批卡片——若该会话的审批策略为 `never`（无法弹卡），转为拒绝并说明原因；**允许**继续下游流程。只读命令（`git status` / `fetch` / `pull`、`git push --dry-run`、`gh pr view` / `checks`）与非 GitHub 远程不记录、不拦截。

`github_permission(operation, repo?, branch?)` 用同一份策略回答「这个操作会被允许、询问还是拒绝」，供 Agent 在执行前自查。

## 权限与数据

- 令牌只由本机 Host 持有，仅发送到 GitHub API；浏览器页面通过同源路由 `POST /dsh-github-explorer` 取数据，永不接触令牌。
- 令牌存在 DSH 凭据存储里（引用名默认 `GITHUB_TOKEN`），关闭插件不会删除它；「断开连接」会删除。
- 协作者列表需要该仓库的写入权限：只读或分诊权限的仓库会显示提示而不请求；GitHub 拒绝（例如组织仓库缺 `read:org`）时详情页仍可看，只隐藏协作者。
- 本插件只调用 GitHub 的读取接口：`/user`、`/user/repos`、`/repos/{owner}/{repo}`、`/repos/{owner}/{repo}/collaborators`。门禁本身不访问 GitHub，只在本机运行 `git` 解析远程与分支（`GIT_TERMINAL_PROMPT=0`，4 秒超时，按仓库缓存 30 秒）。
- 策略与决策记录存放在 `~/.dsh/github-explorer/policy.json`（`DSH_HOME` 下，可在配置里改 `policyFile`）；记录里只有命令文本（截断到 200 字符）、仓库、分支、裁决与会话 id，不含令牌与远程 URL。
- 安装本插件后，每个会话的工具目录会多出 `github_permission`，技能目录会多出 `github`。

## 配置（`cordis.patch.yml`）

| 字段 | 默认值 | 含义 |
|---|---|---|
| `tokenRef` | `GITHUB_TOKEN` | 凭据引用名（POSIX 标识符）：先查 DSH 凭据存储，再查启动环境 |
| `apiBase` | `https://api.github.com` | GitHub API 源，企业版改为 `https://<主机>/api/v3`；其主机也视为 GitHub 远程 |
| `webBase` | `https://github.com` | GitHub 网页源，用于页面链接；其主机也视为 GitHub 远程 |
| `cacheTtlSeconds` | `60` | 概览 / 详情缓存时长 |
| `maxPages` | `10` | 一次列表最多翻几页（每页 100 个），超出会提示截断 |
| `timeoutMs` | `15000` | 单次 GitHub 请求超时 |
| `policyFile` | `github-explorer/policy.json` | 策略与决策记录文件，相对 `DSH_HOME`（默认 `~/.dsh`） |
| `protectedBranches` | `[main, master]` | 「推送到受保护分支」额外匹配的分支名；仓库默认分支无论是否在列表里都受保护 |

## 已知限制

- **门禁是策略护栏，不是安全边界。** 它识别的是命令文本：`bash script.sh` 里间接执行的 `git push`、git 别名、base64 / 拼接出来的命令都不会被识别；刻意的 Agent 可以绕过。它防的是「未经同意就推送」的常规路径，DSH 的沙箱与审批策略仍然各自生效。
- `cua_run_code` 只按字面扫描程序文本（`"git push"`、`"gh pr merge"`），不知道实际执行的子进程。
- `gh issue …` 的写入不在门禁范围内（它不是推送）；`gh auth token` 会把令牌打印到模型上下文，属于另一个话题。
- 门禁只看 bash / pwsh 与 `cua_run_code`；通过 DSH 之外的方式（用户自己的终端）推送不受影响。
- 仓库列表来自 `/user/repos`：展示的是令牌持有者**能访问**的仓库；组织设置了"私有仓库仅对团队成员可见"时，非成员团队的私有仓库不会出现。
- `open_issues_count` 是 GitHub 的口径，包含开放的 Pull Request。
- 协作者列表最多翻 5 页（500 人），超出会提示；它只列出直接协作者与团队，组织默认权限不单独列出。
- 页面 CSP 为 `default-src 'none'`，因此不加载 GitHub 头像，以首字母圆标代替。
- 插件没有导出配置 schema：`tokenRef`、`apiBase` 等在 `cordis.patch.yml` 里修改（与 gold-oracle 一样保持零依赖启动）。
- 离开 GitHub 面板再回来时，筛选与详情视图会回到初始的列表状态（主面板按需挂载）。
- 技能按名注册：若某个 Agent 预设层也挂了名为 `github` 的技能，近层优先。

## 排障：「无法连接 GitHub API：fetch failed」

`fetch failed` 是 Node 内置 fetch 的笼统错误，**不是令牌问题**（令牌无效会是 401）。它只说明 TCP/TLS 层没建立起来。在 Windows 上最常见的来源是**加速器 / 企业网关做 TLS 拦截**：Watt Toolkit（Steam++）、Clash 的 MITM 模式、公司代理会用 hosts 把 GitHub 域名指到 `127.0.0.1`，再用自己的根证书签发 `api.github.com` 的证书。这个根证书装在 **Windows 证书 store** 里，浏览器和 PowerShell 都信，但 **Node 默认只信自带的 Mozilla CA 列表**，于是报 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`。同一个 host 里的 `web_fetch`、插件管理器的 GitHub 下载会一起失败。

诊断（PowerShell）：

```powershell
Select-String "$env:SystemRoot\System32\drivers\etc\hosts" -Pattern 'github'   # 有条目 = 被加速器劫持
node -e "fetch('https://api.github.com/').then(r=>console.log(r.status)).catch(e=>console.log(e.cause?.code))"
# 打印 UNABLE_TO_VERIFY_LEAF_SIGNATURE 即证书问题
```

修复：把拦截者的根证书导出成 PEM，用 `NODE_EXTRA_CA_CERTS` 告诉 Node 信任它（用户级环境变量，重启 DeepSeek Harness 后 Electron → host 原样继承）。仓库自带脚本 `scripts\export-steamtools-ca.ps1`（在仓库根目录运行；只导出匹配的根证书为 PEM 并设置该用户级变量，不碰系统证书 store）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\export-steamtools-ca.ps1
# 其他加速器按 Subject 指定：-SubjectLike '*Clash*'；只导出不设变量：-NoSetx -OutPath <pem>
```

然后完全退出并重新启动 DeepSeek Harness。Watt Toolkit 更新证书后重跑同一命令。只通过插件仓库安装（没克隆仓库）时，把脚本里的三步手动做一遍即可：从 `Cert:\LocalMachine\Root` 导出 Subject 含 `SteamTools` 的证书为 Base64 PEM，再 `setx NODE_EXTRA_CA_CERTS <pem 路径>`。另一条路是用户级 `NODE_OPTIONS=--use-system-ca`（Node ≥ 22.15，随 store 自动轮换），但它对机器上所有 Node 进程生效，旧版 Node 的子进程会因此起不来，一般不推荐。

## 排障：门禁没拦 / 拦错了

- 「推送权限」页顶部的运行状态显示门禁**未挂载**：本 Host 没有事件总线或 `tools` 服务（极简 profile），门禁不生效，其余功能照常。
- 推送被拒但你想放行：看错误里的 `action=level@repo/branch` 与门禁名（如 `protectedPush=deny@acme/platform/main`，门禁「需要允许」），给该仓库（或 `owner/*`）换成「放行」，或选「自定义」只放开那一项。
- 该询问却直接被拒且提示「审批策略为 never」：该会话关闭了审批弹窗；在会话里开启审批，或在策略里把该操作改为允许。
- 同一目录刚改过远程：缓存 30 秒；稍等或在面板里改一次策略后再试。
- 命令里有 `cd x && git push`：按 `cd` 之后的目录解析；`git -C <path> push` 同理。

## 开发

```
npm test          # node --test test/unit.mjs test/policy.mjs test/store.mjs test/gate.mjs test/client.mjs
node test/browser/harness.mjs   # 构建真实 React + 真实 client.js 的 file:// 页面，供 layout_audit / layout_assert
```

- `index.js` Host 半边：配置、凭据解析、缓存、同源 JSON 路由、`tools/pre-execute` 门禁、`github_permission` 工具、技能注册。
- `lib/github.js`：GitHub REST 客户端与视图模型归一化（纯函数、fetch 可注入）。
- `lib/policy.js`：策略模型（门禁预设 `GATES` 与逐项级别）、shell 命令解析（`git push` / `gh` / 程序文本）、裁决（纯函数）。
- `lib/store.js`：策略与决策记录的 JSON 持久化（原子写、防抖 flush）。
- `lib/git-remote.js`：远程 URL 解析与 git 探测（可注入 `execFile`，带缓存）。
- `client.js` Client 半边：侧边栏图标、`main` 面板页面（列表 / 详情 / 推送权限）、样式与字典（`dgh-` 前缀，仅主题 token）。
- `skills/github/`：挂载到全局技能层的 `github` 技能（SKILL.md + references/gh-recipes.md + 上游许可证）。
- `locale/zh.json`、`locale/en.json`：插件管理器显示的标题与描述；页面字典内嵌在 `client.js`，测试会校验两者键一致。

## 变更记录

### 1.2.2（2026-12-24）

- 适配 DSH 0.4.0-alpha.1。根因：`engines.dsh` 仍声明 `^0.3.0-rc.4`，启动器把整个 bundle 判为 `incompatible with dsh 0.4.0-alpha.1` 并跳过（`skipping profile bundle "dsh-github-explorer"`），侧栏 GitHub 面板与推送门禁都不会加载。改为 `>=0.4.0-alpha.1 <0.5.0`。
- 逐条核对 v0.3.0-rc.4 与 v0.4.0-alpha.1 两节升级指引并对照 0.4.0-alpha.1 安装源码：本插件用到的表面均未变更——`tools/pre-execute` waterfall 事件、`PreToolDecision` / `ToolExecution` / `ToolDefinition` 形状、`tools` / `skills` / `webServer` / `credentials` / `workingDirectory` / `approval` 服务名、`ctx.on(..., { prepend: true })`（本就使用 `EventOptions` 对象形式，未使用布尔简写）、Client 的 `main` keyed 槽与 `sidebar.panellist` list 槽、`ctx.locale.register/bind`。不涉及 JobRegistry、子代理、`agentCarrier`、workspace v3 或关联服务键名；未发现变更表面，因此没有代码改动。
- 版本号 1.2.1 → 1.2.2，诊断用 BUILD 戳更新为 `2026-12-24.01`（Host 与 Client 保持一致）。

## 许可证

MIT。`skills/github/` 的技能文本改写自 MIT 许可的 Arete-Consortium/ai-skills，版权归其作者所有。
