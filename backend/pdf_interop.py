"""Permissive-licensed PDF interoperability engines for Kovert.

- unlock-pdf: qpdf --decrypt (already bundled)
- pdf-to-docx: pdfplumber (MIT) + python-docx (MIT)
- pdf-to-xlsx: pdfplumber (MIT) + openpyxl (MIT)
"""

from __future__ import annotations

import asyncio
import os
import re
import shutil
from dataclasses import dataclass
from pathlib import Path

from docx import Document
from openpyxl import Workbook
import pdfplumber

DEFAULT_TIMEOUT_SECONDS = 110
MAX_PDF_INTEROP_PAGES = 100
INVALID_XML_RE = re.compile(r"[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]")


class PdfInteropError(Exception):
    """Structured error mapped to a stable HTTP/job error code."""

    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status = status
        self.code = code


@dataclass(frozen=True, slots=True)
class PdfInteropResult:
    output_path: Path
    output_bytes: int
    output_name: str
    media_type: str


def _clean_text(value: str) -> str:
    return INVALID_XML_RE.sub("", value)


def _find_qpdf() -> str:
    qpdf_bin = shutil.which("qpdf")
    if not qpdf_bin:
        raise PdfInteropError(501, "ENGINE_NOT_READY")
    return qpdf_bin


async def unlock_pdf(
    input_path: Path,
    job_dir: Path,
    password: str,
    filename: str,
    *,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
) -> PdfInteropResult:
    if not password or "\x00" in password or len(password.encode("utf-8")) > 127:
        raise PdfInteropError(422, "INVALID_OPTIONS")

    qpdf_bin = _find_qpdf()
    output_path = job_dir / "unlocked.pdf"
    cmd = [
        qpdf_bin,
        f"--password={password}",
        "--decrypt",
        "--",
        str(input_path),
        str(output_path),
    ]
    clean_env = {
        "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "HOME": str(job_dir),
        "TMPDIR": str(job_dir),
    }
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        cwd=str(job_dir),
        env=clean_env,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        _, stderr_bytes = await asyncio.wait_for(proc.communicate(), timeout=timeout_seconds)
    except TimeoutError as exc:
        proc.kill()
        await proc.wait()
        raise PdfInteropError(504, "PROCESSING_TIMEOUT") from exc

    stderr_text = (stderr_bytes or b"").decode("utf-8", errors="ignore").lower()
    if proc.returncode != 0 or not output_path.is_file():
        if "invalid password" in stderr_text or "password" in stderr_text:
            raise PdfInteropError(422, "INVALID_PASSWORD")
        raise PdfInteropError(422, "PROCESSING_FAILED")

    output_bytes = output_path.stat().st_size
    if output_bytes <= 0:
        raise PdfInteropError(422, "PROCESSING_FAILED")
    with output_path.open("rb") as handle:
        if not handle.read(5).startswith(b"%PDF-"):
            raise PdfInteropError(422, "PROCESSING_FAILED")

    stem = Path(filename).stem or "unlocked"
    return PdfInteropResult(
        output_path=output_path,
        output_bytes=output_bytes,
        output_name=f"{stem}-unlocked.pdf",
        media_type="application/pdf",
    )


