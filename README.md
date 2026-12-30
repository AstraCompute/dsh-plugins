# dsh-plugins · DeepSeek Harness 插件工厂

给 DeepSeek Harness（DSH）做的插件合集。每个子目录都是一个**自包含的 DSH bundle**——根目录带 `package.json`（含 `dsh.bundle.patch`）和 `cordis.patch.yml`，不依赖仓库里的其他文件，所以可以从本仓库直接安装。

A collection of plugins for DeepSeek Harness. Every subdirectory is a self-contained DSH bundle that installs straight from this repository.

## 目录

| 分类 | 插件 | 版本 | 做什么 | `engines.dsh` |
| --- | --- | --- | --- | --- |
| `presets/` Agent 预设 | [dsh-developer-mode](presets/dsh-developer-mode) | 0.3.4 | 「开发者模式」：面向所有软件工程任务的 0→8 阶段工程门禁（探索复用 → 开发 → 烟测/回归 → Git → GitHub → 交付）+ `dev-workflow` 技能；v0.3 起同时挂载官方 `dsh-doc` / `dsh-upgrade-plugin` 技能面，覆盖 DSH 插件与组合开发；v0.3.1 移除已退役的 workflow 工具行；v0.3.3 对齐 DSH 0.4.1 内置预设基线（progress-updates / tool-cua / 扁平化子代理行）；v0.3.4 `tool-cua` 行按包是否可解析条件启用，兼容 DSH 0.4.0-rc.x | `>=0.4.0-rc.2 <0.5.0` |
| `presets/` | [dsh-file-edit-mode](presets/dsh-file-edit-mode) | 1.0.4 | 「文件编辑模式」：Word / PPT / Excel / PDF / LaTeX 编辑与交付前验证，自带 `doc_validate` / `latex_build` / `pdf_edit`；v1.0.3 对齐 DSH 0.4.1 内置预设基线（progress-updates / tool-cua）；v1.0.4 `tool-cua` 行条件启用，兼容 DSH 0.4.0-rc.x | `>=0.4.0-rc.2 <0.5.0` |
| `composer/` 输入框与会话界面 | [dsh-screenshot](composer/dsh-screenshot) | 0.2.0 | 输入框「＋」截图：框选后图片直接进输入框（macOS 系统框选 / Windows 整屏 + 裁剪，可隐藏本窗口） | 未声明 |
| `composer/` | [dsh-queue-plus](composer/dsh-queue-plus) | 1.2.4 | 排队消息增强：改图 / 改字 / 拖拽排序 / 暂停继续 / 撤销删除；v1.2.3 改读 DSH 0.4.1 的 `SessionSnapshot.inbox`；v1.2.4 双读数据源（0.4.0-rc.x 用 `useProjection("inbox")` + `pendingSubmissions`，0.4.1 用 `session.inbox.queue`） | `>=0.4.0-rc.2 <0.5.0` |
| `composer/` | [dsh-usage-meter](composer/dsh-usage-meter) | 1.0.2 | 单步最高 tok/s、项目累计 Token、GLM Coding Plan 额度与重置卡、DeepSeek 余额 | `>=0.4.0-rc.1 <0.5.0` |
| `composer/` | [dsh-file-tree](composer/dsh-file-tree) | 1.0.2 | 「文件树」页签（轨迹之后）：带大小占比条的目录树 + 可钻取矩形图，搜索 / 隐藏文件 / 排序 | `>=0.4.0-rc.1 <0.5.0` |
| `composer/` | [dsh-git-graph](composer/dsh-git-graph) | 1.0.2 | 「Git 树」页签（轨迹之后）：SVG 泳道提交图、工作区状态摘要、分支筹码、搜索、提交改动文件 | `>=0.4.0-rc.1 <0.5.0` |
| `composer/` | [dsh-github-explorer](composer/dsh-github-explorer) | 1.2.3 | 左侧栏「GitHub」面板（插件 / 自动化任务之后）：个人与组织仓库、可见性、你的权限角色、协作者、Stars/Forks/Issues、最近推送；令牌存入 DSH 凭据存储。兼任 **DSH GitHub 推送权限管理器**：以仓库为主体选门禁（放行 / 需要允许 / 禁止 / 自定义），另有总开关与默认门禁，Host 在 `git push`、`gh pr` 等写操作前允许 / 询问 / 拒绝并记录；内置 `github` 技能与 `github_permission` 工具 | `>=0.4.0-rc.1 <0.5.0` |
| `teams/` 智能体团队 | [dsh-team-model](teams/dsh-team-model) | 1.0.3 | 「设置 › 团队模型」：团队默认模型、成员类型（explore / build / review / edit）分流与预设、团队规模上限、自动压缩阈值 | `>=0.4.0-rc.1 <0.5.0` |
| `composer/` | [dsh-message-recall-local](composer/dsh-message-recall-local) | 0.3.1-local.2 | 「消息撤回 / 删除」：逐条撤回或删除消息、删此处及之后、重 roll，写入 append-only 墓碑并同步移出模型上下文与界面；基于 @kyle123740/dsh-message-recall 0.3.1（MIT）的本地分支，适配 DSH 0.4.0-rc.1 | `>=0.4.0-rc.1 <0.5.0` |
| `guards/` 守护与回退 | [dsh-default-preset-guard](guards/dsh-default-preset-guard) | 1.0.1 | 「默认预设回退守护」：默认 Agent 预设在 DSH 升级后失效时，新建会话自动改用可用预设（不改写用户选择），并在输入框工具栏提示原因与恢复方式；预设修好后自动恢复 | `>=0.4.0-rc.1 <0.5.0` |


