# 交付前验证清单（qa-checklist）

本清单把“编辑完成”与“验证完成”分开。任何一项没做，都要在交付中明确写出；不要把未验证写成通过。

## 1. 格式门禁表

| 最终文件 | 必须通过的结构检查 | 必须做的视觉/数据检查 | 不允许交付的情况 |
| --- | --- | --- | --- |
| docx | `doc_validate` PASS（无错误）；修订警告已确认 | `document_render` 看过所有改动页、表格、图片；检查分页/空白页 | 未渲染改动页；`DOCX_TRACKED_CHANGES` 未确认；xml/关系错误未修 |
| pptx | `doc_validate` PASS；空白/隐藏页符合预期 | 逐页看过改动幻灯片；检查文本溢出、重叠、截断、变形 | 未渲染；只凭坐标判断“放得下” |
| xlsx | `doc_validate` 对**重算后的最终文件** PASS；`uncachedFormulas=0`、`errorCells=0`（或已解释） | `document_render` 看了改动区域与图表；公式与数值核对 | 只验 openpyxl 中间稿；公式未重算；用 pandas 覆盖导致丢表/丢公式 |
| pdf | `doc_validate` PASS；加密/字体/文本层警告已处理或说明 | `document_render` 看了改动页；页序/方向/叠加正确 | 未看改动页；只检查页数；加密未说明算法 |
| tex → pdf | `latex_build` 非 FAIL（PASS/WARN）；无未定义引用/文献；PDF 重新生成 | PDF 再跑 `doc_validate`；渲染首页、末页、改动页；检查盒警告/缺字 | 编译失败仍拿旧 PDF；未定义引用未修；没看 PDF 版面 |
| 转换/导出（如 Office→PDF） | 源文件与产物都通过各自结构检查；临时输出已复制到目标路径 | 产物 PDF 已渲染抽查；分页/字体变化已检查 | 只验源文件；产物仍是临时路径；未检查转换后的版面 |

## 2. 逐项自检

- [ ] 原件仍在；改动只发生在目标副本/输出路径（或已按用户要求备份）。
- [ ] 已用 `load_workspace_dependencies` 的内置 Python，没有擅自装包。
- [ ] 已运行 `doc_validate`，结果为 PASS；所有 FAIL 都已修复后重跑。
- [ ] 所有 WARN 都已处理或在回复里逐条解释。
- [ ] 用 `document_render` 实际查看了改动页；在回复中列出看过的页码/幻灯片/工作表范围。
- [ ] 重新打开最终文件（而不是中间临时文件）进行验证。
- [ ] xlsx：`document_recalculate` → 复制 → 对最终文件再检查；公式有缓存、无意外错误值。
- [ ] LaTeX：`latex_build` 最终日志无错误/未定义引用；PDF 已再校验与渲染。
- [ ] PDF：页级修改后的页数/页序/旋转正确；加密/字体嵌入警告已处理。
- [ ] 已用 `present` 提交最终文件；回复包含输出路径、验证结论、已渲染页码和遗留限制。
- [ ] 已清理自己的临时脚本/中间产物，没有留下误导性的“最终版”。

## 3. 交付回复模板

可根据任务压缩，但不要省略验证证据：

```text
已完成：<一句话说明改了什么>

交付文件：
- <最终路径>（<格式/页数/工作表数>）
- <可选：源文件路径>

验证结果：
- 结构：doc_validate PASS（<页/段/工作表数量>）
- 视觉：document_render 已查看第 <...> 页/幻灯片/<sheet 区域>，未见溢出/重叠/截断
- xlsx：document_recalculate 后重查 PASS，公式 <n> 个均有缓存，错误值 <n> 个
- LaTeX：latex_build PASS/WARN（<引擎>，<轮数>），PDF <n> 页
- 警告/限制：<逐条列出，没有就写“无”>
```

如果任何验证没做，把“视觉”“重算”等行改成“未完成 + 原因”，例如“当前模型不支持读图，未能进行视觉检查”。不要写“应该没问题”。

## 4. 常见假通过（必须避免）

- 只运行 `doc_validate` 就宣称版面正确。结构 PASS 不覆盖渲染。
- 只渲染第 1 页却宣称“全部页面正常”。要列出实际看过的页。
- 只检查 docx 源文件，不检查导出的 PDF；或者把 `document_convert` 的临时文件当最终交付路径。
- xlsx 用 `data_only=True` 文档作为最终文件，公式丢失但没发现；或未重算就交付。
- 看到 LaTeX 进程退出码为 0 就忽略未定义引用、缺字、overfull；或拿上次编译的旧 PDF 冒充新编译。
- PDF 合并后不检查页序；旋转后不检查方向；加密后不确认密码可用与算法。
- 为“变绿”删除内容、跳过检查、放宽阈值、忽略 WARN 或篡改工具输出。
- 工具缺失时不说明，改用系统 soffice/其他转换器冒充 `document_*` 的结果。

## 5. 已知限制（交付时按需说明）

- `doc_validate` 做的是结构/格式层检查（ZIP、XML、关系、内容类型、公式缓存、PDF 外部工具等），不判断设计好坏，也不能发现所有视觉问题。结构 PASS **不等于** 版面通过。
- Office 渲染由 LibreOffice Kit 完成，与 Microsoft Office 在分页、字体替换、SmartArt/图表等方面可能有差异。没有在目标软件中眼验时，要说明。
- 视觉检查依赖 `document_render` 与当前模型支持图像输入；`MODEL_DOES_NOT_SUPPORT_IMAGES` 时必须如实说明未完成。
- PDF 结构检查依赖 `qpdf`/Poppler（`pdfinfo`/`pdffonts`/`pdftotext`）；缺失时对应检查会标记“跳过”，不能当作通过。
- Python 环境没有 `cryptography` 时，PDF AES 加密不可用，`pdf_edit encrypt` 可能退化到 RC4-128 并在结果里说明。高敏感文件不要据此声称强加密。
- LaTeX 日志诊断基于文本模式匹配，可能漏掉宏包自定义消息；最终以用户目标环境为准。首次/少量警告需要人工判断是否影响版面。
- python-docx/python-pptx/openpyxl 不能完整往返所有高级 Office 特性（宏、签名、动画、复杂图表、OLE 等）；复杂文件优先最小改动并加强渲染核对。
