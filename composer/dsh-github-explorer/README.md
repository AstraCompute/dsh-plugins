# dsh-github-explorer

在 DeepSeek Harness（DSH）左侧栏「插件」「自动化任务」旁新增 **GitHub** 面板，图形化浏览你能访问的 GitHub 仓库——个人仓库与组织仓库——包括可见性、你拥有的权限角色、协作者、Stars / Forks / Issues 与最近推送时间。

> 一个用于 DSH 的插件，用于在侧边栏插件和自动化任务旁边浏览你的 GitHub 仓库——个人及组织所属——的可见性、你的权限角色、协作者、星标/复刻/问题以及最近推送。
> 这是一个只读查看器；它不会修改 GitHub 上的任何内容。

## 功能

- **概览统计**：仓库总数、公开 / 私有 / 内部数量、组织数、Stars 与 Forks 合计。
- **所有者视图**：按所有者（个人或每个组织）筛选，带数量与分布条。
- **仓库列表**：名称、描述、可见性徽章（Public / Private / Internal）、你的角色（Admin / Maintain / Write / Triage / Read）、Fork / 模板 / 已归档标记、主要语言、Stars、Forks、Issues、最近推送；支持搜索（名称、描述、语言、主题）、可见性过滤与排序（最近推送 / Stars / 名称）。
- **仓库详情**：你的五项能力（管理员 / 维护 / 写入 / 分诊 / 读取）逐项亮灯；仓库信息（默认分支、许可证、大小、创建时间、最近推送、可一键复制的 HTTPS / SSH 克隆地址、主题）；协作者及其角色（组织团队单独标记）。
- **令牌管理**：在面板里粘贴一次即可。令牌先在 GitHub 上探测再写入 DSH 凭据存储，页面只看到掩码与来源；可随时替换或断开。
- 支持 GitHub Enterprise Server：把 `apiBase` 与 `webBase` 指向你的服务器。

## 使用

1. 在左侧栏点击 **GitHub**。
2. 首次使用会显示「连接 GitHub」：粘贴一个个人访问令牌，点「保存并连接」。
   - classic 令牌：勾选 `repo`（读私有仓库）。
   - fine-grained 令牌：仓库权限 *Metadata: Read-only*。
   - 要查看组织仓库的协作者列表，还需要 `read:org`（classic）或组织 *Members: Read-only*（fine-grained）；协作者列表本身只对拥有写入权限的仓库开放。
   - 也可以不粘贴，直接在启动 DSH 的环境里设置 `GITHUB_TOKEN`（见下方 `tokenRef`）。
3. 列表按 Host 端缓存（默认 60 秒）提供；工具栏「刷新」强制重新拉取，页面打开期间每 5 分钟后台刷新。

## 权限与数据

- 令牌只由本机 Host 持有，仅发送到 GitHub API；浏览器页面通过同源路由 `POST /dsh-github-explorer` 取数据，永不接触令牌。
- 令牌存在 DSH 凭据存储里（引用名默认 `GITHUB_TOKEN`），关闭插件不会删除它；「断开连接」会删除。
- 协作者列表需要该仓库的写入权限：只读或分诊权限的仓库会显示提示而不请求；GitHub 拒绝（例如组织仓库缺 `read:org`）时详情页仍可看，只隐藏协作者。
- 本插件只调用 GitHub 的读取接口：`/user`、`/user/repos`、`/repos/{owner}/{repo}`、`/repos/{owner}/{repo}/collaborators`。

## 配置（`cordis.patch.yml`）

| 字段 | 默认值 | 含义 |
|---|---|---|
| `tokenRef` | `GITHUB_TOKEN` | 凭据引用名（POSIX 标识符）：先查 DSH 凭据存储，再查启动环境 |
| `apiBase` | `https://api.github.com` | GitHub API 源，企业版改为 `https://<主机>/api/v3` |
| `webBase` | `https://github.com` | GitHub 网页源，用于页面链接 |
| `cacheTtlSeconds` | `60` | 概览 / 详情缓存时长 |
| `maxPages` | `10` | 一次列表最多翻几页（每页 100 个），超出会提示截断 |
| `timeoutMs` | `15000` | 单次 GitHub 请求超时 |

## 已知限制

- 仓库列表来自 `/user/repos`：展示的是令牌持有者**能访问**的仓库；组织设置了"私有仓库仅对团队成员可见"时，非成员团队的私有仓库不会出现。
- `open_issues_count` 是 GitHub 的口径，包含开放的 Pull Request。
- 协作者列表最多翻 5 页（500 人），超出会提示；它只列出直接协作者与团队，组织默认权限不单独列出。
- 页面 CSP 为 `default-src 'none'`，因此不加载 GitHub 头像，以首字母圆标代替。
- 插件没有导出配置 schema：`tokenRef`、`apiBase` 等在 `cordis.patch.yml` 里修改（与 gold-oracle 一样保持零依赖启动）。
- 离开 GitHub 面板再回来时，筛选与详情视图会回到初始的列表状态（主面板按需挂载）。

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

## 开发

```
npm test          # node --test test/unit.mjs test/client.mjs
```

- `index.js` Host 半边：配置、凭据解析、缓存、同源 JSON 路由。
- `lib/github.js`：GitHub REST 客户端与视图模型归一化（纯函数、fetch 可注入）。
- `client.js` Client 半边：侧边栏图标、`main` 面板页面、样式与字典（`dgh-` 前缀，仅主题 token）。
- `locale/zh.json`、`locale/en.json`：插件管理器显示的标题与描述；页面字典内嵌在 `client.js`，测试会校验两者键一致。

## 许可证

MIT
