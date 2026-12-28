import { open, stat } from "node:fs/promises";
import path from "node:path";
import { ProcessorError } from "../../contract/errors.js";
import { findBinary, isolatedEnvironment } from "../../runtime/binary.js";
import { mapChildProcessError, runChildProcess } from "../../runtime/child-process.js";

const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 110_000;
const PRESETS = {
  screen: "/screen",
  ebook: "/ebook",
  printer: "/printer",
} as const;

export type CompressionPreset = keyof typeof PRESETS;

function isCompressionPreset(value: unknown): value is CompressionPreset {
  return typeof value === "string" && Object.hasOwn(PRESETS, value);
}

export async function compressPdf(
  inputPath: string,
  jobDirectory: string,
  preset: unknown,
  signal?: AbortSignal,
) {
  if (!isCompressionPreset(preset)) {
    throw new ProcessorError(422, "INVALID_OPTIONS");
  }

  const binary = await findBinary("gs");
  const outputPath = path.join(jobDirectory, "compressed.pdf");
  const args = [
    "-sDEVICE=pdfwrite",
    "-dCompatibilityLevel=1.4",
    `-dPDFSETTINGS=${PRESETS[preset]}`,
    "-dNOPAUSE",
    "-dQUIET",
    "-dBATCH",
    "-dSAFER",
    "-dPDFSTOPONERROR",
    `-sOutputFile=${outputPath}`,
    inputPath,
  ];
  const inputBytes = (await stat(inputPath)).size;

  try {
    await runChildProcess(binary, args, {
      cwd: jobDirectory,
      env: isolatedEnvironment(jobDirectory),
      timeoutMs: TIMEOUT_MS,
      signal,
    });
  } catch (error) {
    throw mapChildProcessError(error);
  }

  const outputBytes = await validPdfSize(outputPath);
  if (outputBytes > MAX_OUTPUT_BYTES) {
    throw new ProcessorError(413, "OUTPUT_TOO_LARGE");
  }

  if (outputBytes < inputBytes) {
    return {
      outputPath,
      outputBytes,
      inputBytes,
      outcome: "compressed" as const,
    };
  }
  return {
    outputPath: inputPath,
    outputBytes: inputBytes,
    inputBytes,
    outcome: "already_compact" as const,
  };
}

async function validPdfSize(outputPath: string): Promise<number> {
  try {
    const info = await stat(outputPath);
    if (!info.isFile() || info.size <= 0) throw new Error("invalid output");
    const handle = await open(outputPath, "r");
    try {
      const prefix = Buffer.alloc(5);
      await handle.read(prefix, 0, prefix.length, 0);
      if (prefix.toString("ascii") !== "%PDF-") throw new Error("invalid PDF");
    } finally {
      await handle.close();
    }
    return info.size;
  } catch {
    throw new ProcessorError(422, "PROCESSING_FAILED");
  }
}

