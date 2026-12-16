# PowerPoint (pptx) 编辑与检查

先加载 `office` 与 `doc-edit`，使用 `load_workspace_dependencies` 返回的 Python。每次改完保留原件，另存新文件。

## 1. 先读结构

```python
from pptx import Presentation

prs = Presentation("input.pptx")
print("尺寸", prs.slide_width, prs.slide_height, "幻灯片", len(prs.slides))
for i, slide in enumerate(prs.slides, 1):
    print("slide", i, "layout=", slide.slide_layout.name, "hidden=", slide._element.get("show"))
    for sh in slide.shapes:
        kind = sh.shape_type
        text = sh.text_frame.text[:80] if sh.has_text_frame else ""
        print("  ", sh.name, kind, sh.left, sh.top, sh.width, sh.height, repr(text))
        if sh.has_table:
            for row in sh.table.rows:
                print("    row", [c.text[:30] for c in row.cells])
    if slide.has_notes_slide:
        print("  notes:", slide.notes_slide.notes_text_frame.text[:120])
```

先看母版/版式（`prs.slide_layouts`）与占位符用法，尽量在既有版式上编辑。

## 2. 修改文字

- 改文字要落在 paragraph 的 run 内，保留 `run.font`；不要无脑 `text_frame.text = ...` 或 `paragraph.text = ...`，它们会重建并丢格式。
- 新段落：

```python
tf = shape.text_frame
p = tf.add_paragraph()
r = p.add_run()
r.text = "新内容"
r.font.size = Pt(18)
```

- 字号/字体/颜色显式设置，或从同版式的旧 run 复制属性：

```python
from copy import copy
r.font.size = copy(old_run.font.size)
r.font.bold = copy(old_run.font.bold)
r.font.name = copy(old_run.font.name)
r.font.color.rgb = copy(old_run.font.color.rgb) if old_run.font.color and old_run.font.color.type is not None else None
```

- 中文文本要确认渲染后字形正常；如发生字体回退，给 run 设置可用的 CJK 字体并在渲染中验证。
- 项目符号属于段落属性（`p.level` 与版式/母版），不要用“• ”手打；不使用列表时显式确认 level。
- 替换文字后检查 `word_wrap`；不要依赖自动缩放（`auto_size`）保证不溢出。

## 3. 增删内容

- 新幻灯片：优先复用版式 `prs.slides.add_slide(prs.slide_layouts[idx])`，再填 `slide.shapes.title` 与占位符；复制其他幻灯片内容时逐个 shape 克隆（`copy.deepcopy(shape._element)` 到新 slide 的 `shapes._spTree`），并核对图片/关系是否随元素保留。
- 表格：改 `shape.table.cell(r, c).text_frame` 中的 run；新增行 `table.add_row()` 后检查列宽、填充与文字。
- 图表：优先改图表数据对象（python-pptx 支持 `chart.replace_data(...)`）；手工改缓存值风险高。改完必须渲染。
- 图片：`slide.shapes.add_picture("img.png", left, top, width=...)`，只给宽度/高度之一以保持比例；不要拉伸变形。
- 备注：`slide.notes_slide.notes_text_frame.text = "讲稿"`；交付前决定是否保留备注。
- 删除 shape：`shape._element.getparent().remove(shape._element)`；删除占位符后检查版式是否留下空白区。隐藏页用 `slide._element.set("show", "0")`，并确认这是用户意图；`doc_validate` 会统计隐藏页。

## 4. 风险点

- python-pptx **不能测量文本是否溢出文本框**。缩小字号、增加文本框高度、删减文字或改版式后，唯一可靠判断是渲染。
- 主题、母版、SmartArt、OLE、动画、切换、部分图表类型可能无法被 python-pptx 完整保留。发现不支持的复杂对象时，告知用户并尽量缩小编辑范围；不要假装它没变。
- 带宏（.pptm）、数字签名、受保护视图的文件需另行处理，不要在未知风险下覆盖原件。
- 另存新文件；如果需要覆盖原稿，先备份。

## 5. 编辑后检查

1. `doc_validate({path: "output.pptx"})`：要求 `PASS`；`PPTX_EMPTY_SLIDE`、`PPTX_SLIDE_UNREADABLE` 等警告/错误要查明（空白页可能是误删）。
2. `document_render({input: "output.pptx", pages: [...]})`：渲染所有改动过的幻灯片；同时抽查封面、目录页和改动相邻页。逐页看：文本溢出/截断、元素重叠、图片变形、空占位符、字体替换。
3. 如果用户要 PDF：`document_convert({input: "output.pptx", format: "pdf"})` → shell 复制临时文件 → 对最终 PDF 运行 `doc_validate` → `document_render` 抽查。
4. 在交付中列出已看过的幻灯片页码，以及任何未验证/已知差异（LibreOffice 与 PowerPoint 渲染可能不同）。
