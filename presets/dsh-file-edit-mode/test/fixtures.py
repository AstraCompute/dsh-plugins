#!/usr/bin/env python3
"""Generate deterministic documents used by the file-edit-mode tests."""
import os
import shutil
import sys
import zipfile

from copy import copy
from docx import Document
from docx.oxml.ns import qn
from docx.shared import Inches
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from PIL import Image
from pptx import Presentation
from pypdf import PdfReader, PdfWriter


def make_valid_docs(out):
    os.makedirs(os.path.join(out, "assets"), exist_ok=True)
    Image.new("RGB", (120, 80), (200, 60, 60)).save(os.path.join(out, "assets", "red.png"))

    doc = Document()
    p = doc.add_paragraph()
    run = p.add_run("Hello ")
    run.bold = True
    run2 = p.add_run("world — 你好，文件编辑模式")
    run2.font.name = "Arial"
    run2._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), "宋体")
    doc.add_heading("Section one", level=1)
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "A"
    table.cell(0, 1).text = "B"
    table.cell(1, 0).text = "1"
    table.cell(1, 1).text = "2"
    doc.add_picture(os.path.join(out, "assets", "red.png"), width=Inches(1.2))
    doc.add_page_break()
    doc.add_paragraph("Second page")
    doc.save(os.path.join(out, "valid.docx"))

    prs = Presentation()
    s1 = prs.slides.add_slide(prs.slide_layouts[0])
    s1.shapes.title.text = "File editing mode"
    s1.placeholders[1].text = "docx · pptx · xlsx · pdf · LaTeX"
    s2 = prs.slides.add_slide(prs.slide_layouts[1])
    s2.shapes.title.text = "验证门禁"
    s2.placeholders[1].text = "结构检查\n渲染检查\n编译日志"
    prs.save(os.path.join(out, "valid.pptx"))

    wb = Workbook()
    ws = wb.active
    ws.title = "Summary"
    ws["A1"] = "Item"
    ws["B1"] = "Qty"
    ws["C1"] = "Price"
    ws["D1"] = "Total"
    ws["A1"].font = Font(bold=True)
    ws["A2"] = "Widget"
    ws["B2"] = 3
    ws["C2"] = 10
    ws["D2"] = "=B2*C2"
    ws["A3"] = "Gadget"
    ws["B3"] = 2
    ws["C3"] = 7.5
    ws["D3"] = "=B3*C3"
    ws["D4"] = "=SUM(D2:D3)"
    ws2 = wb.create_sheet("Data")
    ws2["A1"] = "x"
    ws2["A2"] = 1
    ws2["A3"] = 2
    wb.save(os.path.join(out, "valid.xlsx"))

    writer = PdfWriter()
    writer.add_blank_page(width=595, height=842)
    writer.add_blank_page(width=595, height=842)
    writer.add_metadata({"/Title": "Probe PDF", "/Author": "DSH"})
    with open(os.path.join(out, "valid.pdf"), "wb") as handle:
        writer.write(handle)


def rewrite_zip(src, dst, remove=None, replace=None, duplicate=None):
    remove = set(remove or [])
    replace = replace or {}
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            if item.filename in remove:
                continue
            data = zin.read(item.filename)
            if item.filename in replace:
                data = replace[item.filename](data)
            zout.writestr(item, data)
        if duplicate:
            zout.writestr(zipfile.ZipInfo(duplicate), zin.read(duplicate))


