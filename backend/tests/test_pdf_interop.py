"""Tests for PDF interoperability engines (pdf-to-docx, pdf-to-xlsx, unlock-pdf)."""

from __future__ import annotations

import shutil
from pathlib import Path

from docx import Document
from openpyxl import load_workbook
import pytest
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.platypus import Paragraph, SimpleDocTemplate, Table, TableStyle
from reportlab.lib.styles import getSampleStyleSheet

from pdf_interop import (
    PdfInteropError,
    convert_pdf_to_docx,
    convert_pdf_to_xlsx,
    unlock_pdf,
)
from protect_pdf import protect_pdf


def _make_table_pdf(target: Path) -> Path:
    doc = SimpleDocTemplate(str(target), pagesize=letter)
    styles = getSampleStyleSheet()
    story = [
        Paragraph("Kovert Quarterly Report", styles["Title"]),
        Paragraph("Summary of converted documents and tables.", styles["Normal"]),
        Table(
            [
                ["Item", "Count", "Status"],
                ["PDF", "12", "Ready"],
                ["DOCX", "8", "Ready"],
            ],
            style=TableStyle(
                [
                    ("GRID", (0, 0), (-1, -1), 1, colors.black),
                    ("BACKGROUND", (0, 0), (-1, 0), colors.lightgrey),
                ]
            ),
        ),
    ]
    doc.build(story)
    return target


@pytest.mark.asyncio
async def test_pdf_to_docx_extracts_text_and_table(tmp_path: Path) -> None:
    src = _make_table_pdf(tmp_path / "report.pdf")
    result = await convert_pdf_to_docx(src, tmp_path, "report.pdf")
    assert result.output_name == "report.docx"
    assert result.output_bytes > 0

    parsed = Document(str(result.output_path))
    full_text = "\n".join(p.text for p in parsed.paragraphs)
    assert "Kovert Quarterly Report" in full_text
    assert len(parsed.tables) >= 1
    assert parsed.tables[0].cell(0, 0).text == "Item"


@pytest.mark.asyncio
async def test_pdf_to_xlsx_extracts_tables(tmp_path: Path) -> None:
    src = _make_table_pdf(tmp_path / "report.pdf")
    result = await convert_pdf_to_xlsx(src, tmp_path, "report.pdf")
    assert result.output_name == "report.xlsx"
    assert result.output_bytes > 0

    wb = load_workbook(str(result.output_path))
    ws = wb.active
    assert ws["A1"].value == "Item"
    assert ws["B2"].value == "12"


@pytest.mark.asyncio
@pytest.mark.skipif(shutil.which("qpdf") is None, reason="qpdf not installed")
async def test_unlock_pdf_roundtrip_and_wrong_password(tmp_path: Path) -> None:
    src = _make_table_pdf(tmp_path / "secret.pdf")
    protected = await protect_pdf(src, tmp_path, "open-sesame")

    with pytest.raises(PdfInteropError) as exc_info:
        await unlock_pdf(protected.output_path, tmp_path, "wrong-pass", "secret.pdf")
    assert exc_info.value.code == "INVALID_PASSWORD"

    unlocked = await unlock_pdf(protected.output_path, tmp_path, "open-sesame", "secret.pdf")
    assert unlocked.output_name == "secret-unlocked.pdf"
    assert unlocked.output_bytes > 0
