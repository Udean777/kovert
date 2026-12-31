import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";
import { Document, Packer, Paragraph, TextRun } from "docx";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import pptxgen from "pptxgenjs";
import * as XLSX from "xlsx";
import { ProcessorError } from "../src/lib/server/contract/errors.js";
import type { ProcessorConfig } from "../src/lib/server/contract/types.js";
import { findBinary, isolatedEnvironment } from "../src/lib/server/runtime/binary.js";
import { runChildProcess } from "../src/lib/server/runtime/child-process.js";
import { compressPdf } from "../src/lib/server/engines/pdf/compress.js";
import { convertPdfToDocx, convertPdfToXlsx } from "../src/lib/server/engines/pdf/interop.js";
import { protectPdf, unlockPdf } from "../src/lib/server/engines/pdf/protect.js";
import {
  configureWideXlsxPrinting,
  validateOfficeArchive,
} from "../src/lib/server/engines/office/archive.js";
import { convertOfficeToPdf } from "../src/lib/server/engines/office/convert.js";
import { handleProcessRequest, healthResponse } from "../src/lib/server/processing/process-request.js";

const defaultConfig: ProcessorConfig = {
  compressPdfEnabled: false,
  protectPdfEnabled: false,
  officeToPdfEnabled: false,
  mediaFfmpegEnabled: false,
  pdfInteropEnabled: true,
  pipelineProbeEnabled: false,
};

function jobHeader(tool: string, options: Record<string, unknown> = {}, filename?: string): string {
  return Buffer.from(JSON.stringify({
    version: 1,
    jobId: "abc12345-6789-4abc-8def-0123456789ab",
    tool,
    ...(filename ? { filename } : {}),
    options,
  })).toString("base64url");
}

function request(
  body: Uint8Array,
  tool: string,
  options: Record<string, unknown> = {},
  filename?: string,
  headers: Record<string, string> = {},
) {
  return new Request("http://processor.test/v1/process", {
    method: "POST",
    headers: {
      "content-length": String(body.byteLength),
      "content-type": "application/octet-stream",
      "x-kovert-contract-version": "1",
      "x-kovert-job": jobHeader(tool, options, filename),
      ...headers,
    },
    body: Buffer.from(body),
  });
}

async function makePdf(): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText("Kovert Quarterly Report", { x: 40, y: 740, size: 18, font, color: rgb(0, 0, 0) });
  page.drawText("Summary of converted documents and tables.", { x: 40, y: 700, size: 11, font });
  const rows = [
    ["Item", "Count", "Status"],
    ["PDF", "12", "Ready"],
    ["DOCX", "8", "Ready"],
  ];
  rows.forEach((row, rowIndex) => {
    const y = 650 - rowIndex * 24;
    page.drawText(row[0] ?? "", { x: 40, y, size: 12, font });
    page.drawText(row[1] ?? "", { x: 180, y, size: 12, font });
    page.drawText(row[2] ?? "", { x: 320, y, size: 12, font });
  });
  return document.save();
}