## 安装

打开 DSH **设置 → 插件 → 添加插件**，在「包名或地址」里填下面任意一种地址。两种地址都由 Harness 插件管理器交给 pnpm 解析，不需要先克隆仓库；装完按提示启用，必要时重启一次 Harness。

**方式 A：从 `main` 的子目录安装（跟随主干）**

```
github:AstraCompute/dsh-plugins#path:/presets/dsh-developer-mode
github:AstraCompute/dsh-plugins#path:/presets/dsh-file-edit-mode
github:AstraCompute/dsh-plugins#path:/composer/dsh-screenshot
github:AstraCompute/dsh-plugins#path:/composer/dsh-queue-plus
github:AstraCompute/dsh-plugins#path:/composer/dsh-usage-meter
github:AstraCompute/dsh-plugins#path:/composer/dsh-file-tree
github:AstraCompute/dsh-plugins#path:/composer/dsh-git-graph
github:AstraCompute/dsh-plugins#path:/composer/dsh-github-explorer
github:AstraCompute/dsh-plugins#path:/teams/dsh-team-model
github:AstraCompute/dsh-plugins#path:/composer/dsh-message-recall-local
github:AstraCompute/dsh-plugins#path:/guards/dsh-default-preset-guard
```

**方式 B：按插件分支安装（分支的根目录就是该插件）**

```
github:AstraCompute/dsh-plugins#dsh-developer-mode
github:AstraCompute/dsh-plugins#dsh-file-edit-mode
github:AstraCompute/dsh-plugins#dsh-screenshot
github:AstraCompute/dsh-plugins#dsh-queue-plus
github:AstraCompute/dsh-plugins#dsh-usage-meter
github:AstraCompute/dsh-plugins#dsh-file-tree
github:AstraCompute/dsh-plugins#dsh-git-graph
github:AstraCompute/dsh-plugins#dsh-github-explorer
github:AstraCompute/dsh-plugins#dsh-team-model
github:AstraCompute/dsh-plugins#dsh-message-recall-local
github:AstraCompute/dsh-plugins#dsh-default-preset-guard
```

本地开发：填插件目录的绝对路径（例如 `/path/to/dsh-plugins/teams/dsh-team-model`），Harness 会以软链方式安装，改代码即时生效。

> 安装会改动 profile。让 Agent 代劳时走 `plugin_manager` 的 `install_bundle`，装完核对 `application` 与 `list_plugins` 的行状态。卸载：设置 → 插件 → 移除。
> 通过 git 地址安装时 `engines.dsh` 在下载后判定，不满足当前 DSH 版本会被回滚——这是预期行为，换用版本匹配的插件或 DSH。

## 分支模型

- **`main`** 是唯一的编辑入口：全部插件按分类目录放在这里。
- **每个插件一条同名分支**（`dsh-developer-mode`、`dsh-screenshot`、`dsh-team-model` …）：由 [`scripts/sync-plugin-branches.sh`](scripts/sync-plugin-branches.sh) 用 `git subtree split` 从 `main` 生成，历史里只含该插件、根目录就是插件本身，所以能用方式 B 安装。这些分支是派生产物，**不要直接在上面提交**；改动在 `main` 做完后运行脚本同步。
- **留存分支**（已合入 `main`，不再更新，仅供回溯，勿删）：`fix/usage-meter-compact-calendar-only` 是 macOS 上「2 档只留日历」的原始版本（`63044fd`，基于 `bf9b3c1`）；`fix/usage-meter-compact-win` 是在其之上做 Windows 适配的版本（cherry-pick 该提交 + 2 档脚注单行修复）。`main` 同时包含两者。

## 仓库归属

