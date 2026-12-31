import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Document, PageBreak, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist/types/src/display/api.js";
import * as XLSX from "xlsx";
import { ProcessorError } from "../../contract/errors.js";
import { findBinary, isolatedEnvironment } from "../../runtime/binary.js";
import { mapChildProcessError, runChildProcess } from "../../runtime/child-process.js";

const MAX_PAGES = 100;
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;
const PDF_MIME = "application/pdf";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const INVALID_XML_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;

type TextItem = {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
};

type TextLine = {
  y: number;
  fontSize: number;
  text: string;
  cells: string[];
};

type PdfTable = string[][];

export async function convertPdfToDocx(
  inputPath: string,
  jobDirectory: string,
  filename: string,
  signal?: AbortSignal,
) {
  const pages = await readPdfPages(inputPath, signal);
  const children: (Paragraph | Table)[] = [];
  let extractedBlocks = 0;

  for (const [pageIndex, lines] of pages.entries()) {
    if (pageIndex > 0) children.push(new Paragraph({ children: [new PageBreak()] }));
    const pageText = lines.map((line) => cleanText(line.text)).filter(Boolean);
    if (pageText.length > 0) {
      for (const line of pageText) {
        children.push(new Paragraph({ children: [new TextRun(line)] }));
        extractedBlocks += 1;
      }
    }
    for (const tableRows of tablesFromLines(lines)) {
      children.push(
        new Table({
          rows: tableRows.map((row) => new TableRow({
            children: row.map((cell) => new TableCell({
              children: [new Paragraph({ children: [new TextRun(cell)] })],
            })),
          })),
        }),
      );
      extractedBlocks += 1;
    }
  }
  if (extractedBlocks === 0) throw new ProcessorError(422, "NO_SELECTABLE_TEXT");

  const document = new Document({ sections: [{ children }] });
  const outputPath = path.join(jobDirectory, "converted.docx");
  const output = await Packer.toBuffer(document);
  if (output.byteLength <= 0) throw new ProcessorError(422, "PROCESSING_FAILED");
  await writeFile(outputPath, output, { mode: 0o600 });
  const stem = path.parse(filename).name || "converted";
  return { outputPath, outputBytes: output.byteLength, outputName: `${stem}.docx`, mediaType: DOCX_MIME };
}

export async function convertPdfToXlsx(
  inputPath: string,
  jobDirectory: string,
  filename: string,
  signal?: AbortSignal,
) {
  const pages = await readPdfPages(inputPath, signal);
  const workbook = XLSX.utils.book_new();
  let sheetCount = 0;

  for (const [pageIndex, lines] of pages.entries()) {
    const tables = tablesFromLines(lines);
    for (const [tableIndex, rows] of tables.entries()) {
      sheetCount += 1;
      const title = (tables.length === 1
        ? `Page ${pageIndex + 1}`
        : `P${pageIndex + 1}_T${tableIndex + 1}`).slice(0, 31);
      const sheet = XLSX.utils.aoa_to_sheet(rows);
      XLSX.utils.book_append_sheet(workbook, sheet, title);
    }
  }
  if (sheetCount === 0) throw new ProcessorError(422, "NO_TABLES_FOUND");

  const outputPath = path.join(jobDirectory, "converted.xlsx");
  const output = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
  if (output.byteLength <= 0) throw new ProcessorError(422, "PROCESSING_FAILED");
  await writeFile(outputPath, output, { mode: 0o600 });
  const stem = path.parse(filename).name || "converted";
  return { outputPath, outputBytes: output.byteLength, outputName: `${stem}.xlsx`, mediaType: XLSX_MIME };
}

async function readPdfPages(inputPath: string, signal?: AbortSignal): Promise<TextLine[][]> {
  let document: PDFDocumentProxy | undefined;
  let loadingTask: PDFDocumentLoadingTask | undefined;
  try {
    const bytes = await readFile(inputPath);
    loadingTask = getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: true,
      verbosity: 0,
    });
    document = await loadingTask.promise;
    if (document.numPages > MAX_PAGES) throw new ProcessorError(413, "DOCUMENT_TOO_COMPLEX");

    const pages: TextLine[][] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      if (signal?.aborted) throw new ProcessorError(499, "PROCESSING_CANCELLED");
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const item of content.items) {
        if (isTextItem(item)) items.push(item);
      }
      pages.push(linesFromItems(items));
      page.cleanup();
    }
    return pages;
  } catch (error) {
    if (error instanceof ProcessorError) throw error;
    throw new ProcessorError(422, "PROCESSING_FAILED", { cause: error });
  } finally {
    await loadingTask?.destroy();
  }
}

function isTextItem(value: unknown): value is TextItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return typeof item.str === "string" && Array.isArray(item.transform) &&
    typeof item.width === "number" && typeof item.height === "number";
}

function linesFromItems(items: TextItem[]): TextLine[] {
  const sorted = items
    .filter((item) => item.str.trim().length > 0 && Number.isFinite(item.transform[4]) && Number.isFinite(item.transform[5]))
    .map((item) => ({
      text: item.str,
      x: item.transform[4] ?? 0,
      y: item.transform[5] ?? 0,
      width: Math.max(0, item.width),
      height: Math.max(1, Math.abs(item.height)),
      hasEOL: item.hasEOL === true,
    }))
    .sort((left, right) => right.y - left.y || left.x - right.x);

  const grouped: typeof sorted[] = [];
  for (const item of sorted) {
    const current = grouped.at(-1);
    const last = current?.[0];
    if (!current || !last || Math.abs(last.y - item.y) > Math.max(2.5, item.height * 0.35)) {
      grouped.push([item]);
    } else {
      current.push(item);
    }
  }

  return grouped.map((itemsInLine) => {
    itemsInLine.sort((left, right) => left.x - right.x);
    const fontSize = itemsInLine.reduce((sum, item) => sum + item.height, 0) / itemsInLine.length;
    const gapThreshold = Math.max(12, fontSize * 1.8);
    const cells: string[] = [];
    let currentText = "";
    let previousRight = Number.NEGATIVE_INFINITY;
    for (const item of itemsInLine) {
      const value = item.text.replace(INVALID_XML_CHARACTERS, "").trim();
      if (!value) continue;
      const gap = item.x - previousRight;
      if (currentText && gap > gapThreshold) {
        cells.push(currentText.trim());
        currentText = value;
      } else {
        currentText = currentText ? `${currentText} ${value}` : value;
      }
      previousRight = item.x + item.width;
      if (item.hasEOL) previousRight = Math.max(previousRight, item.x + item.width);
    }
    if (currentText.trim()) cells.push(currentText.trim());
    return {
      y: itemsInLine[0]?.y ?? 0,
      fontSize,
      text: cells.join(" "),
      cells,
    };
  }).filter((line) => line.text.length > 0);
}

function tablesFromLines(lines: TextLine[]): PdfTable[] {
  const tables: PdfTable[] = [];
  let rows: string[][] = [];
  let lastY: number | undefined;

  const flush = () => {
    if (rows.length > 0) tables.push(rows);
    rows = [];
    lastY = undefined;
  };

  for (const line of lines) {
    if (line.cells.length < 2) {
      flush();
      continue;
    }
    const gap = lastY === undefined ? 0 : Math.abs(lastY - line.y);
    if (lastY !== undefined && gap > Math.max(32, line.fontSize * 2.8)) flush();
    rows.push(line.cells.map(cleanText));
    lastY = line.y;
  }
  flush();
  return tables;
}

function cleanText(value: string): string {
  return value.replace(INVALID_XML_CHARACTERS, "").trim();
}