async function withTempDirectory<T>(callback: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(path.join(tmpdir(), "kovert-test-"));
  try {
    return await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("health and HTTP contract errors keep stable response shapes", async () => {
  const health = healthResponse();
  expect(await health.json()).toEqual({ ok: true, contractVersion: 1 });

  const unsupportedVersion = request(new Uint8Array([1]), "pipeline-probe");
  unsupportedVersion.headers.set("x-kovert-contract-version", "2");
  const versionResponse = await handleProcessRequest(unsupportedVersion, { ...defaultConfig, pipelineProbeEnabled: true });
  expect(versionResponse.status).toBe(400);
  expect(await versionResponse.json()).toEqual({ version: 1, error: { code: "CONTRACT_VERSION_UNSUPPORTED" } });

  const disabledProbe = await handleProcessRequest(request(new Uint8Array([1]), "pipeline-probe"), defaultConfig);
  expect(disabledProbe.status).toBe(404);
  expect((await disabledProbe.json()).error.code).toBe("TOOL_NOT_FOUND");
});

test("pipeline probe streams input back when explicitly enabled", async () => {
  const input = Buffer.from("test-input");
  const response = await handleProcessRequest(
    request(input, "pipeline-probe", { delayMs: 0 }),
    { ...defaultConfig, pipelineProbeEnabled: true },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("x-kovert-output-name")).toBe("probe.bin");
  expect(response.headers.get("content-length")).toBe(String(input.byteLength));
  expect(Buffer.from(await response.arrayBuffer()).equals(input)).toBe(true);
});

test("media tools stay disabled by default", async () => {
  const response = await handleProcessRequest(
    request(Buffer.from("not-a-video"), "extract-audio", {}, "clip.mp4"),
    defaultConfig,
  );
  expect(response.status).toBe(501);
  expect((await response.json()).error.code).toBe("ENGINE_NOT_READY");
});

test("PDF and Office engines stay disabled by default", async () => {
  const pdf = await makePdf();
  const office = zipSync({
    "[Content_Types].xml": strToU8("<Types></Types>"),
    "word/document.xml": strToU8("<document></document>"),
  });
  for (const [tool, input, filename] of [
    ["compress-pdf", pdf, "report.pdf"],
    ["protect-pdf", pdf, "report.pdf"],
    ["docx-to-pdf", office, "report.docx"],
  ] as const) {
    const response = await handleProcessRequest(
      request(input, tool, tool === "compress-pdf" ? { preset: "ebook" } : {}, filename),
      defaultConfig,
    );
    expect(response.status).toBe(501);
    expect((await response.json()).error.code).toBe("ENGINE_NOT_READY");
  }
});

test("request parsing rejects invalid envelopes, unknown tools, and size mismatches", async () => {
  const invalidEnvelope = new Request("http://processor.test/v1/process", {
    method: "POST",
    headers: { "x-kovert-contract-version": "1", "x-kovert-job": "not-base64" },
    body: new Uint8Array([1]),
  });
  expect((await handleProcessRequest(invalidEnvelope, defaultConfig)).status).toBe(400);

  const unknown = await handleProcessRequest(request(new Uint8Array([1]), "unsupported-tool"), defaultConfig);
  expect(unknown.status).toBe(422);
  expect((await unknown.json()).error.code).toBe("TOOL_UNSUPPORTED");

  const mismatch = request(new Uint8Array([1, 2]), "pipeline-probe", { delayMs: 0 });
  mismatch.headers.set("content-length", "3");
  const mismatchResponse = await handleProcessRequest(mismatch, { ...defaultConfig, pipelineProbeEnabled: true });
  expect(mismatchResponse.status).toBe(400);
  expect((await mismatchResponse.json()).error.code).toBe("CONTENT_LENGTH_MISMATCH");

  const tooLarge = request(new Uint8Array([1]), "pipeline-probe", { delayMs: 0 });
  tooLarge.headers.set("content-length", String(25 * 1024 * 1024 + 1));
  const tooLargeResponse = await handleProcessRequest(tooLarge, { ...defaultConfig, pipelineProbeEnabled: true });
  expect(tooLargeResponse.status).toBe(413);
  expect((await tooLargeResponse.json()).error.code).toBe("INPUT_TOO_LARGE");

  const missingLength = new Request("http://processor.test/v1/process", {
    method: "POST",
    headers: { "x-kovert-contract-version": "1", "x-kovert-job": jobHeader("pipeline-probe") },
    body: new Uint8Array([1]),
  });
  const missingLengthResponse = await handleProcessRequest(missingLength, { ...defaultConfig, pipelineProbeEnabled: true });
  expect(missingLengthResponse.status).toBe(411);
});

test("PDF conversion writes selectable text and table cells to DOCX and XLSX", async () => {
  await withTempDirectory(async (directory) => {
    const inputPath = path.join(directory, "input.pdf");
    await writeFile(inputPath, await makePdf());

    const docx = await convertPdfToDocx(inputPath, directory, "quarterly.pdf");
    expect(docx.outputName).toBe("quarterly.docx");
    expect(docx.outputBytes).toBeGreaterThan(0);
    const docxFiles = unzipSync(await readFile(docx.outputPath));
    const docxXml = strFromU8(docxFiles["word/document.xml"] ?? new Uint8Array());
    expect(docxXml).toContain("Kovert Quarterly Report");
    expect(docxXml).toContain("DOCX");

    const xlsx = await convertPdfToXlsx(inputPath, directory, "quarterly.pdf");
    expect(xlsx.outputName).toBe("quarterly.xlsx");
    expect(xlsx.outputBytes).toBeGreaterThan(0);
    const workbook = XLSX.read(await readFile(xlsx.outputPath), { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
    expect(sheet?.A1?.v).toBe("Item");
    expect(sheet?.B2?.v).toBe("12");
  });
});

test("Office archive validation rejects external references and macro content", async () => {
  await withTempDirectory(async (directory) => {
    const externalPath = path.join(directory, "external.docx");
    await writeFile(externalPath, zipSync({
      "[Content_Types].xml": strToU8("<Types></Types>"),
      "word/document.xml": strToU8("<document></document>"),
      "word/_rels/document.xml.rels": strToU8('<Relationships><Relationship TargetMode="External" Target="https://example.test"/></Relationships>'),
    }));
    await expect(validateOfficeArchive(externalPath, "docx")).rejects.toMatchObject({
      status: 415,
      code: "EXTERNAL_RESOURCES_UNSUPPORTED",
    });

    const macroPath = path.join(directory, "macro.xlsx");
    await writeFile(macroPath, zipSync({
      "[Content_Types].xml": strToU8('<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>'),
      "xl/workbook.xml": strToU8("<workbook></workbook>"),
    }));
    await expect(validateOfficeArchive(macroPath, "xlsx")).rejects.toMatchObject({
      status: 415,
      code: "UNSUPPORTED_ACTIVE_CONTENT",
    });

    const vbaPath = path.join(directory, "vba.xlsx");
    await writeFile(vbaPath, zipSync({
      "[Content_Types].xml": strToU8("<Types></Types>"),
      "xl/workbook.xml": strToU8("<workbook></workbook>"),
      "xl/vbaProject.bin": new Uint8Array([1, 2, 3]),
    }));
    await expect(validateOfficeArchive(vbaPath, "xlsx")).rejects.toMatchObject({
      status: 415,
      code: "UNSUPPORTED_ACTIVE_CONTENT",
    });

    const normalPath = path.join(directory, "normal.xlsx");
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Safe workbook"]]), "Sheet1");
    await writeFile(normalPath, XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer);
    await expect(validateOfficeArchive(normalPath, "xlsx")).resolves.toBeUndefined();
  });
});

test("wide XLSX sheets default to landscape and fit-to-width", async () => {
  await withTempDirectory(async (directory) => {
    const inputPath = path.join(directory, "wide.xlsx");
    await writeFile(inputPath, zipSync({
      "[Content_Types].xml": strToU8("<Types></Types>"),
      "xl/workbook.xml": strToU8('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Wide" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      "xl/worksheets/sheet1.xml": strToU8('<worksheet><dimension ref="A1:J2"/><sheetData></sheetData></worksheet>'),
    }));
    await configureWideXlsxPrinting(inputPath);
    const files = unzipSync(await readFile(inputPath));
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
    expect(sheet).toContain('orientation="landscape"');
    expect(sheet).toContain('fitToWidth="1"');
    expect(sheet).toContain('fitToHeight="0"');
    expect(sheet).toContain('fitToPage="1"');
  });
});

test("LibreOffice converts DOCX, PPTX, and wide XLSX fixtures", async () => {
  try {
    await findBinary("soffice");
  } catch {
    return;
  }
  await withTempDirectory(async (directory) => {
    const docxDirectory = await mkdtemp(path.join(directory, "docx-"));
    const docxPath = path.join(docxDirectory, "fixture.docx");
    const docx = new Document({
      sections: [{ children: [
        new Paragraph({ children: [new TextRun("Kovert DOCX fixture marker")] }),
        new Paragraph({ children: [new TextRun("The generated document checks text and pagination.")] }),
      ] }],
    });
    await writeFile(docxPath, await Packer.toBuffer(docx));
    const docxPdf = await convertOfficeToPdf(docxPath, docxDirectory, "fixture.docx");
    expect(docxPdf.outputBytes).toBeGreaterThan(0);
    expect((await readPdfText(docxPdf.outputPath)).text).toContain("Kovert DOCX fixture marker");

    const pptxDirectory = await mkdtemp(path.join(directory, "pptx-"));
    const pptxPath = path.join(pptxDirectory, "fixture-presentation.pptx");
    const presentation = new pptxgen();
    presentation.layout = "LAYOUT_WIDE";
    const slide = presentation.addSlide();
    slide.addText("Kovert PPTX fixture marker", { x: 0.5, y: 0.5, w: 7, h: 0.6, fontSize: 24 });
    slide.addTable([
      [{ text: "Key" }, { text: "Value" }],
      [{ text: "Pages" }, { text: "1" }],
    ], { x: 0.5, y: 1.5, w: 5, h: 1 });
    await presentation.writeFile({ fileName: pptxPath });
    const pptxPdf = await convertOfficeToPdf(pptxPath, pptxDirectory, "fixture-presentation.pptx");
    const pptxText = await readPdfText(pptxPdf.outputPath);
    expect(pptxText.pageCount).toBe(1);
    expect(pptxText.text).toContain("Kovert PPTX fixture marker");

    const xlsxDirectory = await mkdtemp(path.join(directory, "xlsx-"));
    const xlsxPath = path.join(xlsxDirectory, "fixture-wide.xlsx");
    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet([
      ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"],
      ["Summary", 12, 14, 18, 20, 22, 24, 26, 28, "wide-last marker"],
    ]);
    XLSX.utils.book_append_sheet(workbook, worksheet, "Summary");
    await writeFile(xlsxPath, XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer);
    const xlsxPdf = await convertOfficeToPdf(xlsxPath, xlsxDirectory, "fixture-wide.xlsx");
    const xlsxText = await readPdfText(xlsxPdf.outputPath);
    expect(xlsxText.pageCount).toBe(1);
    expect(xlsxText.text).toContain("wide-last marker");

    const qpdf = await findBinary("qpdf");
    for (const result of [docxPdf, pptxPdf, xlsxPdf]) {
      await runChildProcess(qpdf, ["--check", result.outputPath], {
        cwd: directory,
        env: isolatedEnvironment(directory),
        timeoutMs: 10_000,
      });
    }
  });
}, 120_000);

test("qpdf protects and unlocks a PDF with password validation", async () => {
  try {
    await findBinary("qpdf");
  } catch {
    return;
  }
  await withTempDirectory(async (directory) => {
    const inputPath = path.join(directory, "source.pdf");
    await writeFile(inputPath, await makePdf());
    const protectedPdf = await protectPdf(inputPath, directory, "open-sesame");
    expect(protectedPdf.outputBytes).toBeGreaterThan(0);

    await expect(unlockPdf(protectedPdf.outputPath, directory, "wrong-pass", "source.pdf"))
      .rejects.toMatchObject({ code: "INVALID_PASSWORD" });
    const unlocked = await unlockPdf(protectedPdf.outputPath, directory, "open-sesame", "source.pdf");
    expect(unlocked.outputName).toBe("source-unlocked.pdf");
  });
});

test("Ghostscript compression preserves PDF output signatures", async () => {
  try {
    await findBinary("gs");
  } catch {
    return;
  }
  await withTempDirectory(async (directory) => {
    const inputPath = path.join(directory, "source.pdf");
    await writeFile(inputPath, await makePdf());
    const result = await compressPdf(inputPath, directory, "ebook");
    expect(result.outputBytes).toBeGreaterThan(0);
    expect((await readFile(result.outputPath)).subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });
});

test("media tools convert supported fixtures and reject invalid trim options", async () => {
  try {
    const ffmpeg = await findBinary("ffmpeg");
    await findBinary("ffprobe");
    await withTempDirectory(async (directory) => {
      const videoPath = path.join(directory, "clip.mp4");
      await runChildProcess(ffmpeg, [
        "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=160x120:d=2",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "libx264",
        "-c:a", "aac", "-shortest", videoPath,
      ], {
        cwd: directory,
        env: isolatedEnvironment(directory),
        timeoutMs: 30_000,
      });
      const video = await readFile(videoPath);
      const cases = [
        { tool: "extract-audio", options: {}, filename: "clip.mp4", mediaType: "audio/mpeg", signature: "ID3" },
        { tool: "video-to-gif", options: { start: 0, duration: 1, width: 320, fps: 8 }, filename: "clip.mp4", mediaType: "image/gif", signature: "GIF8" },
        { tool: "compress-video", options: { preset: "balanced" }, filename: "clip.mp4", mediaType: "video/mp4", signature: "ftyp" },
        { tool: "convert-video", options: { format: "mov", resolution: "480p" }, filename: "clip.mp4", mediaType: "video/quicktime", signature: "ftyp" },
        { tool: "trim-video", options: { start: 0.2, end: 1.2 }, filename: "clip.mp4", mediaType: "video/mp4", signature: "ftyp" },
        { tool: "mute-video", options: {}, filename: "clip.mp4", mediaType: "video/mp4", signature: "ftyp" },
      ];
      for (const item of cases) {
        const response = await handleProcessRequest(
          request(video, item.tool, item.options, item.filename),
          { ...defaultConfig, mediaFfmpegEnabled: true },
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe(item.mediaType);
        const output = Buffer.from(await response.arrayBuffer());
        expect(output.byteLength).toBe(Number(response.headers.get("x-kovert-output-bytes")));
        expect(output.subarray(0, 32).toString("latin1")).toContain(item.signature);
      }

      const audioPath = path.join(directory, "tone.wav");
      await runChildProcess(ffmpeg, [
        "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", audioPath,
      ], {
        cwd: directory,
        env: isolatedEnvironment(directory),
        timeoutMs: 30_000,
      });
      const audioResponse = await handleProcessRequest(
        request(await readFile(audioPath), "convert-audio", { format: "mp3", bitrate: "192k" }, "tone.wav"),
        { ...defaultConfig, mediaFfmpegEnabled: true },
      );
      expect(audioResponse.status).toBe(200);
      expect(audioResponse.headers.get("content-type")).toBe("audio/mpeg");
      expect(Buffer.from(await audioResponse.arrayBuffer()).subarray(0, 3).toString()).toBe("ID3");

      const invalidTrim = await handleProcessRequest(
        request(video, "trim-video", { start: 5, end: 2 }, "clip.mp4"),
        { ...defaultConfig, mediaFfmpegEnabled: true },
      );
      expect(invalidTrim.status).toBe(422);
      expect((await invalidTrim.json()).error.code).toBe("OPTION_OUT_OF_RANGE");
    });
  } catch (error) {
    if (error instanceof ProcessorError && error.code === "ENGINE_NOT_READY") return;
    throw error;
  }
}, 120_000);

test("child process timeout terminates the subprocess", async () => {
  const sleep = process.platform === "win32" ? undefined : await findBinary("sleep").catch(() => undefined);
  if (!sleep) return;
  await withTempDirectory(async (directory) => {
    await expect(runChildProcess(sleep, ["2"], {
      cwd: directory,
      env: isolatedEnvironment(directory),
      timeoutMs: 25,
    })).rejects.toMatchObject({ kind: "timeout" });
  });
});

test("aborted probe jobs return the cancellation contract error", async () => {
  const controller = new AbortController();
  const body = new Uint8Array([1]);
  const abortedRequest = new Request("http://processor.test/v1/process", {
    method: "POST",
    headers: {
      "content-length": "1",
      "x-kovert-contract-version": "1",
      "x-kovert-job": jobHeader("pipeline-probe", { delayMs: 500 }),
    },
    body,
    signal: controller.signal,
  });
  const responsePromise = handleProcessRequest(abortedRequest, { ...defaultConfig, pipelineProbeEnabled: true });
  setTimeout(() => controller.abort(), 10);
  const response = await responsePromise;
  expect(response.status).toBe(499);
  expect((await response.json()).error.code).toBe("PROCESSING_CANCELLED");
});

async function readPdfText(inputPath: string): Promise<{ text: string; pageCount: number }> {
  const task = getDocument({
    data: new Uint8Array(await readFile(inputPath)),
    useSystemFonts: true,
  });
  try {
    const document = await task.promise;
    const values: string[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      for (const item of content.items) {
        if ("str" in item) values.push(item.str);
      }
      page.cleanup();
    }
    return { text: values.join(" "), pageCount: document.numPages };
  } finally {
    await task.destroy();
  }
}