AstraCompute 组织内的 DSH 插件**只保留本合集这一个仓库**，不重复维护任何插件的独立仓库：安装、更新、Issue 一律以本仓库为准（地址见上文「安装」）。

各插件曾有独立仓库（`developer-mode`、`dsh-screenshot`、`dsh-usage-meter`、`dsh-team-model`），它们不在组织内维护，仅保留在作者个人账号 `RichardDou0607` 下作历史存档，不再更新——请勿从旧地址安装或提 Issue。

> `dsh-layout-guard`（布局守卫）与 `dsh-theme-admech`（主题皮肤）不属于本合集，同样只在个人账号维护。

## 开发与验证

```bash
scripts/verify-all.sh             # 结构校验（bundle 必需文件）+ 逐插件 npm test
scripts/sync-plugin-branches.sh   # main 有改动后，重新生成并推送全部插件分支
```

**Windows**（PowerShell 5.1 及以上；客户端默认执行策略是 Restricted，所以命令里带 `-ExecutionPolicy Bypass`，只作用于这一次进程，不改系统设置）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-all.ps1   # 等价于 verify-all.sh：结构校验 + 逐插件 npm test
```

PATH 上没有 `npm` 时，脚本会改用 DSH 自带的 Node 运行时（`%DSH_HOME%\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`，也从 `DSH_PRIMARY_RUNTIME` 取）直接执行各插件的 `test` 脚本——装了 Desktop 的 Windows 机器不需要另装 Node.js。Windows 上首次 `powershell.exe` 启动加 `Add-Type` 编译要 7–9 秒、内置 Python 冷导入要 3–9 秒（Defender 扫描），所以 `dsh-screenshot` 的 Windows 契约测试和 `dsh-file-edit-mode` 的 Python 探测超时按 Windows 放宽了。

使用 GitHub 加速器（Watt Toolkit / Steam++ 等做 TLS 拦截）的机器上，DSH 宿主里的 Node 不信任加速器的根证书，`dsh-github-explorer` 会报 `fetch failed`、插件管理器的 `github:` 安装也会失败：在仓库根目录运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\export-steamtools-ca.ps1`（只导出加速器根证书并设置用户级 `NODE_EXTRA_CA_CERTS`），然后重启 Harness；详见该插件 README 的排障一节。

`scripts/sync-plugin-branches.sh`、`scripts/verify-all.sh` 以及各插件里的 `.sh` 辅助脚本仍走 bash，需要 Git Bash 或 WSL。Windows 上测试会自动寻找 DSH 自带 runtime 的 Python（`%DSH_HOME%\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe`，也从 `DSH_PRIMARY_RUNTIME` / `DSH_PYTHON` 取）；没有内置 runtime 时设置 `DSH_PYTHON` 指向一个带 `python-docx` / `python-pptx` / `openpyxl` / `pypdf` / `Pillow` 的 Python 即可。`dsh-screenshot` 的 Windows 截图走宿主半份用系统自带 `csc.exe` 编译一次的原生助手（约 1 秒；没有 .NET Framework 编译器时回退系统自带的 Windows PowerShell 5.1，无需另装组件）；「隐藏本窗口」需宿主进程能枚举到自己的顶层窗口。

Windows 上的其他入口：

- `dsh-team-model` 的真实冷启动回路：`npm run test:coldstart:ps`（`test/coldstart.ps1`，等价于 `coldstart.sh`；`DSH=` 指向 `dsh.cmd`）。
- `dsh-file-tree` / `dsh-git-graph` / `dsh-usage-meter` 的浏览器 smoke harness（`node test/browser/harness.mjs`）直接可用：`app.asar` 默认在 `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\` 或 `%ProgramFiles%\...` 下找（`DSH_ASAR=` 覆盖），生成的 `file:///` URL 已按 Windows 规则编码。
- `dsh-screenshot` 的手动挂载：`node scripts\patch-entry.mjs mount|unmount|status`（`mount.sh` 只是它的包装）。
- `dsh-file-edit-mode` 的 TeX/Poppler 工具发现：除 `PATH` 外还会找 MiKTeX / TeX Live / qpdf 的默认安装目录，见该插件 README。

每个插件目录的约定：`package.json`（含 `dsh.bundle.patch`、`engines.dsh`、指向本仓库的 `repository.directory`）、`cordis.patch.yml`、`README.md`、`LICENSE`（MIT）、`icon.svg`、`locale/`，以及自己的测试。两个脚本都按目录扫描，所以新增插件只需在对应分类下新建一个自包含 bundle，无需登记。

## License

MIT © RichardDou0607。各插件目录内的 `LICENSE` 同为 MIT。
