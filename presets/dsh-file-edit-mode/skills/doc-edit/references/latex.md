# LaTeX → PDF 编译与检查

先加载 `office` 与 `doc-edit`。使用 `latex_build` 编译独立 `.tex`；不要手写假 PDF，也不要只凭“没有报错文本”判断成功。

## 1. 引擎选择

`latex_build` 的 `engine: "auto"` 按以下顺序判断：

1. 源文件顶部的 TeX 魔数注释：`% !TEX program = xelatex`（也可写 `lualatex` / `pdflatex` / `latexmk`，支持 `TS-program`）；
2. 需要 XeTeX 的迹象：`ctex`、`xeCJK`、`fontspec`、`polyglossia`、`unicode-math`；
3. 需要 LuaTeX 的迹象：`\directlua`、`luacode`、`luatexja`；
4. 否则 `pdflatex`。

经验规则：中文文档优先 `ctex` + `xelatex`；包含 Lua 代码用 `lualatex`；纯英文传统文档可用 `pdflatex`。显式传 `engine` 会覆盖自动判断；如果所选引擎未安装，工具会 FAIL 并说明，不会偷偷换引擎。

## 2. 运行 latex_build

- 最小调用：`latex_build({path: "paper/main.tex"})`。默认在 `.tex` 所在目录生成 `main.pdf`、`main.log`、`.aux` 等。
- 指定交付路径：`latex_build({path: "paper/main.tex", output: "dist/paper.pdf"})`。成功/带警告时把 PDF 复制到 `output`；最终校验对 `output` 做。
- 工具会自动：
  - 使用 `-interaction=nonstopmode -halt-on-error -file-line-error` 运行；
  - 根据日志/`.aux` 在需要时调用 `bibtex` 或 `biber`；
  - 反复编译以稳定交叉引用（最多 4 轮 LaTeX；`latexmk` 引擎由 latexmk 自己处理多轮）；
  - 解析最终日志中的错误、未定义引用/文献、缺字、overfull/underfull 盒、交叉引用不稳定。
- 结论：
  - `PASS`：PDF 新鲜生成且日志无问题；
  - `WARN`：PDF 可用，但有警告（overfull/underfull、缺字、普通警告等）——影响版面/内容的必须修复；否则在交付中说明；
  - `FAIL`：错误、未定义引用/文献、交叉引用不稳定、缺引擎/文献工具、没有新 PDF；此时 `pdfPath=null` 且不复制到 `output`。**修复后重新运行，禁止把 `builtPdfPath` 的旧/半成品当交付物。**
- 失败时如果 `output` 路径上原本就有旧 PDF，它不会被删除；不要把那个旧文件当作本次结果。交付前用 `pdfPath`（而非自己猜的路径）并查看 `verdict`。
- “PDF 新鲜生成”由构建时间与文件状态核对；如果编译失败但目录里有旧 PDF，会被识别为 stale 而不是成功。

## 3. 源文件写法与常见错误

- 资源路径相对**主 `.tex` 所在目录**；`latex_build` 在该目录运行。`\includegraphics` 的文件名、扩展名与大小写要匹配（macOS/Windows 大小写不敏感，Linux 敏感）。
- 中文字符用 `pdflatex` 可能报 “Unicode character … not set up for use with LaTeX”；换 `ctex`+`xelatex`（或 `fontspec`+`xeCJK`），不要手动删除中文。
- `%` 是注释字符，正文中的百分号写 `\%`；`&`、`_`、`#`、`$` 等特殊字符要转义或用合适环境。
- `Undefined control sequence`：检查拼写、是否缺宏包（如 `\eqref` 需要 `amsmath`，超链接需要 `hyperref`）。不要用 `\def` 临时吞掉错误。
- `Reference ... undefined` / `Citation ... undefined`：检查 `\label`/`\ref`/`\cite` 与 `.bib` 条目、BibTeX/Biber 后端是否匹配（`biblatex` + `backend=biber` 需要 `biber`）。工具会在后续轮次重试；最终仍存在则 FAIL。
- `Rerun` / `Label(s) may have changed` 在最终日志仍存在：交叉引用未稳定。检查循环引用、目录/索引或增加轮次；不要忽略。
- `Overfull \hbox/\vbox`：内容超出页面或盒子。常见于长 URL、宽表格、图片、不可断行公式；用 `url`/`hyperref` 断行、`tabularx`/`longtable`、调整图片宽度或字体。`Underfull` 多数影响小，但仍要查看是否出现异常间距。
- `Missing character: There is no … in font …`：当前字体缺字（常见于中文符号、生僻字、emoji）。换有该字形的字体（如使用 `xeCJK` 配置系统 CJK 字体），或在交付说明中确认该字符无法显示；不要忽略缺字。
- 图片缺失/找不到文件：错误通常为 `File ... not found`。检查路径、扩展名与大小写；不要把图片转成错误路径来绕过。
- 特殊字符/引号：在中文排版中使用 `xeCJK` 的标点设置，检查标点是否变成方框或间距异常。

## 4. 编辑后验证

1. `latex_build` 返回 `PASS` 或 `WARN`；FAIL 时按 `errors` 与 `logPath` 修复后重跑。有 `bib` 失败或未定义引用/文献时不要交付。
2. 对输出的 PDF 运行 `doc_validate({path: "dist/paper.pdf"})`：确认页数、字体嵌入、文本层；处理 `PDF_UNEMBEDDED_FONTS` 等警告。
3. 用 `document_render({input: "dist/paper.pdf", pages: [...]})` 查看至少首页、末页、改动页、图表/表格所在页；检查溢出、断行、空白页、公式编号、目录与页眉页脚。
4. 若用户要 `.tex` 修改而不只是编译：保留原 `.tex`，在副本上修改并重编；注意 `latex_build` 会在源文件旁写入 `.aux/.log/.pdf` 等构建产物，不想污染原件目录时先复制 `.tex` 及资源到工作目录。
5. 最终回复写明：引擎、编译轮数、日志结论（错误/警告/盒/缺字）、PDF 页数与已查看页码。
