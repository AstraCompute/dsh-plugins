# dsh-file-edit-mode · 文件编辑模式

给 DeepSeek Harness 增加一个名为「文件编辑模式」的 Agent 预设，专门用来**编辑文档并按格式验收**：Word（docx）、PowerPoint（pptx）、Excel（xlsx）、PDF，以及把 LaTeX 编译成 PDF。

它不是“又一个工具包”。预设把「先观察 → 保留原件 → 最小编辑 → 强制验证 → 带证据交付」写成 persona 硬门禁，并配有随包技能 `doc-edit`、确定性结构校验工具 `doc_validate`、能读日志的 LaTeX 构建工具 `latex_build`、以及写入后自动校验的 PDF 页级编辑工具 `pdf_edit`。

## 安装

安装方式（三选一）：

- **从 GitHub 安装（推荐）**：DSH **设置 → 插件 → 添加插件**，「包名或地址」填
  `github:AstraCompute/dsh-plugins#path:/presets/dsh-file-edit-mode`（跟随合集仓库的 `main`），
  或 `github:AstraCompute/dsh-plugins#dsh-file-edit-mode`（按插件分支安装，分支根目录就是本包）；
- 让 Agent 在 Full access / 审批可用时调用 `plugin_manager` 的 `install_bundle`，`target` 传上面任一地址，或本地目录的绝对路径（开发时软链安装）；
- 或在 DSH Web「设置 → 插件」中选择本地插件目录安装。

安装后：

1. `plugin_manager` `list_bundles` 应出现 `dsh-file-edit-mode`；
2. `list_plugins` 中 `preset-file-edit` 行应为 enabled 且无 diagnostic；
3. **新建会话** → 模式选择器 → 选择「文件编辑模式」；
4. 想设为默认：在 Settings 中把新会话默认模式改成「文件编辑模式」；已有会话不会被改变。

要求 DSH `>=0.4.0-rc.2 <0.5.0`（`engines.dsh`；下界原样带预发布后缀）。在 Desktop 打包环境下安装/更新后如行状态未刷新，先重载插件；新会话才会使用新预设 revision。

## 预设组成

单条 preset 声明（Loader 行 `preset-file-edit`，preset id=`file-edit`，顺序 6）挂载：

- **persona**：文档工程师角色 + 原件保护、先观察、按格式编辑、编辑后验证、带证据交付的硬门禁；
- **工作区指令与时间上下文**：`agent-instructions`、`time-context`；
- **文件与执行工具**：`tool-fs`（read/write/edit/apply_patch）、`tool-fs-search`、`tool-bash`/`tool-pwsh`、`tool-jobs`、`tool-todo`、`tool-ask-user`、`present`；
- **文档工具**：`tool-document`（document_render / document_convert / document_recalculate）。配置 `activationSkills: [office, doc-edit]`，加载本包的 `doc-edit` 或官方 `office` 技能即可在上一步之后启用三个文档工具；
- **本包 Host 工具插件**：`dsh-file-edit-mode`（`doc_validate` / `latex_build` / `pdf_edit`）；
- **技能**：`skill-filesystem` + `tool-skill` 挂载 `skills/doc-edit/`（正文 + 6 个按需 references）；
- **planning / compaction 分组**：包含 plan-mode 与上下文压缩（工具结果 pruner 阈值 8192 字符；本包 SKILL 正文约 4,000 字符，留有余量）。

没有包含联网搜索、子代理、定时任务、插件市场/插件管理工具：这是一个聚焦文件编辑与验收的模式。需要联网或委派时可切换到其他模式，或由用户明确要求另行扩展。

## 编辑后的格式检查（核心价值）

persona 与 `doc-edit` 技能要求每次修改后：

1. **结构校验**：`doc_validate` 必须 PASS（无错误）；WARN 要修复或在交付中逐条说明；
2. **视觉检查**：用 `document_render` 实际查看所有改动过的页/幻灯片/工作表区域；模型看不到图片或工具不可用时要明确说明未完成视觉检查；
3. **专项检查**：
   - xlsx 公式：`document_recalculate` → shell 复制为交付文件 → 对最终文件重跑 `doc_validate`（要求未缓存公式 0、错误值 0）；
   - LaTeX：`latex_build` 无错误、无未定义引用/文献；对输出 PDF 再跑 `doc_validate` 并渲染；
   - PDF：`pdf_edit` 写入后自动结构校验；仍需渲染改动页；
   - 任何转换/导出文件都要对最终交付文件再验证，而不是只验源文件。
