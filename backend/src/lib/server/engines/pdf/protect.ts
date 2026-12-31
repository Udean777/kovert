import { randomBytes } from "node:crypto";
import { open, stat } from "node:fs/promises";
import path from "node:path";
import { ProcessorError } from "../../contract/errors.js";
import { findBinary, isolatedEnvironment } from "../../runtime/binary.js";
import { ChildProcessError, mapChildProcessError, runChildProcess } from "../../runtime/child-process.js";

const TIMEOUT_MS = 110_000;
const MAX_PASSWORD_BYTES = 127;

export async function protectPdf(
  inputPath: string,
  jobDirectory: string,
  password: string,
  signal?: AbortSignal,
) {
  if (
    !password ||
    password.includes("\0") ||
    Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES
  ) {
    throw new ProcessorError(422, "INVALID_OPTIONS");
  }
  const binary = await findBinary("qpdf");
  const outputPath = path.join(jobDirectory, "protected.pdf");
  const ownerPassword = randomBytes(32).toString("base64url");
  try {
    await runChildProcess(
      binary,
      ["--encrypt", password, ownerPassword, "256", "--", inputPath, outputPath],
      {
        cwd: jobDirectory,
        env: isolatedEnvironment(jobDirectory),
        timeoutMs: TIMEOUT_MS,
        signal,
      },
    );
  } catch (error) {
    throw mapChildProcessError(error);
  }
  const outputBytes = await validPdfSize(outputPath);
  return { outputPath, outputBytes };
}

export async function unlockPdf(
  inputPath: string,
  jobDirectory: string,
  password: string,
  filename: string,
  signal?: AbortSignal,
) {
  if (
    !password ||
    password.includes("\0") ||
    Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES
  ) {
    throw new ProcessorError(422, "INVALID_OPTIONS");
  }
  const binary = await findBinary("qpdf");
  const outputPath = path.join(jobDirectory, "unlocked.pdf");
  try {
    await runChildProcess(
      binary,
      [`--password=${password}`, "--decrypt", "--", inputPath, outputPath],
      {
        cwd: jobDirectory,
        env: isolatedEnvironment(jobDirectory),
        timeoutMs: TIMEOUT_MS,
        signal,
      },
    );
  } catch (error) {
    if (
      error instanceof ChildProcessError &&
      error.kind === "failed" &&
      /invalid password|password/i.test(error.stderr)
    ) {
      throw new ProcessorError(422, "INVALID_PASSWORD", { cause: error });
    }
    throw mapChildProcessError(error);
  }
  const outputBytes = await validPdfSize(outputPath);
  const stem = path.parse(filename).name || "unlocked";
  return {
    outputPath,
    outputBytes,
    outputName: `${stem}-unlocked.pdf`,
    mediaType: "application/pdf",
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

