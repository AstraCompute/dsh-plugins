# dsh-file-tree · 文件树

给 DeepSeek Harness 加一个「文件树」会话页签，排在顶部页签栏的「轨迹」之后：图形化查看当前会话项目的文件(夹)结构——目录树带大小占比条，并可一键切换为可钻取的矩形图（面积 = 大小）。

A Conversation View tab after 轨迹 that shows the Session's project as a size-bar directory tree or a drill-down treemap.

## 功能

- **目录树**：文件夹优先、名称自然排序；每行显示文件数 / 大小 / 修改时间，并带一条「占父目录大小」的比例条（文件夹橙色、文件蓝色）；图标按文件类型着色（代码 / 标记 / 数据 / 文档 / 图片 / 媒体 / 压缩包 / 二进制）。
- **矩形图**：squarified 布局，色块面积 = 大小，点击文件夹钻取、面包屑返回，点击文件在底部查看详情。
- **搜索**：即时过滤；命中的行高亮，通向命中的文件夹自动展开并变暗，不会把树切散。
- **隐藏文件**开关、**按名称 / 按大小**排序、**重新扫描**；页签切换后视图状态保留。
- 窗口化渲染（只把可见行放进 DOM），大项目也流畅；扫描有上限并在底部提示。

## 安装

设置 → 插件 → 添加插件，填本仓库子目录的地址：

```
github:AstraCompute/dsh-plugins#path:/composer/dsh-file-tree
```

本地开发直接填本目录的绝对路径（软链安装，改代码即时生效）。装完按提示启用，必要时重启一次 Harness，然后**新建会话**（已有会话保持旧的插件版本），顶部页签栏会出现「文件树」。

## 工作方式

- **Host**（`index.js`）：注册精确路由 `POST /dsh-file-tree`（同源、JSON）。会话决定项目目录：路由用 `ctx.sessions` 解析会话的 `cwd`，页面不能指定路径。`lib/walk.js` 做一次有界扫描（条目上限、深度上限、不跟随符号链接、跳过依赖/构建目录、实用子集的 `.gitignore` 规则：名称、锚定路径、`*`/`?`/`**`、`!` 取反），结果缓存几秒。
- **Client**（`client.js`）：在 `conversation.view` 列表 slot 注册 `order: 20` 的页签；矩形图算法 `layoutTreemap`（Bracke squarify）与树扁平化都在客户端完成，并以纯函数导出供单测。

## 配置（插件行 config）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `maxEntries` | 20000 | 一次扫描最多统计的条目数（硬上限 200000），超过即在视图里提示 |
| `maxDepth` | 24 | 向下扫描的目录层数 |
| `showHidden` | false | 视图的初始「显示隐藏文件」状态 |
| `respectGitignore` | true | 是否遵守扫描中遇到的 `.gitignore` |
| `exclude` | node_modules、.git、dist、build、out、.next、.nuxt、.svelte-kit、.turbo、.cache、coverage、__pycache__、.venv、venv、target、.pnpm-store | 任何层级都跳过的目录名 |
| `cacheSeconds` | 5 | 扫描结果复用秒数；「重新扫描」按钮绕过缓存 |

## 不会拖垮 Harness

- `engines.dsh` 声明为 `>=0.4.0-alpha.1 <0.5.0`：DSH 升到不兼容版本时插件管理器会阻止激活，而不是带着不兼容代码启动。
- Host 的 `apply` 永不抛错（没有 `webServer` 时只记一条警告），路由总是以 JSON 应答，文件系统操作只读且有上限。
- Client 的 `apply` 永不抛错（slot 服务缺失或形状不同时跳过注册），视图根节点是错误边界（渲染崩溃只显示一张可重试的错误卡片），所有样式限定在 `.dft-root` 下，不改任何全局布局。

## 变更记录

### 1.0.1 · 2026-12-24

- **根因**：DSH 自动升级到 0.4.0-alpha.1 后，启动器以 `skipping profile bundle "dsh-file-tree": ... incompatible with dsh 0.4.0-alpha.1: requirements {"engines.dsh":"^0.3.0-rc.2"}` 跳过整个 bundle——是**过期声明**，不是代码断点。
- **核对**（对照 `docs/upgrade-guide` v0.3.0-rc.2 → v0.4.0-alpha.1 各节与安装源码）：`conversation.view` 仍是 `kind: list, scope: session` 的槽，`slots.register({ name, id, order, label }, Component)` 选项未变（官方 `dsh-client-ui-trajectory` 仍以 `id: trajectory, order: 10` 注册）；Host 侧 `ctx.sessions.get(id)?.header?.cwd`、`ctx.sessions.list()`、`ctx.inject(["webServer"], cb)`、`webServer.register({ kind: "exact", path, handler })` 均存在且签名未变；`dsh.client` 的 `platform / inject / immediately` 字段仍被接受。本插件不使用已移除的 `/client/directories` 入口（目录由 Host 路由从 Session 头解析），也不读取 `Workspace.path`，因此 v0.3.0-rc.4 `session-directory-readers` 与 v0.4.0-alpha.1 `workspace-environment` 两条指引无需改动代码。
- **改动**：`engines.dsh` 由 `^0.3.0-rc.2` 改为 `>=0.4.0-alpha.1 <0.5.0`；版本 1.0.0 → 1.0.1（`lib/walk.js` 的 `VERSION` 与 Host/Client 的 `BUILD` 戳同步）；新增一条单测固化 `engines.dsh` 与 `VERSION`/`package.json` 的一致性。无功能变更。
- **备注**：0.4.0 的会话头「轨迹」页签只在开发者工具开启时显示（`dsh-client-ui-conversation` 按 `developerTools.enabled` 过滤 `trajectory`），「文件树」不受影响，页签顺序仍为 `order: 20`（轨迹之后）。

## 开发与验证

```bash
npm test                        # Host + Client 单测（node --test）
node test/browser/harness.mjs   # 构建真实 React + 真实 client.js 的 file:// 页面
layout_audit  "<url>"           # 溢出 / 裁剪 / 对比度
layout_assert "<url>"           # 行、色块、搜索、错误态、启动期 405 重试
```

harness 的 mock 数据不是手写的：用真实的 `lib/walk.js` 扫描本仓库得到。`?view=map` 切到矩形图，`?q=walk` 预填搜索，`?err=NO_PROJECT` 看错误态，`?race=2` 模拟启动期路由未就绪，`?w=520&h=480` 看窄栏。

## License

MIT © RichardDou0607
