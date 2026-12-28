import { mkdir, open, rename, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ProcessorError } from "../../contract/errors.js";
import { findBinary, isolatedEnvironment } from "../../runtime/binary.js";
import { mapChildProcessError, runChildProcess } from "../../runtime/child-process.js";
import {
  configureWideXlsxPrinting,
  officeFormat,
  validateOfficeArchive,
} from "./archive.js";

const TIMEOUT_MS = 100_000;
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;

export async function convertOfficeToPdf(
  inputPath: string,
  jobDirectory: string,
  filename: string,
  signal?: AbortSignal,
) {
  const format = officeFormat(filename);
  await validateOfficeArchive(inputPath, format);
  const binary = await findBinary("soffice");
  const outputDirectory = path.join(jobDirectory, "office-output");
  const profileDirectory = path.join(jobDirectory, "office-profile");
  await mkdir(outputDirectory, { mode: 0o700 });
  await mkdir(profileDirectory, { mode: 0o700 });

  const convertedInput = path.join(jobDirectory, `input.${format}`);
  await rename(inputPath, convertedInput);
  if (format === "xlsx") await configureWideXlsxPrinting(convertedInput);

  const outputPath = path.join(outputDirectory, "input.pdf");
  const args = [
    "--headless",
    "--nologo",
    "--nodefault",
    "--nolockcheck",
    "--nofirststartwizard",
    `-env:UserInstallation=${pathToFileURL(profileDirectory).href}`,
    "--convert-to",
    "pdf",
    "--outdir",
    outputDirectory,
    convertedInput,
  ];
  try {
    await runChildProcess(binary, args, {
      cwd: jobDirectory,
      env: {
        ...isolatedEnvironment(jobDirectory),
        SAL_USE_VCLPLUGIN: "svp",
      },
      timeoutMs: TIMEOUT_MS,
      signal,
      outputLimitBytes: 64 * 1024,
    });
  } catch (error) {
    throw mapChildProcessError(error);
  }

  const outputBytes = await validPdfSize(outputPath);
  if (outputBytes > MAX_OUTPUT_BYTES) {
    throw new ProcessorError(413, "OUTPUT_TOO_LARGE");
  }
  return { outputPath, outputBytes };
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