def make_variants(out):
    valid_docx = os.path.join(out, "valid.docx")
    rewrite_zip(valid_docx, os.path.join(out, "broken-rel.docx"), remove=["word/media/image1.png"])
    rewrite_zip(
        valid_docx, os.path.join(out, "broken-xml.docx"),
        replace={"word/document.xml": lambda data: data.replace(b"</w:body>", b"<w:p></w:body>")},
    )
    rewrite_zip(valid_docx, os.path.join(out, "dup-entry.docx"), duplicate="word/document.xml")

    prs = Presentation()
    prs.slides.add_slide(prs.slide_layouts[6])
    prs.save(os.path.join(out, "empty-slide.pptx"))

    wb = Workbook()
    ws = wb.active
    ws.title = "Calc"
    ws["A1"] = "=1/0"
    ws["A2"] = "=SUM(B1:B2)"
    ws["A3"] = "#DIV/0!"
    wb.save(os.path.join(out, "formulas.xlsx"))

    # Simulate a recalculated workbook by replacing empty cached values in the
    # XML with the expected results. D2=30, D3=15, D4=45.
    valid_xlsx = os.path.join(out, "valid.xlsx")
    with zipfile.ZipFile(valid_xlsx) as zin:
        sheet = zin.read("xl/worksheets/sheet1.xml")
        for old, new in [
            (b"<f>B2*C2</f><v></v>", b"<f>B2*C2</f><v>30</v>"),
            (b"<f>B3*C3</f><v></v>", b"<f>B3*C3</f><v>15</v>"),
            (b"<f>SUM(D2:D3)</f><v></v>", b"<f>SUM(D2:D3)</f><v>45</v>"),
        ]:
            sheet = sheet.replace(old, new)
        rewrite_zip(
            valid_xlsx, os.path.join(out, "cached.xlsx"),
            replace={
                "xl/worksheets/sheet1.xml": lambda _data: sheet,
            },
        )

    writer = PdfWriter()
    reader = PdfReader(os.path.join(out, "valid.pdf"))
    for page in reader.pages:
        writer.add_page(page)
    writer.encrypt("secret", algorithm="RC4-128")
    with open(os.path.join(out, "encrypted.pdf"), "wb") as handle:
        writer.write(handle)

    data = open(os.path.join(out, "valid.pdf"), "rb").read()
    with open(os.path.join(out, "truncated.pdf"), "wb") as handle:
        handle.write(data[: len(data) // 2])


def make_tex(out):
    tex_dir = os.path.join(out, "tex")
    os.makedirs(tex_dir, exist_ok=True)
    files = {
        "good.tex": r"""% !TEX program = pdflatex
\documentclass[11pt]{article}
\usepackage[margin=1in]{geometry}
\usepackage{amsmath}
\usepackage{hyperref}
\title{File Editing Validation Probe}
\author{DSH}
\begin{document}
\maketitle
\tableofcontents
\section{Introduction}\label{sec:intro}
This is a test document with a reference to Section~\ref{sec:details}.
\section{Details}\label{sec:details}
Equation~\eqref{eq:sum} is simple.
\begin{equation}\label{eq:sum}
  S = \sum_{i=1}^{n} i = \frac{n(n+1)}{2}.
\end{equation}
\newpage
\section{End}
Fin.
\end{document}
""",
        "cjk.tex": r"""\documentclass[12pt]{ctexart}
\usepackage{geometry}
\geometry{a4paper, margin=2.5cm}
\title{中文排版测试}
\author{文件编辑模式}
\begin{document}
\maketitle
\section{引言}
这是一份中文测试文档，用于检查中文字体、标点与段落排版是否正常。
\begin{itemize}
\item 第一项：结构校验
\item 第二项：渲染检查
\end{itemize}
\end{document}
""",
        "bad.tex": r"""\documentclass{article}
\begin{document}
Hello \undefinedcommand here.
\end{document}
""",
        "undef-ref.tex": r"""\documentclass{article}
\begin{document}
See Section~\ref{sec:nope} and \cite{missing-key}.
\end{document}
""",
        "refs.tex": r"""\documentclass{article}
\begin{document}
\nocite{knuth84}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
""",
        "refs.bib": r"""@book{knuth84,
  author = {Donald E. Knuth},
  title = {The TeXbook},
  year = {1984},
  publisher = {Addison-Wesley}
}
""",
        "warn.tex": r"""\documentclass{article}
\begin{document}
\hbox to 2cm{Overfull content here}\par
\vbox to 1cm{a}\par
中文会触发缺字警告。
\end{document}
""",
        "malformed.tex": r"""\documentclass{article}
\begin{document}
\begin{itemize}
\item missing end
\end{document}
""",
    }
    for name, content in files.items():
        with open(os.path.join(tex_dir, name), "w", encoding="utf-8") as handle:
            handle.write(content)


def main():
    out = os.path.abspath(sys.argv[1])
    os.makedirs(out, exist_ok=True)
    make_valid_docs(out)
    make_variants(out)
    make_tex(out)
    print(out)


if __name__ == "__main__":
    main()
