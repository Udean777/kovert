import path from "node:path";
import { isRecord, ProcessorError } from "../contract/errors.js";
import type { JobEnvelope, ProcessorConfig, ProcessorOutput } from "../contract/types.js";
import { compressPdf } from "../engines/pdf/compress.js";
import { convertPdfToDocx, convertPdfToXlsx } from "../engines/pdf/interop.js";
import { protectPdf, unlockPdf } from "../engines/pdf/protect.js";
import { convertOfficeToPdf } from "../engines/office/convert.js";
import { processMedia } from "../engines/media/convert.js";

type WithParsedOptions<T> = T extends { options?: unknown }
  ? Omit<T, "options"> & { options: Record<string, unknown> }
  : never;

type ProcessingJob = WithParsedOptions<JobEnvelope>;

type ProcessJobInput = {
  job: ProcessingJob;
  inputPath: string;
  jobDirectory: string;
  password: string;
  config: ProcessorConfig;
  signal?: AbortSignal;
};

export async function processJob({
  job,
  inputPath,
  jobDirectory,
  password,
  config,
  signal,
}: ProcessJobInput): Promise<ProcessorOutput> {
  const options = job.options;
  const filename = job.filename;

  switch (job.tool) {
    case "compress-pdf": {
      requireEnabled(config.compressPdfEnabled);
      if (!exactKeys(options, ["preset"])) throw new ProcessorError(422, "INVALID_OPTIONS");
      const result = await compressPdf(inputPath, jobDirectory, options.preset, signal);
      return {
        ...result,
        outputName: "compressed.pdf",
        mediaType: "application/pdf",
        headers: {
          "x-kovert-input-bytes": String(result.inputBytes),
          "x-kovert-compression-outcome": result.outcome,
        },
      };
    }
    case "protect-pdf": {
      requireEnabled(config.protectPdfEnabled);
      requireNoOptions(options);
      if (!validPassword(password)) throw new ProcessorError(422, "INVALID_OPTIONS");
      const result = await protectPdf(inputPath, jobDirectory, password, signal);
      return { ...result, outputName: "protected.pdf", mediaType: "application/pdf" };
    }
    case "unlock-pdf": {
      requireEnabled(config.pdfInteropEnabled);
      requireNoOptions(options);
      validateFilename(filename);
      if (!validPassword(password)) throw new ProcessorError(422, "INVALID_OPTIONS");
      return unlockPdf(inputPath, jobDirectory, password, filename, signal);
    }
    case "pdf-to-docx": {
      requireEnabled(config.pdfInteropEnabled);
      requireNoOptions(options);
      validateFilename(filename);
      return convertPdfToDocx(inputPath, jobDirectory, filename, signal);
    }
    case "pdf-to-xlsx": {
      requireEnabled(config.pdfInteropEnabled);
      requireNoOptions(options);
      validateFilename(filename);
      return convertPdfToXlsx(inputPath, jobDirectory, filename, signal);
    }
    case "docx-to-pdf":
    case "pptx-to-pdf":
    case "xlsx-to-pdf": {
      requireEnabled(config.officeToPdfEnabled);
      validateFilename(filename);
      const expectedExtension = {
        "docx-to-pdf": ".docx",
        "pptx-to-pdf": ".pptx",
        "xlsx-to-pdf": ".xlsx",
      }[job.tool];
      if (!filename.toLowerCase().endsWith(expectedExtension)) {
        throw new ProcessorError(415, "UNSUPPORTED_FILE_TYPE");
      }
      const result = await convertOfficeToPdf(inputPath, jobDirectory, filename, signal);
      return {
        ...result,
        outputName: `${path.parse(filename).name}.pdf`,
        mediaType: "application/pdf",
      };
    }
    case "extract-audio":
    case "video-to-gif":
    case "compress-video":
    case "convert-video":
    case "convert-audio":
    case "trim-video":
    case "mute-video": {
      requireEnabled(config.mediaFfmpegEnabled);
      validateFilename(filename);
      return processMedia(job.tool, inputPath, jobDirectory, filename, options, signal);
    }
    case "pipeline-probe":
      requireEnabled(config.pipelineProbeEnabled);
      return processProbe(inputPath, options, signal);
    default:
      return assertNever(job);
  }
}

function assertNever(job: never): never {
  void job;
  throw new ProcessorError(422, "TOOL_UNSUPPORTED");
}

function processProbe(
  inputPath: string,
  options: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ProcessorOutput> {
  const delayMs = options.delayMs ?? 0;
  if (!Number.isInteger(delayMs) || typeof delayMs !== "number" || delayMs < 0 || delayMs > 120_000) {
    throw new ProcessorError(422, "OPTION_OUT_OF_RANGE");
  }
  if (signal?.aborted) return Promise.reject(new ProcessorError(499, "PROCESSING_CANCELLED"));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ProcessorError(499, "PROCESSING_CANCELLED"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve({
        outputPath: inputPath,
        outputName: "probe.bin",
        mediaType: "application/octet-stream",
      });
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function exactKeys(options: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(options).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function requireNoOptions(options: Record<string, unknown>): void {
  if (Object.keys(options).length > 0) throw new ProcessorError(422, "INVALID_OPTIONS");
}

function requireEnabled(enabled: boolean): void {
  if (!enabled) throw new ProcessorError(501, "ENGINE_NOT_READY");
}

function validateFilename(filename: string | undefined): asserts filename is string {
  if (typeof filename !== "string" || filename.length > 120) {
    throw new ProcessorError(422, "INVALID_OPTIONS");
  }
}

function validPassword(password: string): boolean {
  return Boolean(password) && !password.includes("\0") && Buffer.byteLength(password, "utf8") <= 127;
}

export function parseOptions(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new ProcessorError(400, "INVALID_OPTIONS");
  return value;
}
