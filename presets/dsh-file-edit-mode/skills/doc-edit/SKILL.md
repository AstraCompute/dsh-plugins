---
name: doc-edit
description: 文件编辑工作流：创建或修改 Word(docx)、PowerPoint(pptx)、Excel(xlsx)、PDF，或把 LaTeX 编译成 PDF 时加载。包含原稿保护、各格式陷阱、编辑后的 doc_validate/document_render/document_recalculate/latex_build 验证门禁与交付证据要求。
---

# 文件编辑工作流（doc-edit）

目标：先把内容改对，再把格式和版面改对；任何“已完成/格式没问题”的结论都要有工具证据。详细做法按需读取 `references/` 下的文档（路径相对本技能目录）。

## 0. 开工清单

1. 同时加载 `office` 技能（若目录中可用），它给出 Word/PPT/Excel 的官方基线提醒。加载 `doc-edit` 或 `office` 后，`document_render` / `document_convert` / `document_recalculate` 会在下一步可用；若工具缺失，重新加载技能。
2. 调用 `load_workspace_dependencies` 获取内置 Python 与库路径。所有 Python 脚本都用返回的 `python` 绝对路径运行；不要擅自 `pip install` 或依赖碰巧有库的系统 Python。
3. 明确输入、输出路径和是否覆盖原件。默认另存新文件；覆盖前备份。多步任务用 `todo_write` 记录。
4. 先做只读观察，再动手。不要用 `write`/`edit` 直接改 docx/pptx/xlsx/pdf 二进制，也不要用解压后手工改 XML 代替库操作。

## 1. 工具速查

| 工具 | 用途 | 关键约束 |
| --- | --- | --- |
| `doc_validate` | docx/pptx/xlsx/pdf/tex 的结构与格式检查，输出 PASS/WARN/FAIL、checks、issues | 不检查视觉版面；PASS 后仍必须渲染 |
| `latex_build` | 编译 `.tex` 为 PDF，解析错误、未定义引用/文献、缺字、overfull/underfull | 失败时 `pdfPath=null`，不会把旧 PDF 当成功 |
| `pdf_edit` | PDF 页级操作：merge/extract/rotate/encrypt/decrypt/metadata/compress | 不覆盖输入；写完后自动做结构校验 |
| `document_render` | 把 Office/PDF 的页、幻灯片或工作表区域渲染成可看的图片 | 参数是 `input`（不是 path）；xlsx 用 `sheet`+`range` |
| `document_convert` | Office 格式互转/导出 PDF/txt/csv | 返回临时文件，立刻用 shell 复制到目标路径（bash `cp` / pwsh `Copy-Item`） |
| `document_recalculate` | 重算 xls/xlsx/ods 公式 | 返回临时文件，复制后作为最终工作簿再验证 |
| shell（bash；Windows 下是 pwsh，`tool-bash` 被禁用） | 运行 Python 脚本、复制文件、检查 | 所有 Python 用内置解释器；路径加引号，pwsh 里用 `& <python.exe>` 调用 |

旧版 `.doc/.ppt/.xls` 无法用 python-docx/python-pptx/openpyxl 打开，先 `document_convert` 转成新格式。PDF 不能用 `document_convert` 转换；它只做渲染（`document_render`）。

## 2. 编辑前基线

- 先运行一次 `doc_validate` 了解原件健康度；关键原稿再用 `document_render` 看原始版面。
- 用 Python 读清结构：段落/run 样式、节与页眉页脚、幻灯片版式与占位符、工作表/公式/合并区域、PDF 页数与文本层。片段见各格式 reference。
- 只改用户要求修改的内容，保持无关样式、公式、母版、目录、引用与关系部件不变。
- 大范围改样式、删页/表/幻灯片、覆盖原文件等不可逆操作，先向用户说明影响并取得确认。

## 3. 各格式编辑规则

