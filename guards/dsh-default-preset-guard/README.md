# dsh-default-preset-guard · 默认预设回退守护（v1.0.0）

> 当默认 Agent 预设（例如「开发者模式」）在 DSH 升级后失效时，**新建会话自动改用一个可用的预设**，并在输入框下方说明原因与恢复方式；预设修好后自动恢复，不改写用户保存的默认选择。

## 为什么需要它

DSH 把「新会话默认用哪个预设」存在档案里（`agent-preset-registry` 条目的 volatile 字段 `selectedDefault`）。默认预设来自第三方插件时，DSH 升级可能让它的某一行引用已不存在的包。注册表把该预设标记为 broken，之后**每一次**新建会话都在挂载处抛出 `agent-preset/invalid`，界面显示「新建会话失败：agent-preset/invalid: …」；若提供默认预设的插件被整个跳过，则抛 `agent-preset/not-found`。两种情况下用户都无法新建任何会话——这正是 2026-12-24 DSH 升级到 0.4.0-alpha.1 后发生的事（开发者模式引用了 0.3.0-rc.3 起已移除的 workflow 工具）。

## 机制

不修改任何官方包，已对照 DSH 0.4.0-alpha.1 源码。新建会话统一经过 `dsh-api-session-controller` 的 `composeAgent()`：

```ts
const resolvedId = (await presets.resolve(presetId)).id   // 返回值已带 broken 诊断，但宿主不处理
… await presets.mount(agentCtx, resolvedId)               // broken 时在这里抛 agent-preset/invalid
```

Host 半边在注册表实例上包装 `resolve`：

1. 请求的是**默认预设**（或未指定预设）且它 broken / not-found → 返回第一个健康预设的解析结果（优先 `config.fallback`，其次名册顺序）。于是 `mount` 成功，会话以回退预设记录，模式选择器与实际一致。
2. 显式选择的其他预设若 broken，保持宿主原有行为（`scope: "any"` 时也回退）。
3. 用户保存在档案里的 `selectedDefault` **不被改写**。Host 每 `recheckSeconds` 秒重新检查默认预设；修复后包装自然停止介入并记录「已恢复」。
4. cordis 以 traceable 代理分发服务；插件用 `Symbol.for("cordis.original")` 取回真实实例，在其上定义自有属性 `resolve`，所有调用方都能看到；停用时删除该自有属性即恢复原型方法。

## 用户看到什么

默认预设失效期间，输入框工具栏前部（`conversation.input.left` 槽，新建会话的居中大输入框与会话底部的输入条里都会出现）显示一枚警告徽标：

> ⚠ 默认预设「开发者模式」不可用，已改用「标准模式」　×

鼠标悬停可见完整说明：失效原因（注册表给出的诊断，如 `workflow-ptc (@deepseek-ai/dsh-workflow-ptc): never started`）与恢复方式「修复或更新提供该预设的插件后会自动恢复；期间可在模式选择器里手动切换到其他可用模式」。「×」可关闭本次页面内的提示。内置预设按模式选择器的显示名显示（标准模式 / 聊天模式 / 极简模式 / 创造模式 / PTC 模式），自定义预设显示其名册名称。

状态来自 Host 半边的同源只读路由 `GET /dsh-default-preset-guard`（JSON：`active`、`userDefault`、`reason`、`fallback`、`since`、`redirected`、`healthy`…），客户端每 15 秒刷新，两半不会不一致。默认预设健康时什么都不显示。

注意：守护只负责「察觉恢复」；失效预设本身的重新挂载由宿主完成（重启，或桌面版 HMR 在档案重组合时重新加载插件目录）。预设修好后的下一次重检查或重启，徽标即消失、默认预设自动恢复。

## 配置

在档案的 `cordis.patch.yml` 中按行 id `default-preset-guard` 覆盖 `config`：

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `fallback` | `standard` | 优先使用的回退预设 id；它自己不可用时按名册顺序找下一个可用预设 |
| `scope` | `default` | `default`：只对未指定或等于默认预设的请求回退；`any`：任何失效预设都回退 |
| `recheckSeconds` | `30` | 定期重新检查默认预设是否恢复；`0` 关闭 |
| `maxReasonChars` | `240` | 提示中保留的诊断最长字符数 |

## 安装

```
plugin_manager  action: install_bundle   target: <本目录绝对路径>
```

安装后：`list_bundles` 应出现 `dsh-default-preset-guard`（v1.0.0）；`list_plugins` 中 `default-preset-guard` 行为 enabled。本插件无需任何配置即可工作。

## 验证

- `npm test`：17 个用例——决策逻辑（默认/非默认/scope/无健康预设/not-found/无关错误透传）、包装可逆、恢复检测、清单与补丁结构、client.js 语法。
## 验证

- `npm test`：17 个用例——决策逻辑（默认/非默认/scope/无健康预设/not-found/无关错误透传）、包装可逆、恢复检测、清单与补丁结构、client.js 语法。
- 端到端（隔离档案，真实浏览器，DSH 0.4.0-alpha.1）：
  1. 失效默认预设 + **无**守护 → 「新建会话失败：agent-preset/invalid: …」（基线复现）；
  2. 失效默认预设 + 守护 → 新建会话成功、以「标准模式」记录、工具栏出现徽标（tooltip 含原因）；
  3. 夹具修好并重启 → 守护退出（`active: false`、`redirected: 0`）、徽标消失、新会话重新使用默认预设；
  4. 默认预设本来健康 + 守护 → 无徽标、零回退、行为不变。
- 提示是被动告知：它不会替你修复失效的预设——那是对应插件按升级指引迁移的工作。
- 卸载：`plugin_manager  action: remove_bundle   target: dsh-default-preset-guard`。卸载即恢复注册表原方法。
