export class ProcessorError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "ProcessorError";
  }
}

export function errorResponse(status: number, code: string): Response {
  return Response.json(
    { version: 1, error: { code } },
    { status, headers: { "cache-control": "no-store" } },
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