def _convert_pdf_to_docx_sync(input_path: Path, job_dir: Path, filename: str) -> PdfInteropResult:
    doc = Document()
    extracted_blocks = 0

    try:
        with pdfplumber.open(str(input_path)) as pdf:
            if len(pdf.pages) > MAX_PDF_INTEROP_PAGES:
                raise PdfInteropError(413, "DOCUMENT_TOO_COMPLEX")

            for page_index, page in enumerate(pdf.pages):
                if page_index > 0:
                    doc.add_page_break()

                raw_text = page.extract_text(layout=False) or ""
                lines = [_clean_text(line).strip() for line in raw_text.splitlines()]
                paragraph_lines: list[str] = []

                def flush_paragraph() -> None:
                    nonlocal extracted_blocks
                    if not paragraph_lines:
                        return
                    joined = " ".join(paragraph_lines).strip()
                    if joined:
                        doc.add_paragraph(joined)
                        extracted_blocks += 1
                    paragraph_lines.clear()

                for line in lines:
                    if not line:
                        flush_paragraph()
                    else:
                        paragraph_lines.append(line)
                flush_paragraph()

                tables = page.extract_tables() or []
                for raw_table in tables:
                    cleaned_rows = [
                        [_clean_text(cell or "").strip() for cell in row]
                        for row in raw_table
                        if row and any((cell or "").strip() for cell in row)
                    ]
                    if not cleaned_rows:
                        continue
                    col_count = max(len(row) for row in cleaned_rows)
                    if col_count == 0:
                        continue
                    table = doc.add_table(rows=len(cleaned_rows), cols=col_count)
                    for r_idx, row in enumerate(cleaned_rows):
                        for c_idx in range(col_count):
                            val = row[c_idx] if c_idx < len(row) else ""
                            table.cell(r_idx, c_idx).text = val
                    extracted_blocks += 1
    except PdfInteropError:
        raise
    except Exception as exc:
        raise PdfInteropError(422, "PROCESSING_FAILED") from exc

    if extracted_blocks == 0:
        raise PdfInteropError(422, "NO_SELECTABLE_TEXT")

    output_path = job_dir / "converted.docx"
    doc.save(str(output_path))
    output_bytes = output_path.stat().st_size
    if output_bytes <= 0:
        raise PdfInteropError(422, "PROCESSING_FAILED")

    stem = Path(filename).stem or "converted"
    return PdfInteropResult(
        output_path=output_path,
        output_bytes=output_bytes,
        output_name=f"{stem}.docx",
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )


async def convert_pdf_to_docx(
    input_path: Path,
    job_dir: Path,
    filename: str,
    *,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
) -> PdfInteropResult:
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_convert_pdf_to_docx_sync, input_path, job_dir, filename),
            timeout=timeout_seconds,
        )
    except TimeoutError as exc:
        raise PdfInteropError(504, "PROCESSING_TIMEOUT") from exc


def _convert_pdf_to_xlsx_sync(input_path: Path, job_dir: Path, filename: str) -> PdfInteropResult:
    wb = Workbook()
    default_sheet = wb.active
    sheet_count = 0

    try:
        with pdfplumber.open(str(input_path)) as pdf:
            if len(pdf.pages) > MAX_PDF_INTEROP_PAGES:
                raise PdfInteropError(413, "DOCUMENT_TOO_COMPLEX")

            for page_index, page in enumerate(pdf.pages):
                tables = page.extract_tables() or []
                for table_index, raw_table in enumerate(tables):
                    cleaned_rows = [
                        [_clean_text(cell or "").strip() for cell in row]
                        for row in raw_table
                        if row and any((cell or "").strip() for cell in row)
                    ]
                    if not cleaned_rows:
                        continue
                    sheet_count += 1
                    title = (
                        f"Page {page_index + 1}"
                        if len(tables) == 1
                        else f"P{page_index + 1}_T{table_index + 1}"
                    )[:31]
                    ws = default_sheet if sheet_count == 1 else wb.create_sheet(title=title)
                    ws.title = title
                    for row in cleaned_rows:
                        ws.append(row)
    except PdfInteropError:
        raise
    except Exception as exc:
        raise PdfInteropError(422, "PROCESSING_FAILED") from exc

    if sheet_count == 0:
        raise PdfInteropError(422, "NO_TABLES_FOUND")

    output_path = job_dir / "converted.xlsx"
    wb.save(str(output_path))
    output_bytes = output_path.stat().st_size
    if output_bytes <= 0:
        raise PdfInteropError(422, "PROCESSING_FAILED")

    stem = Path(filename).stem or "converted"
    return PdfInteropResult(
        output_path=output_path,
        output_bytes=output_bytes,
        output_name=f"{stem}.xlsx",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


async def convert_pdf_to_xlsx(
    input_path: Path,
    job_dir: Path,
    filename: str,
    *,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
) -> PdfInteropResult:
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_convert_pdf_to_xlsx_sync, input_path, job_dir, filename),
            timeout=timeout_seconds,
        )
    except TimeoutError as exc:
        raise PdfInteropError(504, "PROCESSING_TIMEOUT") from exc