4. **交付**：用 `present` 提交最终文件，并报告结构结论、看过的页码、剩余警告与限制。

preset 的 persona 是硬约束，但**不是运行时强制拦截**：模型仍可能跳过某些步骤。`doc_validate`、`latex_build` 与 `pdf_edit` 能给出确定性证据，但无法阻止一个不遵守指令的模型。请以最终回复中的证据为准。

## 自定义工具

### `doc_validate`

参数：`path`（相对会话工作目录或绝对路径）、`kind`（`auto` 或 `docx/pptx/xlsx/pdf/tex`）。返回 `ok`、`verdict`（PASS/WARN/FAIL）、`checks`、`issues`、`stats`、`nextSteps`，并明确标注 `visualCheckRequired`。

检查内容：

- **docx/docm/dotx**：ZIP 中央目录与逐条目 CRC/尺寸、XML 良构、`[Content_Types].xml` 覆盖、所有关系目标存在且无孤立关系、`r:*` 引用可解析、主部件及内容类型、正文/段落/表格/节统计、空文档与修订标记；
- **pptx/pptm**：幻灯片列表、关系目标、主部件、空幻灯片、隐藏页、图片/音视频关系、尺寸；
- **xlsx/xlsm**：工作表与关系、主部件、公式数量、未缓存公式、错误值、空表、定义名称中的 `#REF!`；
- **pdf**：`%PDF` 头、页数、加密、`qpdf --check` 结构、`pdffonts` 未嵌入字体、`pdftotext` 文本层（这些外部工具缺失时相应检查会明确标为跳过，不会伪装通过）；
- **tex**：源码预检（编码、`\documentclass`、document 环境、环境配对、花括号配对、建议引擎）；不编译，要求再用 `latex_build`。

限制：这是结构/格式层检查，不判断版面美观，也**不能替代视觉检查**。ZIP/XML 校验在内存中完成，单文件超过 512 MiB（OOXML）或 XML 部件超过 32 MiB 会拒绝/跳过深度解析并给出说明；不支持旧版 `.doc/.ppt/.xls`（提示先用 `document_convert`）。

### `latex_build`

参数：`path`（独立 `.tex`）、`engine`（`auto/xelatex/lualatex/pdflatex/latexmk`）、`output`（可选 `.pdf` 路径）。

行为：

- `auto` 依次参考 `% !TEX program` / `% !TEX TS-program` 魔数注释、`ctex/xeCJK/fontspec/polyglossia/unicode-math`（→ xelatex）、`\directlua/luacode/luatexja`（→ lualatex），否则 pdflatex；
- 使用 `-interaction=nonstopmode -halt-on-error -file-line-error`，按日志/`.aux` 自动运行 `bibtex` 或 `biber`，最多 4 轮 LaTeX 稳定交叉引用（latexmk 引擎由 latexmk 处理多轮）；
- 解析最终日志：错误、未定义引用/文献（升级为错误）、交叉引用不稳定（升级为错误）、缺字、overfull/underfull 盒、普通警告；
- 返回 `verdict`（PASS/WARN/FAIL）、`pdfPath`、`builtPdfPath`、`pages`、`logPath`、`bib`、`errors`、`warnings`、`boxes`、`missingCharacters`、`nextSteps`；
- **失败时 `pdfPath=null`、不复制到 `output`**；编译在 `.tex` 同目录进行，`.aux/.log/.pdf` 会写在源文件旁。需要保留原稿时先复制 `.tex` 及资源到工作目录再编译。

诊断是基于日志文本的规则匹配，可能漏掉宏包自定义消息；overfull/缺字属于 WARN，需按内容影响判断是否修复。

### `pdf_edit`

参数：`operation`（`merge/extract/rotate/encrypt/decrypt/metadata/compress`）、`output`，以及各操作所需参数（`input`/`inputs`、`pages`、`degrees`、`password`、`ownerPassword`、`algorithm`、`metadata`）。

