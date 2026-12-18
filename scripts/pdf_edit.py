#!/usr/bin/env python3
"""Page-level PDF editing for the DSH file-edit mode.

The Node tool passes one JSON request on stdin and receives one JSON object on
stdout. Inputs are never overwritten: every operation writes to a distinct
output path. Text reflow editing is intentionally not attempted here; edit the
source document and re-export the PDF instead.
"""
import io
import json
import os
import sys
import traceback


def fail(message):
    raise ValueError(message)


def parse_pages(spec, total):
    if total <= 0:
        fail("PDF has no pages")
    if spec is None or str(spec).strip() == "":
        return list(range(total))
    pages = []
    for raw in str(spec).split(","):
        part = raw.strip()
        if not part:
            continue
        if "-" in part:
            left, right = part.split("-", 1)
            try:
                start = int(left.strip())
                end = int(right.strip())
            except ValueError:
                fail(f"invalid page range: {part!r}")
            if start < 1 or end < 1 or start > end:
                fail(f"invalid page range: {part!r}")
            if end > total:
                fail(f"page range {part!r} exceeds the {total} pages in the document")
            pages.extend(range(start - 1, end))
        else:
            try:
                number = int(part)
            except ValueError:
                fail(f"invalid page number: {part!r}")
            if number < 1 or number > total:
                fail(f"page {number} is outside 1..{total}")
            pages.append(number - 1)
    if not pages:
        fail("page selection is empty")
    return pages


def import_pypdf():
    try:
        from pypdf import PdfReader, PdfWriter
        from pypdf.errors import DependencyError
    except Exception as exc:  # pragma: no cover - depends on interpreter
        fail(f"pypdf is not available in this Python interpreter: {exc}")
    return PdfReader, PdfWriter, DependencyError


def open_reader(path, password=None):
    PdfReader, _, _ = import_pypdf()
    if not os.path.isfile(path):
        fail(f"input PDF not found: {path}")
    reader = PdfReader(path)
    if reader.is_encrypted:
        if not password:
            fail(f"{path} is encrypted; provide password for decrypt or decrypt it first")
        try:
            result = reader.decrypt(password)
        except Exception as exc:
            fail(f"could not decrypt {path}: {exc}")
        if not result:
            fail(f"wrong password for {path}")
    return reader


def copy_metadata(reader, writer):
    try:
        meta = reader.metadata
        if meta:
            cleaned = {}
            for key, value in dict(meta).items():
                if isinstance(key, str) and isinstance(value, str):
                    cleaned[key if key.startswith("/") else "/" + key] = value
            if cleaned:
                writer.add_metadata(cleaned)
    except Exception:
        # Metadata is best-effort; do not fail page editing over odd metadata.
        pass


def add_pages(writer, reader, indexes=None):
    indexes = range(len(reader.pages)) if indexes is None else indexes
    for index in indexes:
        writer.add_page(reader.pages[index])


def write_output(writer, output):
    parent = os.path.dirname(output)
    if parent and not os.path.isdir(parent):
        fail(f"output directory does not exist: {parent}")
    with open(output, "wb") as handle:
        writer.write(handle)


def output_summary(output, password=None):
    PdfReader, _, _ = import_pypdf()
    reader = PdfReader(output)
    encrypted = bool(reader.is_encrypted)
    if encrypted and password:
        reader.decrypt(password)
    return {
        "pageCount": len(reader.pages),
        "sizeBytes": os.path.getsize(output),
        "encrypted": encrypted,
    }


def ensure_distinct(inputs, output):
    out_abs = os.path.abspath(output)
    for item in inputs:
        if os.path.abspath(item) == out_abs:
            fail("output must be a different path from every input; write a new file and replace the original only after validation")
        try:
            if os.path.exists(output) and os.path.samefile(item, output):
                fail("output resolves to the same file as an input; write to a new file instead")
        except OSError:
            pass


