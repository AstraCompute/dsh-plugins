# Word (docx) 编辑与检查

先加载 `office` 与 `doc-edit`，再用 `load_workspace_dependencies` 的 `python` 运行下面的脚本。路径用双引号包住，脚本存成工作区临时文件再执行，避免大量内联转义。每次改完保留原件，另存新文件。

## 1. 先读结构

```python
from docx import Document

doc = Document("input.docx")
print("段落", len(doc.paragraphs), "表格", len(doc.tables), "节", len(doc.sections))
for i, p in enumerate(doc.paragraphs[:30]):
    print(i, repr(p.style.name), repr(p.text[:100]))
    for r in p.runs[:5]:
        print("   run", repr(r.text), "bold=", r.bold, "font=", r.font.name)
for ti, table in enumerate(doc.tables):
    print("table", ti, len(table.rows), "x", len(table.columns))
    for row in table.rows[:3]:
        print([cell.text[:30] for cell in row.cells])
for i, section in enumerate(doc.sections):
    print("section", i, "header:", [p.text for p in section.header.paragraphs])
    print("footer:", [p.text for p in section.footer.paragraphs])
```

注意：超链接、文本框、域代码、批注、修订中的文字不一定出现在 `p.text`/`p.runs` 中，必要时检查 XML（`p._element.xml`），但不要在没弄清 OOXML 的情况下手改 XML。

## 2. 修改文字（保住 run 格式）

**不要这样做**：`paragraph.text = "新内容"`、`cell.text = ...`。它们会重建段落内容，丢掉 run 格式（加粗、字号、颜色、字体）。

优先在具体 run 内替换：

```python
for run in paragraph.runs:
    if "旧文本" in run.text:
        run.text = run.text.replace("旧文本", "新文本")
```

文本跨多个 run 时，用下面的辅助函数：匹配范围继承第一个受影响 run 的格式，其余被覆盖 run 清空。它只处理 `paragraph.runs` 直接包含的 run，不覆盖超链接/域/文本框；改完要在渲染里检查。

```python
def replace_text_in_paragraph(p, old, new):
    runs = p.runs
    if not runs:
        return 0
    text = "".join(r.text for r in runs)
    if old not in text:
        return 0
    def positions():
        out = []
        for i, r in enumerate(runs):
            out.extend([i] * len(r.text))
        return out
    pos = positions()
    start = 0
    count = 0
    while True:
        idx = text.find(old, start)
        if idx < 0:
            break
        involved = sorted(set(pos[idx:idx + len(old)]))
        first, last = involved[0], involved[-1]
        first_start = sum(len(runs[j].text) for j in range(first))
        last_start = sum(len(runs[j].text) for j in range(last))
        prefix = runs[first].text[:idx - first_start]
        suffix = runs[last].text[idx + len(old) - last_start:]
        runs[first].text = prefix + new + suffix
        for j in range(first + 1, last + 1):
            runs[j].text = ""
        text = "".join(r.text for r in runs)
        pos = positions()
        start = idx + len(new)
        count += 1
    return count
```

跨 run 替换后格式可能只保留首个 run 的样式；需要更精细的格式控制时，拆成更小的替换或逐 run 处理。

## 3. 中文字体（CJK）

只设置 `run.font.name` 往往只影响西文字体；CJK 文本还要给 `w:rFonts` 设置 `w:eastAsia`：

```python
from docx.oxml.ns import qn

run.font.name = "Arial"  # 西文字体
rPr = run._element.get_or_add_rPr()
rPr.get_or_add_rFonts().set(qn("w:eastAsia"), "宋体")  # 中文字体
```

新插入的 run 不会自动继承你想要的字体；确认样式、字号、加粗与原文一致。若渲染报告字体缺失，优先使用系统已安装字体或嵌入字体；Word 本机与 LibreOffice 渲染可能不同。

## 4. 增删内容

- 新段落：`doc.add_paragraph("文字", style="Heading 1")`；放入指定位置可操作 `p._element.addnext(new_p)`，或用空段落占位再填充。
- 删除段落：移除 XML 元素 `p._element.getparent().remove(p._element)`，不要只把文字设为空；删除后检查是否留下空白页、空表格行或多出的分页。
- 表格：优先改现有单元格里的 run；新增行用 `table.add_row()`；合并/拆分单元格后核对列宽与边框。
- 图片：`doc.add_picture("img.png", width=Inches(4))`；只传 `width` 时高度按比例缩放。检查是否超出页宽/表格单元格。
- 分页与节：`doc.add_page_break()`；修改 `sections` 的页面尺寸/边距时注意页眉页脚继承。
- 列表与编号：复用现有样式/编号定义；不要手打“1. 2.”冒充列表，除非用户明确要普通文本。
- 域、目录（TOC）、交叉引用：python-docx 不会自动刷新；如内容依赖域更新，在交付说明中注明“需在 Word 中更新域”或让用户确认，不要声称已更新。

## 5. 修订、批注与兼容性

- python-docx 不提供接受/拒绝修订的 API；带 `w:ins`/`w:del` 的文档保存后修订仍在。`doc_validate` 会给出 `DOCX_TRACKED_CHANGES` 警告；交付前确认用户要的是“显示修订”还是“接受后终稿”。
- 修改带批注、内容控件、宏（.docm）的文档可能丢失或破坏扩展内容。无法保证保留时，明确告知用户，或让用户提供无宏副本。
- 不要编辑数字签名/加密文档后还声称签名有效；签名会失效，加密文件先解密到副本。
- 保存为**新路径**；用户要求覆盖原文件时先备份。保存失败或中断时不要删除原文件。

## 6. 编辑后检查

1. `doc_validate({path: "output.docx"})`：要求 `PASS`（无错误）；若报 `DOCX_TRACKED_CHANGES`、`DOCX_EMPTY` 等警告，确认是否符合交付目标。
2. `document_render({input: "output.docx", pages: [...]})`：查看所有改动过的页，以及目录、表格跨页处、含图片的页；检查空白页、截断、重叠、字体替换。
3. 需要 PDF 时：`document_convert({input: "output.docx", format: "pdf"})`，把返回的临时文件用 shell `cp` 到目标路径；对最终 PDF 再跑 `doc_validate`，并用 `document_render` 抽查重点页。
4. 报告结构结论与视觉结论；LibreOffice 与 Word 分页可能不同，如无法在 Word 复核，应注明。