- 基于 Python + pypdf 的辅助脚本 `scripts/pdf_edit.py`（通过 stdin 传 JSON、stdout 返回 JSON）；
- 自动寻找带 pypdf 的 Python：插件配置 `python`、`$DSH_PRIMARY_RUNTIME` / `$DSH_HOME/dsh-runtimes/dsh-primary-runtime` 的内置 Python、`python3`/`python`；
- **`output` 必须不同于所有输入**；拒绝覆盖原件；输出目录会自动创建；
- 写入后自动对输出运行 PDF 结构校验，并在结果中附带精简校验结论；
- `encrypt` 的 `auto` 依次尝试 AES-256 → AES-128 → RC4-128。内置 Python 未带 `cryptography` 时 AES 不可用，会退化为 RC4-128 并在工具结果中明确提示；高敏感场景请勿把 RC4 当强加密；
- `password`/`ownerPassword` 会作为工具参数进入会话日志；结果不会回显密码；
- 不做重排式正文编辑、OCR、真正涂黑或表单填写；这些需回到源文件或另写 pypdf 脚本，技能中有边界说明。

## 随包技能 `doc-edit`

| 文件 | 内容 |
| --- | --- |
| `skills/doc-edit/SKILL.md` | 开工清单、工具速查、按格式规则、验证门禁、交付与降级（约 4,000 字符） |
| `references/docx.md` | 读结构、run 内替换、跨 run 替换助手、CJK `w:eastAsia`、增删内容、修订/宏限制、验证清单 |
| `references/pptx.md` | 读结构、run/段落编辑、增删幻灯片/表格/图片、渲染门禁 |
| `references/xlsx.md` | 读结构、单元格/样式复制、公式重算闭环、错误值、图表与兼容性 |
| `references/pdf.md` | pdf_edit 操作表、加密限制、pypdf 扩展、不可重排正文的边界 |
| `references/latex.md` | 引擎选择、编译/日志解析、常见错误修复、PDF 再验证 |
| `references/qa-checklist.md` | 格式门禁表、逐项清单、交付回复模板、常见“假通过”、已知限制 |

加载技能后，`document_render`/`document_convert`/`document_recalculate` 在下一步可用；同时加载官方 `office` 技能可获得官方基线指导。

## 安全与权限

- 预设中的自定义工具运行在 DSH Host 进程，按会话工作目录解析相对路径，也接受绝对路径；不联网。
- `doc_validate` 只读文件；`latex_build` 会运行本机 TeX 引擎并读写源文件目录；`pdf_edit` 启动本地 Python 并写 `output`。它们不做文件沙箱隔离，受 profile 的 Full access/审批策略约束。
- Office 工具（`document_render` 等）由 DSH 自带的 Office Kit / LibreOffice 提供，本包不替换、不绕过；其不可用时应如实说明而非改用系统 soffice 冒充。
- PDF 密码参数会进入会话日志；不要在工具参数中放入无关的高敏感口令。

## 开发与测试

```bash
node --test test/*.test.mjs
```

测试需要能找到带 `python-docx`/`python-pptx`/`openpyxl`/`pypdf`/`Pillow` 的 Python（优先 `$DSH_HOME/dsh-runtimes/dsh-primary-runtime` 内置环境，可用 `TEST_PYTHON`/`DSH_PYTHON` 覆盖）；LaTeX 测试在缺少 `pdflatex`/`xelatex`/`bibtex`/`latexmk` 时自动跳过。

**Windows**：同一命令在 PowerShell 里运行即可（`node --test test/*.test.mjs`）。内置 Python 的位置按 Windows 布局查找（`%DSH_HOME%\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe`）；TeX/Poppler 工具除了 `PATH`，还会在 MiKTeX 默认安装目录（`%LOCALAPPDATA%\Programs\MiKTeX\miktex\bin\x64`、`%ProgramFiles%\MiKTeX\...`）、TeX Live（`<盘>:\texlive\<年份>\bin\windows` 或 `%USERPROFILE%\texlive\<年份>\bin\windows`，取最新年份）和 `%ProgramFiles%\qpdf\bin` 里找。子进程统一以 UTF-8 与 Python 交换 stdin/stdout（中文 Windows 默认是 GBK，否则 PDF 元数据会乱码）；超时/中止用 `taskkill /T` 结束整棵进程树（`latexmk` 会再拉起 `xelatex`/`bibtex`，只杀直接子进程会让调用永远不返回）。