def operation_merge(req):
    PdfWriter = import_pypdf()[1]
    inputs = req.get("inputs")
    if not isinstance(inputs, list) or len(inputs) < 2:
        fail("merge requires at least two input PDFs in inputs")
    for item in inputs:
        if not isinstance(item, str) or not item:
            fail("inputs must contain PDF paths")
    output = req.get("output")
    ensure_distinct(inputs, output)
    writer = PdfWriter()
    pages = 0
    first = True
    for path in inputs:
        reader = open_reader(path)
        if first:
            copy_metadata(reader, writer)
            first = False
        count = len(reader.pages)
        add_pages(writer, reader)
        pages += count
    write_output(writer, output)
    summary = output_summary(output)
    summary.update({"operation": "merge", "output": output, "inputCount": len(inputs), "sourcePages": pages})
    return summary


def operation_extract(req):
    PdfWriter = import_pypdf()[1]
    source = req.get("input")
    output = req.get("output")
    ensure_distinct([source], output)
    reader = open_reader(source)
    pages = parse_pages(req.get("pages"), len(reader.pages))
    writer = PdfWriter()
    copy_metadata(reader, writer)
    add_pages(writer, reader, pages)
    write_output(writer, output)
    summary = output_summary(output)
    summary.update({"operation": "extract", "output": output, "sourcePages": len(reader.pages), "selectedPages": [index + 1 for index in pages]})
    return summary


def operation_rotate(req):
    PdfWriter = import_pypdf()[1]
    source = req.get("input")
    output = req.get("output")
    ensure_distinct([source], output)
    degrees = req.get("degrees")
    if degrees not in (90, 180, 270):
        fail("rotate requires degrees of 90, 180, or 270")
    reader = open_reader(source)
    selected = set(parse_pages(req.get("pages"), len(reader.pages)))
    writer = PdfWriter()
    copy_metadata(reader, writer)
    for index in range(len(reader.pages)):
        page = reader.pages[index]
        if index in selected:
            page.rotate(degrees)
        writer.add_page(page)
    write_output(writer, output)
    summary = output_summary(output)
    summary.update({
        "operation": "rotate", "output": output, "degrees": degrees,
        "rotatedPages": [index + 1 for index in sorted(selected)],
    })
    return summary


METADATA_KEYS = {
    "title": "/Title",
    "author": "/Author",
    "subject": "/Subject",
    "keywords": "/Keywords",
    "creator": "/Creator",
}


def operation_metadata(req):
    PdfWriter = import_pypdf()[1]
    source = req.get("input")
    output = req.get("output")
    ensure_distinct([source], output)
    updates = req.get("metadata")
    if not isinstance(updates, dict) or not updates:
        fail("metadata requires at least one field (title/author/subject/keywords/creator)")
    unknown = sorted(set(updates) - set(METADATA_KEYS))
    if unknown:
        fail(f"unsupported metadata field(s): {', '.join(unknown)}")
    reader = open_reader(source)
    writer = PdfWriter()
    copy_metadata(reader, writer)
    writer.add_metadata({METADATA_KEYS[key]: str(value) for key, value in updates.items()})
    add_pages(writer, reader)
    write_output(writer, output)
    summary = output_summary(output)
    summary.update({"operation": "metadata", "output": output, "fields": sorted(updates)})
    return summary


