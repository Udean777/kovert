import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as XLSX from "xlsx";

const execFileAsync = promisify(execFile);
const gatewayUrl = process.env.KOVERT_GATEWAY_URL ??
  "https://kovert-gateway-staging.sajudinmaruf.workers.dev";
const selectedTools = new Set(process.argv.slice(2));
const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "kovert-ts-staging-"));

type CreatedJob = {
  jobId: string;
  uploadToken: string;
  accessToken: string;
  uploadHref: string;
  statusHref: string;
};

try {
  await assertHealth();

  if (selectedTools.size === 0 || selectedTools.has("compress-pdf")) {
    const pdf = await makePdf();
    await runJob("compress-pdf", "migration-smoke.pdf", "application/pdf", pdf, { preset: "ebook" });
  }

  if (selectedTools.size === 0 || selectedTools.has("xlsx-to-pdf")) {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([["Kovert TypeScript staging"], ["Workbook fixture"]]),
      "Summary",
    );
    const xlsx = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
    await runJob(
      "xlsx-to-pdf",
      "migration-smoke.xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      xlsx,
      {},
    );
  }

  if (selectedTools.size === 0 || selectedTools.has("convert-audio")) {
    const audioPath = path.join(temporaryDirectory, "tone.wav");
    await execFileAsync("ffmpeg", [
      "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", audioPath,
    ]);
    await runJob("convert-audio", "tone.wav", "audio/wav", await readFile(audioPath), {
      format: "mp3",
      bitrate: "128k",
    });
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}

async function assertHealth(): Promise<void> {
  const response = await fetch(`${gatewayUrl}/healthz`);
  if (!response.ok) throw new Error(`Gateway health failed: HTTP ${response.status}`);
}

async function runJob(
  tool: string,
  filename: string,
  mimeType: string,
  input: Uint8Array,
  options: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(`${gatewayUrl}/v1/jobs`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": `kovert-ts-${tool}-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({ tool, filename, mimeType, size: input.byteLength, options }),
  });
  const body = await response.json() as CreatedJob & { error?: { code?: string } };
  if (response.status !== 201) throw new Error(`${tool} create failed: ${response.status} ${body.error?.code ?? "unknown"}`);

  try {
    const upload = await fetch(`${gatewayUrl}${body.uploadHref}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${body.uploadToken}`,
        "content-type": mimeType,
        "content-length": String(input.byteLength),
        "x-kovert-file-size": String(input.byteLength),
      },
      body: input,
    });
    if (upload.status !== 200) throw new Error(`${tool} upload failed: HTTP ${upload.status}`);

    const submit = await fetch(`${gatewayUrl}${body.statusHref}/submit`, {
      method: "POST",
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    if (submit.status !== 202) throw new Error(`${tool} submit failed: HTTP ${submit.status}`);

    const deadline = Date.now() + 180_000;
    let state = "queued";
    let outputName = "";
    let outputBytes = 0;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const statusResponse = await fetch(`${gatewayUrl}${body.statusHref}`, {
        headers: { authorization: `Bearer ${body.accessToken}` },
      });
      const status = await statusResponse.json() as {
        state: string;
        output?: { name: string; bytes: number } | null;
        error?: { code?: string } | null;
      };
      state = status.state;
      if (state === "failed") throw new Error(`${tool} failed: ${status.error?.code ?? "unknown"}`);
      if (state === "completed" && status.output) {
        outputName = status.output.name;
        outputBytes = status.output.bytes;
        break;
      }
    }
    if (state !== "completed") throw new Error(`${tool} timed out in state ${state}`);

    const download = await fetch(`${gatewayUrl}${body.statusHref}/download`, {
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    if (!download.ok) throw new Error(`${tool} download failed: HTTP ${download.status}`);
    const output = new Uint8Array(await download.arrayBuffer());
    if (output.byteLength !== outputBytes) throw new Error(`${tool} output size mismatch`);
    if (["compress-pdf", "xlsx-to-pdf"].includes(tool) &&
      String.fromCharCode(...output.subarray(0, 5)) !== "%PDF-") {
      throw new Error(`${tool} output signature mismatch`);
    }
    if (tool === "convert-audio" && String.fromCharCode(...output.subarray(0, 3)) !== "ID3") {
      throw new Error(`${tool} output signature mismatch`);
    }
    console.log(`${tool}: completed, ${outputName}, ${outputBytes} bytes`);
  } finally {
    const deletion = await fetch(`${gatewayUrl}${body.statusHref}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    if (deletion.status !== 200) throw new Error(`${tool} cleanup failed: HTTP ${deletion.status}`);
  }
}

async function makePdf(): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  const page = document.addPage();
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText("Kovert TypeScript staging fixture", { x: 40, y: 740, font, size: 16 });
  return document.save();
}