测试夹具由 `test/fixtures.py` 生成，包含有效 docx/pptx/xlsx/pdf、损坏关系/XML/重复 ZIP 条目、空幻灯片、错误单元格、未重算与已缓存公式、加密/截断 PDF、LaTeX 正常/错误/未定义引用/中文/盒警告/参考文献样例。

## 已做验证

- **单元/集成测试**：`node --test test/*.test.mjs` — 26 个测试全部通过，覆盖 `docx/pptx/xlsx/pdf/tex` 结构校验、`latex_build`（pdflatex、xelatex、latexmk、bibtex、失败不复制 PDF、未定义引用升错、WARN 盒/缺字、biblatex/日志解析）、`pdf_edit`（extract/merge/rotate/encrypt/decrypt/metadata/compress、路径/密码/覆盖保护）与三个工具的注册/路径解析。
- **真实引擎构建**：同一测试套件中实际调用 pdflatex/xelatex/latexmk/bibtex 编译夹具并解析日志；生成的英文与中文 PDF 再由 `doc_validate` 判为 PASS（含字体嵌入与文本层检查）。
- **LibreOffice 往返**：手工用 LibreOffice 重算/重新导出的 xlsx、docx、pptx 均由 `doc_validate` 判为 PASS；未重算的公式工作簿给出 `XLSX_UNCACHED_FORMULAS` 警告，重算后未缓存公式为 0。
- **安装**：在本机 Desktop profile 用 `plugin_manager install_bundle` 安装，返回 `application: "applied"`，profile 依赖已链接到本目录；`plugin_manager list_plugins` 显示 `include:preset-file-edit` 为 enabled/active（同一次安装唯一警告来自既有无关插件 message-recall）。
- **在隔离 DSH 实例中的浏览器验证（0.4.0-alpha.1，2026-12-24）**：用临时 `DSH_HOME` 新建仅含 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + 本 bundle 的 profile，并在 profile patch 中把 `agent-preset-registry` 的 `selectedDefault` 设为 `file-edit`；`dsh --profile t --dump-config` 的 stderr 不再出现 `skipping profile bundle "dsh-file-edit-mode"`，启动日志无 `did not activate`。用 Chromium（`layout_assert`）打开带启动令牌的 URL：模式选择器标签为「文件编辑模式」（页面文本不含裸 id `file-edit`）；展开后 6 个预置中「文件编辑模式（编辑 Word/PPT/Excel/PDF/LaTeX 文档…）」为可选项；点击「新建会话」后无预设/激活错误且输入框可用。同源 `/api` 远程调用：`agentPresets/list` 返回 `file-edit`（name「文件编辑模式」、order 6、isDefault true、无 `broken`），`session/create {agentPreset: file-edit}` 返回 `ok` 且 `agentPreset: "file-edit"`，`agentPresets/composed` 对该会话返回 `file-edit`。另把本包 `apply()` 注册出的 3 个工具定义交给 0.4.0-alpha.1 安装目录内真实的 `@deepseek-ai/dsh-tools` 校验：`assertSupportedJsonSchema`/`assertObjectJsonSchema` 通过，`ToolEntries.register()` 三者均接受并返回 dispose。未在该临时实例中运行模型对话（无凭据）；临时实例已停止并删除。
- **在隔离 DSH 实例中的浏览器验证（0.3.0-rc.2，历史记录）**：用临时 `DSH_HOME` 新建仅含 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + 本 bundle 的 profile，启动 `dsh web --port 0 --no-open`（同版本 `0.3.0-rc.2`），用 Chromium 打开带启动令牌的 URL；新会话模式选择器列出 6 个预置（标准、聊天、PTC、极简、创造、文件编辑），点选「文件编辑模式」后选择器标签变为「文件编辑模式」且没有拒绝提示。随后打开「插件」页，已安装插件列表中显示标题「文件编辑模式」及 locale 中的中文描述。未在该临时实例中运行模型对话；临时实例已停止并删除。
- **脚本路径解析**：按 `cordis.patch.yml` 的表达式从 profile 目录解析 `dsh-file-edit-mode/package.json`，得到本目录的 `skills/`，其中 `doc-edit/SKILL.md` 存在。
- 测试环境：macOS，DSH `0.4.0-alpha.1`（Desktop profile，2026-12-24 起；此前在 `0.3.0-rc.2` 上验证）；xelatex/pdflatex/latexmk/bibtex、pdfinfo/qpdf/pdffonts/pdftotext 均可用。Windows 11（DSH `0.3.0-rc.4`，MiKTeX 提供 xelatex/pdflatex/latexmk/bibtex/pdfinfo/pdffonts/pdftotext，无 qpdf，内置 Python 3.12）上 29 个用例全部通过、0 跳过。

