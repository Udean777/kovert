import { access } from "node:fs/promises";
import path from "node:path";
import { ProcessorError } from "../contract/errors.js";

export async function findBinary(name: string): Promise<string> {
  const directories = (process.env.PATH ?? "").split(path.delimiter);
  for (const directory of directories) {
    if (!directory) continue;
    const candidate = path.join(directory, name);
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Keep searching PATH.
    }
  }
  throw new ProcessorError(501, "ENGINE_NOT_READY");
}

export function isolatedEnvironment(directory: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: directory,
    TMPDIR: directory,
    ...(process.env.SAL_USE_VCLPLUGIN
      ? { SAL_USE_VCLPLUGIN: process.env.SAL_USE_VCLPLUGIN }
      : {}),
  };
}
