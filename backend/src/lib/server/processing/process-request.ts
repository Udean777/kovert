import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { errorResponse, isRecord, ProcessorError } from "../contract/errors.js";
import {
  MEDIA_TOOLS,
  OFFICE_TOOLS,
  PDF_CORE_TOOLS,
  PDF_INTEROP_TOOLS,
  processorConfig,
  type JobEnvelope,
  type UntrustedJobEnvelope,
  type ProcessorConfig,
} from "../contract/types.js";
import { parseOptions, processJob } from "./process-job.js";

const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_MEDIA_INPUT_BYTES = 100 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;
const JOB_ID_PATTERN = /^[0-9a-f-]{36}$/u;

export async function handleProcessRequest(
  request: Request,
  config: ProcessorConfig = processorConfig(),
): Promise<Response> {
  const startedAt = performance.now();
  if (request.headers.get("x-kovert-contract-version") !== "1") {
    return errorResponse(400, "CONTRACT_VERSION_UNSUPPORTED");
  }

  const job = decodeJobEnvelope(request.headers.get("x-kovert-job"));
  if (!job) return errorResponse(400, "INVALID_JOB_ENVELOPE");
  if (job.tool === "pipeline-probe" && !config.pipelineProbeEnabled) {
    return errorResponse(404, "TOOL_NOT_FOUND");
  }
  if (!isSupportedTool(job)) return errorResponse(422, "TOOL_UNSUPPORTED");

  const contentLengthHeader = request.headers.get("content-length");
  if (!contentLengthHeader || !/^\d+$/u.test(contentLengthHeader)) {
    return errorResponse(411, "CONTENT_LENGTH_REQUIRED");
  }
  const declaredSize = Number(contentLengthHeader);
  const inputLimit = MEDIA_TOOLS.has(job.tool) ? MAX_MEDIA_INPUT_BYTES : MAX_INPUT_BYTES;
  if (!Number.isSafeInteger(declaredSize) || declaredSize <= 0 || declaredSize > inputLimit) {
    return errorResponse(413, "INPUT_TOO_LARGE");
  }

  const jobDirectory = await mkdtemp(path.join(tmpdir(), "kovert-"));
  try {
    const inputPath = path.join(jobDirectory, "input.bin");
    const upload = await saveRequestBody(request, inputPath, inputLimit, declaredSize);
    if (upload instanceof Response) return upload;

    if (
      (PDF_CORE_TOOLS.has(job.tool) || PDF_INTEROP_TOOLS.has(job.tool)) &&
      !upload.prefix.toString("ascii").startsWith("%PDF-")
    ) {
      return errorResponse(415, "FILE_CONTENT_MISMATCH");
    }
    if (OFFICE_TOOLS.has(job.tool) && !upload.prefix.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
      return errorResponse(415, "FILE_CONTENT_MISMATCH");
    }

    let options: Record<string, unknown>;
    try {
      options = parseOptions(job.options);
    } catch (error) {
      if (error instanceof ProcessorError) return errorResponse(error.status, error.code);
      throw error;
    }
    const normalizedJob = { ...job, options };
    let output;
    try {
      output = await processJob({
        job: normalizedJob,
        inputPath,
        jobDirectory,
        password: request.headers.get("x-kovert-pdf-password") ?? "",
        config,
        signal: request.signal,
      });
    } catch (error) {
      if (error instanceof ProcessorError) return errorResponse(error.status, error.code);
      return errorResponse(422, "PROCESSING_FAILED");
    }

    const outputBytes = await readFile(output.outputPath);
    if (outputBytes.byteLength > MAX_OUTPUT_BYTES) {
      return errorResponse(413, "OUTPUT_TOO_LARGE");
    }
    const headers = new Headers({
      "cache-control": "no-store",
      "content-type": output.mediaType,
      "content-length": String(outputBytes.byteLength),
      "x-kovert-output-name": output.outputName,
      "x-kovert-output-bytes": String(outputBytes.byteLength),
      "x-kovert-compute-ms": String(Math.max(1, Math.floor(performance.now() - startedAt))),
    });
    for (const [name, value] of Object.entries(output.headers ?? {})) {
      headers.set(name, value);
    }
    return new Response(new Uint8Array(outputBytes), { headers });
  } catch (error) {
    if (error instanceof ProcessorError) return errorResponse(error.status, error.code);
    if (request.signal.aborted) return errorResponse(499, "PROCESSING_CANCELLED");
    return errorResponse(400, "UPLOAD_INCOMPLETE");
  } finally {
    await rm(jobDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function saveRequestBody(
  request: Request,
  inputPath: string,
  inputLimit: number,
  declaredSize: number,
): Promise<{ total: number; prefix: Buffer } | Response> {
  const handle = await open(inputPath, "w", 0o600);
  let total = 0;
  const prefixParts: Buffer[] = [];
  let prefixBytes = 0;
  try {
    if (request.body) {
      const reader = request.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const bytes = Buffer.from(value);
          total += bytes.byteLength;
          if (total > inputLimit || total > declaredSize) {
            return errorResponse(413, "INPUT_TOO_LARGE");
          }
          if (prefixBytes < 8) {
            const prefix = bytes.subarray(0, 8 - prefixBytes);
            prefixParts.push(prefix);
            prefixBytes += prefix.byteLength;
          }
          await handle.writeFile(bytes);
        }
      } finally {
        reader.releaseLock();
      }
    }
  } catch (error) {
    if (request.signal.aborted) return errorResponse(499, "PROCESSING_CANCELLED");
    return errorResponse(400, "UPLOAD_INCOMPLETE");
  } finally {
    await handle.close();
  }
  if (total !== declaredSize) return errorResponse(400, "CONTENT_LENGTH_MISMATCH");
  return { total, prefix: Buffer.concat(prefixParts) };
}

function decodeJobEnvelope(value: string | null): UntrustedJobEnvelope | undefined {
  if (!value || value.length > 8192 || !/^[A-Za-z0-9_-]+={0,2}$/u.test(value)) return undefined;
  try {
    const payload: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (
      !isRecord(payload) ||
      payload.version !== 1 ||
      typeof payload.jobId !== "string" ||
      !JOB_ID_PATTERN.test(payload.jobId) ||
      typeof payload.tool !== "string"
    ) {
      return undefined;
    }
    if (payload.filename !== undefined && typeof payload.filename !== "string") return undefined;
    return {
      version: 1,
      jobId: payload.jobId,
      tool: payload.tool,
      ...(typeof payload.filename === "string" ? { filename: payload.filename } : {}),
      ...(payload.options === undefined ? {} : { options: payload.options }),
    };
  } catch {
    return undefined;
  }
}

function isSupportedTool(job: UntrustedJobEnvelope): job is JobEnvelope {
  return job.tool === "pipeline-probe" || PDF_CORE_TOOLS.has(job.tool) ||
    PDF_INTEROP_TOOLS.has(job.tool) || OFFICE_TOOLS.has(job.tool) || MEDIA_TOOLS.has(job.tool);
}

export const healthResponse = () =>
  Response.json({ ok: true, contractVersion: 1 }, { headers: { "cache-control": "no-store" } });