未做的验证：没有在目标 Microsoft Office / WPS 中人工打开产物对比版式；没有用真实模型跑完整对话来确认 persona 始终被遵守、工具在对话中被正确调用；没有在 Linux 上安装测试；图标只做了 SVG 合法性检查，没有逐像素核对 UI 呈现。

## 文件清单

| 文件/目录 | 作用 |
| --- | --- |
| `package.json` | bundle 清单；`dsh.bundle.patch`、`engines.dsh`、`exports`、`files` |
| `cordis.patch.yml` | 插入 `preset-file-edit` 预设声明（persona、工具面、技能目录） |
| `index.js` | Host 工具插件：`doc_validate`、`latex_build`、`pdf_edit` |
| `lib/zip.js` / `lib/xml.js` / `lib/ooxml.js` | 只读 ZIP 校验（CRC、ZIP64）、XML 解析、OOXML 结构与格式检查 |
| `lib/pdf.js` / `lib/latex.js` / `lib/tex.js` / `lib/validate.js` | PDF 检查、LaTeX 构建与日志解析、TeX 预检、统一入口 |
| `lib/exec.js` | 无 shell 子进程执行与 PATH 补充 |
| `scripts/pdf_edit.py` | pypdf 页级编辑脚本 |
| `skills/doc-edit/**` | 技能正文与 references |
| `locale/zh.json`、`locale/en.json` | 插件管理展示标题与描述 |
| `icon.svg` | 原创 64×64 图标（文档 + 勾选） |
| `test/**` | 夹具生成、Node 测试 |
| `README.md`、`LICENSE` | 详情页文档与 MIT 许可 |

## 已知限制

- **只影响新建会话**；已有会话及其子会话保持创建时的预设 revision。
- **视觉检查依赖模型读图能力**：`document_render` 需要模型路由支持图片输入；不支持时会报 `MODEL_DOES_NOT_SUPPORT_IMAGES`，此模式要求如实报告未完成，而不是假装看过。
- **LibreOffice 与原版 Office 渲染差异**：分页、字体替换、复杂图表/动画/SmartArt 等可能不同；本机未安装目标软件时无法保证完全一致。
- **结构校验不是万能的**：无法发现所有内容错误、所有版式问题或未知格式特性；对 XML 部件超过 32 MiB 的大文档会跳过深度解析。
- **PDF 外部检查依赖 Poppler/qpdf**：缺失时结构（qpdf）、字体（pdffonts）与文本层（pdftotext）检查标为跳过，不能视为通过；页数与加密检测在没有 `pdfinfo`/`qpdf` 时退回 `pdf_edit` 同一个内置 Python 的 pypdf——默认 Windows 机器没有 Poppler，这就是 Windows 上的常规路径。外部工具不可用时 `doc_validate` 可能只给出 WARN/PASS 的有限结论，需按 `checks` 中的 skip 说明。
- **PDF 加密强度**：内置 Python 缺少 `cryptography` 时 AES 不可用，退化为 RC4-128；高敏感交付需先升级运行环境或改用其他工具。
- **Office 兼容性**：python-docx/python-pptx/openpyxl 不能完整往返所有高级特性（宏、数字签名、动画、OLE、复杂图表/切片器等）；复杂文件应最小改动、加强渲染检查，或明确告知限制。
- **LaTeX 日志解析是猜模式**：基于日志文本的规则可能漏掉宏包自定义消息；最终以真实编译与渲染为准。
- **无运行时强制拦截**：persona/技能是行为约束，无法阻止模型跳过步骤；请检查最终回复里的实际验证证据。
- **`pdf_edit` 的 Python 发现**：若没有可用的带 pypdf 的 Python，工具会给出明确的失败信息（Windows 上探测超时放宽到 30 秒，冷启动的 Defender 扫描不算失败）；需要按技能说明用 `load_workspace_dependencies` 路径通过 shell（bash；Windows 下为 pwsh）完成同等操作。