- **Word (docx)**：修改文字要落在 run 内，绝不直接给 `paragraph.text` 赋值（会丢 run 格式与超链接结构）；中文等 CJK 文本同时设置 `w:eastAsia` 字体；保留页眉页脚、样式、编号和图片。更多：`references/docx.md`。
- **PowerPoint (pptx)**：修改后必须渲染所有受影响的幻灯片；python-pptx 无法测量文本是否能放进文本框，不能凭坐标猜。保持主题/母版/占位符结构。更多：`references/pptx.md`。
- **Excel (xlsx)**：保留公式、样式、合并单元格、数据验证与其他工作表；不要用 `pandas.DataFrame` 覆盖写回已有工作簿。公式交付前必须重算。更多：`references/xlsx.md`。
- **PDF**：页级改动用 `pdf_edit`，其余（表单、批注、水印等）用内置 Python 的 pypdf 写脚本。PDF 不做重排式正文编辑；需要改正文时回到 docx/tex 源文件修改再导出。更多：`references/pdf.md`。
- **LaTeX**：保持源文件和图片/`.bib` 路径一致；用 `latex_build` 编译并检查日志。更多：`references/latex.md`。

## 4. 编辑后验证门禁（对每个最终文件都做）

1. **结构检查**：`doc_validate` 必须 PASS（无错误）。WARN 只能接受有理由的警告，并在交付中逐条说明；FAIL 必须修复后重跑。xlsx 交付文件要求 `uncachedFormulas=0` 且没有错误值。
2. **视觉检查**：用 `document_render` 实际查看所有改动过的页/幻灯片/工作表区域，确认没有溢出、重叠、截断、错位、空白页、缺字或意外字体替换。Office/PDF 转换后的目标文件也要看。
3. **格式专项**：
   - docx：确认分页、表格边框、图片比例；有修订标记（`DOCX_TRACKED_CHANGES`）要确认修订显示/接受状态。
   - pptx：逐页看改动幻灯片；文本放不下就缩字号、扩大文本框或删减内容，不靠猜。
   - xlsx：`document_recalculate` → 用 shell 复制临时文件为交付文件 → 对最终文件重跑 `doc_validate`。
   - PDF：合并/抽取/旋转后检查页数、页序与旋转方向；加密/无文本层/字体未嵌入警告要修复或说明。
   - LaTeX：`latex_build` 通过（无错误、无未定义引用/文献）；再对输出 PDF 跑 `doc_validate`，并用 `document_render` 看首页、末页和改动页。影响内容的 overfull/缺字要修复。
4. **转换/导出**：对最终交付文件重跑 `doc_validate`；对导出的 PDF 用 `document_render` 抽查。转换可能改变分页、字体和公式结果，不能只检查源文件。
5. **记录证据**：每项写清工具结论和真实观察（例如“已渲染第 2、5 页并检查”）。不能把“跑过流程”写成“格式正确”。

完整交付前自检清单见 `references/qa-checklist.md`。

## 5. 交付

- 用 `present` 提交最终文件；需要同时交付源文件与导出 PDF 时都提交。
- 最终回复包含：改了什么、输出路径、验证证据（结构校验、渲染的页/幻灯片/工作表、公式重算、LaTeX 编译结果）、剩余警告/限制/未做的验证。
- 未完成的验证必须明说。不要用“应该没问题”“理论上可以”替代证据。
- 删除自己产生的临时文件；不要删除用户文件或未使用的原件。

## 6. 常见降级

- `document_render` 不可用或报 `MODEL_DOES_NOT_SUPPORT_IMAGES`：明确说明当前模型不支持读图，视觉检查未完成；改用结构校验与文本抽取，并建议用户人工渲染查看，不能宣称版面没问题。
- 无 LibreOffice/Office Kit 服务：`document_*` 会报不可用；不要改用系统 soffice 冒充工具结果，按错误提示告知用户或稍后重试。
- LaTeX 缺引擎或文献工具：换已安装引擎，或如实告知需要安装；禁止伪造 PDF。
- `pdf_edit` 找不到带 pypdf 的 Python：按 `load_workspace_dependencies` 返回的 Python 路径，用 shell（bash 或 pwsh）写等效的 pypdf 脚本完成操作，或如实说明限制。
- 加密、扫描件、损坏文件：说明限制（必要时用 `pdf_edit decrypt` 到副本再验），不绕过密码、不修改用户原件。

参考文档：`references/docx.md`、`references/pptx.md`、`references/xlsx.md`、`references/pdf.md`、`references/latex.md`、`references/qa-checklist.md`。