def operation_encrypt(req):
    _, PdfWriter, DependencyError = import_pypdf()
    source = req.get("input")
    output = req.get("output")
    ensure_distinct([source], output)
    user_password = req.get("password") or ""
    owner_password = req.get("ownerPassword") or user_password
    if not user_password:
        fail("encrypt requires a non-empty password")
    requested_algorithm = req.get("algorithm") or "auto"
    candidates = {
        "auto": ["AES-256", "AES-128", "RC4-128"],
        "AES-256": ["AES-256"],
        "AES-128": ["AES-128"],
        "RC4-128": ["RC4-128"],
    }.get(requested_algorithm)
    if candidates is None:
        fail("algorithm must be auto, AES-256, AES-128, or RC4-128")
    reader = open_reader(source)
    last_error = None
    for algorithm in candidates:
        writer = PdfWriter()
        copy_metadata(reader, writer)
        add_pages(writer, reader)
        try:
            writer.encrypt(user_password, owner_password, algorithm=algorithm)
            write_output(writer, output)
            summary = output_summary(output, user_password)
            summary.update({"operation": "encrypt", "output": output, "algorithm": algorithm})
            return summary
        except Exception as exc:  # try the next algorithm when crypto is missing
            last_error = exc
            try:
                if os.path.exists(output):
                    os.remove(output)
            except OSError:
                pass
    message = str(last_error) if last_error is not None else "encryption failed"
    if isinstance(last_error, DependencyError) or "cryptography" in message:
        fail(f"PDF encryption is unavailable in this Python environment: {message}. Use a Python with the cryptography package for AES, or request RC4-128 explicitly")
    fail(f"could not encrypt PDF: {message}")


def operation_decrypt(req):
    PdfWriter = import_pypdf()[1]
    source = req.get("input")
    output = req.get("output")
    ensure_distinct([source], output)
    password = req.get("password") or ""
    if not password:
        fail("decrypt requires the password")
    reader = open_reader(source, password)
    writer = PdfWriter()
    copy_metadata(reader, writer)
    add_pages(writer, reader)
    write_output(writer, output)
    summary = output_summary(output)
    summary.update({"operation": "decrypt", "output": output})
    return summary


def operation_compress(req):
    PdfWriter = import_pypdf()[1]
    source = req.get("input")
    output = req.get("output")
    ensure_distinct([source], output)
    reader = open_reader(source)
    writer = PdfWriter()
    copy_metadata(reader, writer)
    pages = len(reader.pages)
    for index in range(pages):
        page = reader.pages[index]
        try:
            page.compress_content_streams()
        except Exception:
            # Some content streams refuse recompression; copy the page unchanged.
            pass
        writer.add_page(page)
    try:
        writer.compress_identical_objects()
    except Exception:
        pass
    write_output(writer, output)
    summary = output_summary(output)
    summary.update({
        "operation": "compress", "output": output,
        "sizeBefore": os.path.getsize(source), "sizeAfter": summary["sizeBytes"],
    })
    return summary


OPERATIONS = {
    "merge": operation_merge,
    "extract": operation_extract,
    "rotate": operation_rotate,
    "metadata": operation_metadata,
    "encrypt": operation_encrypt,
    "decrypt": operation_decrypt,
    "compress": operation_compress,
}


def main():
    try:
        # Windows gives piped stdin/stdout the OEM code page (e.g. gbk) even though the
        # Node caller writes UTF-8 JSON. Pin the stream encoding so titles and paths
        # round-trip on every platform (PYTHONUTF8=1 from the caller does the same).
        for stream in (sys.stdin, sys.stdout):
            reconfigure = getattr(stream, "reconfigure", None)
            if reconfigure is not None:
                try:
                    reconfigure(encoding="utf-8")
                except Exception:
                    pass
        raw = sys.stdin.read()
        req = json.loads(raw)
        if not isinstance(req, dict):
            fail("request must be a JSON object")
        operation = req.get("operation")
        handler = OPERATIONS.get(operation)
        if handler is None:
            fail(f"unsupported operation: {operation!r}")
        if not req.get("output"):
            fail("output is required")
        result = handler(req)
        result["ok"] = True
        print(json.dumps(result, ensure_ascii=False))
    except Exception as exc:
        message = str(exc) or exc.__class__.__name__
        if not isinstance(exc, ValueError):
            message = f"{exc.__class__.__name__}: {message}"
        print(json.dumps({"ok": False, "error": message}, ensure_ascii=False))


if __name__ == "__main__":
    main()