## 卸载

- 用 `plugin_manager` 的 `remove_bundle`，`target` 传 `dsh-file-edit-mode`；或在 Web「设置 → 插件」移除本 bundle。
- 移除后模式选择器不再出现「文件编辑模式」；已有会话保持创建时的组合。

## 变更记录

### 1.0.4（2026-12-30）— 兼容 DSH 0.4.0-rc.x（Windows 实机 0.4.0-rc.2 验证）

- 根因：v1.0.3 对齐 0.4.1 基线时加入的 `tool-cua` 行引用 `@deepseek-ai/dsh-tool-cua`，该包 0.4.1 才有（已核对 0.4.0-rc.2 的 app.asar 包索引）；在 0.4.0-rc.x 上整个预设激活时 import 失败，新会话无法创建。
- 修复：`tool-cua` 行加 `disabled: !!js "!ctx.get('pluginPackages')?.packageOf('@deepseek-ai/dsh-tool-cua', baseUrl)"`，包缺失（或 `pluginPackages` 服务不可用）即禁用，disabled 行不会被 Loader import；0.4.1+ 上该包可解析，行为与 v1.0.3 一致。0.4.0-rc.x 上原生提供方仍会为每个 Agent 注册 `cua_run_code`，不损失电脑操作。`progress-updates` 保留（rc.2 已含 `@deepseek-ai/dsh-progress-updates`，rc.2 内置 standard 预设亦有此行）。
- `engines.dsh` 改为 `>=0.4.0-rc.2 <0.5.0`；版本号 `1.0.3` → `1.0.4`。`index.js` 与 `plugins` 列表的其余行**未改动**。
- 测试：`test/package.test.mjs` 新增「v1.0.4 契约：tool-cua 条件启用」断言；engines 范围断言同步。本机（Windows，无 LaTeX/Poppler/qpdf）25 通过、9 个 LaTeX 相关用例按预期 SKIP；`pdf_edit` 与 PDF 校验走 pypdf 回退路径通过。

### 1.0.1（2026-12-24）— 适配 DSH 0.4.0-alpha.1

- 根因：`engines.dsh` 仍声明 `^0.3.0-rc.2`。DSH 2026-12-23 自动升级到 `0.4.0-alpha.1` 后，启动器以 `incompatible with dsh 0.4.0-alpha.1: requirements {"engines.dsh":"^0.3.0-rc.2"}` 为由跳过整个 bundle（`skipping profile bundle "dsh-file-edit-mode"`），预设从名册中消失。
- 修复：`engines.dsh` 改为 `>=0.4.0-alpha.1 <0.5.0`；版本号 `1.0.0` → `1.0.1`。预设的 `plugins` 列表与 `index.js` **未改动**——已按升级指引 `v0.3.0-rc.2` → `v0.3.0-rc.3` → `v0.3.0-rc.4` → `v0.4.0-alpha.1` 逐条对照安装目录源码核实：列表中 19 个包在 0.4.0-alpha.1 均存在，各行 config 键（`persona.prefix`、`agent-instructions.maxBytes`、`tool-fs-search.sampleOverCapGlobResults`、`plan-mode.section`、`tool-result-pruner.{thresholdChars,headChars,tailChars}`、`tool-todo.allowParallelInProgress`、`tool-document.activationSkills`、`skill-filesystem.customSkillDirs`）与内置 standard 预设完全一致；未引用已移除的 workflow/Ralph/`dsh-agent-tool-presentation`，compaction 组未设置已失效的 `compactionRetries`；`ctx.tools.register` 的 `ToolDefinition`（`output.{schema,render}`、`timeoutMs`、`isConcurrencySafe`、`execute(args, exec)`）与 `workingDirectory.ensure(agent, signal)` 签名未变。
- 测试：新增 `test/package.test.mjs`（bundle 文件存在性、`engines.dsh` 范围、patch 不含已移除条目），23 → 26 个测试全部通过。
