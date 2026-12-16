# Excel (xlsx) 编辑与检查

先加载 `office` 与 `doc-edit`，使用 `load_workspace_dependencies` 返回的 Python。保留原文件，另存新路径。

## 1. 先读结构

```python
from openpyxl import load_workbook

wb = load_workbook("input.xlsx", data_only=False)
print("sheets:", wb.sheetnames)
for ws in wb.worksheets:
    print(ws.title, ws.max_row, ws.max_column, "state=", ws.sheet_state)
    formulas = 0
    for row in ws.iter_rows():
        for c in row:
            if c.data_type == "f":
                formulas += 1
                if formulas <= 5:
                    print("  formula", c.coordinate, c.value)
    print("  formulas:", formulas, "merged:", len(ws.merged_cells.ranges), "freeze:", ws.freeze_panes)
```

`data_only=True` 读到的是上次计算缓存；openpyxl 保存的公式若没有缓存，`data_only=True` 会得到 `None`。不要用 `data_only=True` 载入后再保存，否则公式可能丢失。不要用 `pandas.DataFrame.to_excel` 覆盖已有工作簿——它会丢掉其他工作表、公式、样式和图表。

## 2. 修改单元格

```python
from copy import copy
from openpyxl import load_workbook

wb = load_workbook("input.xlsx")
ws = wb["Summary"]
ws["D5"] = "=B5*C5"              # 写公式：字符串以 = 开头
ws["A5"] = "New item"
ws["A5"].font = copy(ws["A2"].font)
ws["A5"].fill = copy(ws["A2"].fill)
ws["A5"].number_format = ws["A2"].number_format
ws["B5"] = 3
ws["C5"] = 12.5
wb.save("output.xlsx")
```

- 只改目标单元格；新增行时从同列旧单元格复制 `_style`/字体/填充/数字格式/边框，保持表观一致。
- 列宽、行高、冻结窗格、自动筛选、合并单元格、数据验证、条件格式、工作表保护：改动前后检查是否保留；合并区域只在左上角单元格写值。
- 公式中的表名含空格或特殊字符要用单引号：`='Q1 Data'!A1`；跨表公式改表名时同步更新。
- 日期用 `datetime`/`date` 对象并设置日期数字格式，不要把日期写成普通字符串再声称格式正确。
- 数字格式/百分比/货币不要通过改文本实现；设置 `number_format`。
- 不要循环写整张表造成样式丢失；必要时用 `openpyxl` 直接改单元格，而非重建工作簿。

## 3. 公式、计算值与错误

openpyxl **不会计算公式**；它写出的公式没有缓存结果（通常表现为空的 `<v>`）。约定流程：

1. 保存候选文件 `work.xlsx`。
2. 调用 `document_recalculate({input: "work.xlsx", format: "xlsx"})`，得到临时文件路径 `file`。
3. 立刻用 shell 把临时文件复制到最终交付路径，例如 `cp "<file>" "output.xlsx"`（临时文件会被清理，不要停在这一步之前）。
4. 对 `output.xlsx` 运行 `doc_validate`：必须 `uncachedFormulas=0` 且 `errorCells=0`（除非用户明确接受并在交付说明）。

如果 `document_recalculate` 不可用，如实说明“公式尚未重算”，不要把候选文件当最终稿交付。

常见错误值：`#REF!`、`#DIV/0!`、`#VALUE!`、`#NAME?`、`#NUM!`、`#N/A`、`#NULL!`、`#SPILL!`、`#CALC!`。`doc_validate` 把它们记为错误；`#N/A` 有时是有意为之，若要保留必须在交付说明里解释。定义名称/公式里的 `#REF!` 同样要修。

## 4. 图表、图片与兼容性

- openpyxl 保存会重写工作簿；部分高级对象（切片器、某些图表、外部数据连接、宏）可能无法完整保留。`keep_vba=True` 仅用于保留 VBA 二进制，不等于所有功能都安全往返。
- 改数据后图表不一定会自动更新缓存；如果用户要看图表，保存后必须渲染并检查图表数据与外观。
- 图片/形状锚点可能随行列变化；调整行列尺寸后检查。
- 修改共享工作簿/受保护工作表前先确认权限；不要在未授权情况下绕过密码。

## 5. 编辑后检查

1. `doc_validate({path: "output.xlsx"})` → 必须 PASS；处理未缓存公式、错误值、空表警告。
2. `document_render({input: "output.xlsx", sheet: "Summary", range: "A1:H40"})` 查看改动的区域；必要时渲染其他受影响工作表，检查列宽、换行、数字格式、图表、条件格式。
3. 同时核对公式本身（用 openpyxl 读 `data_type == "f"` 的单元格）与重算后的数值（只读检查可使用 `data_only=True` 的副本，但不要覆盖保存）。
4. 需要 PDF 时：`document_convert({input: "output.xlsx", format: "pdf"})` → shell 复制 → 对 PDF 运行 `doc_validate` → `document_render` 抽查页。
5. 交付中报告工作表数、公式数、重算结果与渲染范围。
