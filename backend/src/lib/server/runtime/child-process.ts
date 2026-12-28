import { spawn } from "node:child_process";
import { ProcessorError } from "../contract/errors.js";

type ProcessResult = {
  stdout: Buffer;
  stderr: Buffer;
};

type ProcessOptions = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
  outputLimitBytes?: number;
};

export class ChildProcessError extends Error {
  constructor(
    readonly kind: "unavailable" | "failed" | "timeout" | "cancelled",
    readonly stderr = "",
    options?: ErrorOptions,
  ) {
    super(kind, options);
    this.name = "ChildProcessError";
  }
}

export async function runChildProcess(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  if (options.signal?.aborted) {
    throw new ChildProcessError("cancelled");
  }

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    const maxBytes = options.outputLimitBytes ?? 1024 * 1024;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;

    const collect = (target: Buffer[], chunk: Buffer, total: number) => {
      const available = Math.max(0, maxBytes - total);
      if (available > 0) target.push(chunk.subarray(0, available));
      return total + chunk.length;
    };

    const stopChild = () => {
      if (child.pid === undefined || child.exitCode !== null) return;
      try {
        if (process.platform === "win32") child.kill("SIGKILL");
        else process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      options.signal?.removeEventListener("abort", onAbort);
      callback();
    };

    const stderrText = () => Buffer.concat(stderr).toString("utf8");
    const onAbort = () => {
      stopChild();
      finish(() => reject(new ChildProcessError("cancelled")));
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes = collect(stdout, chunk, stdoutBytes);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes = collect(stderr, chunk, stderrBytes);
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      const kind = error.code === "ENOENT" ? "unavailable" : "failed";
      finish(() => reject(new ChildProcessError(kind, "", { cause: error })));
    });
    child.once("close", (code) => {
      if (code === 0) {
        finish(() =>
          resolve({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }),
        );
        return;
      }
      finish(() => reject(new ChildProcessError("failed", stderrText())));
    });

    options.signal?.addEventListener("abort", onAbort, { once: true });
    timeout = setTimeout(() => {
      stopChild();
      finish(() => reject(new ChildProcessError("timeout", stderrText())));
    }, options.timeoutMs);
  });
}

export function mapChildProcessError(
  error: unknown,
  failedCode = "PROCESSING_FAILED",
): ProcessorError {
  if (error instanceof ProcessorError) return error;
  if (!(error instanceof ChildProcessError)) return new ProcessorError(422, failedCode, { cause: error });
  switch (error.kind) {
    case "unavailable":
      return new ProcessorError(501, "ENGINE_NOT_READY", { cause: error });
    case "timeout":
      return new ProcessorError(504, "PROCESSING_TIMEOUT", { cause: error });
    case "cancelled":
      return new ProcessorError(499, "PROCESSING_CANCELLED", { cause: error });
    case "failed":
      return new ProcessorError(422, failedCode, { cause: error });
  }
}
