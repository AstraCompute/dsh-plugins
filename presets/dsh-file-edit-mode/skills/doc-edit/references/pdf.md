# PDF 编辑与检查

先加载 `office` 与 `doc-edit`。PDF 的页级操作优先用 `pdf_edit` 工具；它基于内置 Python 的 pypdf，并在写入后自动做结构校验。复杂的表单/批注/叠加需求，用 `load_workspace_dependencies` 返回的 Python 写 pypdf 脚本。

## 1. 先读 PDF

先用 `doc_validate({path: "input.pdf"})` 了解页数、加密、字体嵌入、文本层与结构警告。再用 Python 查看内容：

```python
from pypdf import PdfReader

r = PdfReader("input.pdf")
print("pages", len(r.pages), "encrypted", r.is_encrypted, "meta", dict(r.metadata or {}))
for i, page in enumerate(r.pages[:3]):
    print("page", i + 1, page.mediabox)
    print((page.extract_text() or "")[:500])
```

扫描件或纯图片 PDF 没有文本层（`PDF_NO_TEXT` 警告）。没有 OCR 工具时不能直接改正文；如实说明，或让用户提供源文档/可编辑版本。

## 2. pdf_edit 工具操作

| operation | 必填参数 | 作用 |
| --- | --- | --- |
| `merge` | `inputs`（≥2 个 PDF）、`output` | 按顺序合并 |
| `extract` | `input`、`pages`、`output` | 按页选择生成新 PDF；页序按 `pages` 顺序，可重复页 |
| `rotate` | `input`、`degrees`（90/180/270）、`output`；`pages` 可省略=全部 | 顺时针旋转指定页 |
| `encrypt` | `input`、`password`、`output`；可选 `ownerPassword`、`algorithm` | 密码加密 |
| `decrypt` | `input`、`password`、`output` | 解密到新文件 |
| `metadata` | `input`、`metadata`（title/author/subject/keywords/creator）、`output` | 写入文档信息 |
| `compress` | `input`、`output` | 重新压缩内容流并移除重复对象（体积不一定变小） |

`pages` 从 1 开始，逗号分隔，支持区间：`"1-3,5,8-10"`。**`output` 必须与所有输入不同**；工具拒绝覆盖原件。需要替换原件时，先输出新文件、验证通过，再按你的备份流程替换。

加密注意：

- 内置 Python 没有 `cryptography` 时 AES-256/AES-128 不可用，`algorithm: "auto"` 会退化到 RC4-128，工具输出会明确提示。高敏感文件如需 AES，需要换用带 `cryptography` 的 Python 环境（征得用户同意后安装/切换）再重试；不得把 RC4 当作强加密来宣传。
- `password` 会作为工具参数进入会话日志；不要使用与用户其他账号相同的口令。结果里不会回显密码。
- 加密 PDF 的页数/字体/文本层校验会被跳过（`PDF_ENCRYPTED` 警告）；需要完整校验时先解密到副本再验证。

## 3. 其他 pypdf 操作（用脚本）

`pdf_edit` 不覆盖的场景，可以在工作区写 Python 脚本，用内置解释器执行。保持“读入 → 写新文件 → 验证”的模式，不要原地覆盖输入。可做的事包括：

- 表单字段填写与展平（`PdfReader` / `PdfWriter` 的 form 相关 API）；
- 添加批注、水印或页码（生成叠加页后合并）；
- 拆分/重排/裁剪页面、删除页（通常可组合 `extract` 或 pypdf 完成）；
- 提取图片/文本、设置书签与大纲。

安全底线：

- **PDF 不做重排式正文编辑**。修改正文最可靠的方式是回到源文件（docx/tex/odt）改好再导出 PDF；不要用叠加白块/新文字来伪装“改好了”（原文本仍可被搜索/复制）。
- 真正涂黑（redaction）必须移除底层内容，不能只画黑框；不确定时明确告知用户。
- 不绕过加密或权限控制。

## 4. 编辑后验证

1. 结构：`doc_validate({path: "output.pdf"})` → PASS；检查 `pages`、`PDF_ENCRYPTED`、`PDF_UNEMBEDDED_FONTS`、`PDF_NO_TEXT` 等警告。`pdf_edit` 已自动执行一次结构校验，但你改动/替换文件后仍需重跑。
2. 视觉：`document_render({input: "output.pdf", pages: [...]})` 查看改动页，至少包括首页、末页和改动页。检查页序、旋转方向、裁剪、叠加层是否遮挡、字体是否替换。
3. 特别核对：
   - merge/extract：页数、页序与重复页是否符合预期；
   - rotate：页面方向正确，文字/表格没有被倒置或裁掉；
   - metadata：`doc_validate` 的 stats 或 `document_render`/重新读取确认字段；
   - encrypt/decrypt：用正确密码能打开；错误密码应失败；交付时说明加密算法。
4. 最终回复列出已验证的页码、工具结论与遗留警告/限制。
