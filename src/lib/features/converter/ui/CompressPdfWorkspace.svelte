<script lang="ts">
  import {
    AlertCircle,
    ArrowLeft,
    Check,
    FileText,
    Minimize2,
    Server,
    Upload,
    X,
  } from "@lucide/svelte";
  import { getContext } from "svelte";
  import {
    PREFERENCES_CONTEXT,
    type Preferences,
  } from "$lib/features/preferences/preferences-context";
  import { formatBytes } from "../shared/files";
  import ProcessingProgressCard from "./ProcessingProgressCard.svelte";
  import WorkspaceResultCard from "./WorkspaceResultCard.svelte";
  import { syncStageHistory } from "../shared/stage-history.svelte";

  const API = import.meta.env.VITE_GATEWAY_URL?.replace(/\/$/u, "") ?? "";
  const preferences = getContext<Preferences>(PREFERENCES_CONTEXT);
  const isId = $derived(preferences.language === "id");

  let file = $state<File | null>(null);
  let preset = $state<"screen" | "ebook" | "printer">("ebook");
  let busy = $state(false);
  let activeStep = $state(0);
  let progressPercent = $state(0);
  let elapsedSeconds = $state(0);
  let draggingZone = $state(false);
  let error = $state("");
  let resultSummary = $state("");
  let resultStat = $state("");
  let downloadUrl = $state("");
  let outputName = $state("compressed.pdf");
  let outputSize = $state(0);

  const copy = $derived(
    isId
      ? {
          back: "Semua alat",
          category: "PDF",
          title: "Kompres PDF",
          description:
            "Perkecil ukuran PDF di server. File dihapus otomatis setelah 15 menit.",
          serverBadge: "Diproses di server, dihapus otomatis",
          select: "Pilih file PDF",
          orDrop: "atau seret file PDF ke sini (maks. 25 MB)",
          presetLabel: "Pilih tingkat kompresi",
          presets: [
            {
              id: "screen" as const,
              name: "Layar",
              desc: "Ukuran paling kecil, cocok untuk web & chat.",
            },
            {
              id: "ebook" as const,
              name: "Ebook",
              desc: "Seimbang antara ukuran dan ketajaman.",
            },
            {
              id: "printer" as const,
              name: "Cetak",
              desc: "Kualitas tinggi untuk dokumen siap cetak.",
            },
          ],
          run: "Kompres PDF",
          remove: "Hapus file",
          processingTitle: "Mengompres PDF…",
          processingSub: "Biarkan tab ini tetap terbuka sampai selesai.",
          steps: [
            { id: "upload", label: "Mengunggah PDF" },
            { id: "queue", label: "Masuk antrean server" },
            { id: "compress", label: "Mengompres dokumen" },
            { id: "download", label: "Menyiapkan hasil unduhan" },
          ],
          readyBadge: "Siap diunduh",
          readyTitle: "PDF selesai dikompres",
          download: "Unduh PDF",
          downloadFile: "Unduh",
          again: "Kompres PDF lain",
          missing: "Pilih file PDF terlebih dahulu.",
          tooLarge: "Ukuran PDF melebihi batas 25 MB.",
          unavailable: "Layanan server belum dikonfigurasi.",
          rateLimited: "Batas server tercapai. Coba lagi nanti.",
          failed: "PDF tidak dapat dikompres. Periksa file dan coba lagi.",
          compact: "File sudah ringkas. File asli dipertahankan.",
          reduced: (percent: number) => `Ukuran berkurang ${percent}%.`,
        }
      : {
          back: "All tools",
          category: "PDF",
          title: "Compress PDF",
          description:
            "Reduce PDF size on our server. Files are deleted automatically after 15 minutes.",
          serverBadge: "Processed on server, deleted automatically",
          select: "Select PDF file",
          orDrop: "or drop a PDF file here (max 25 MB)",
          presetLabel: "Compression level",
          presets: [
            {
              id: "screen" as const,
              name: "Screen",
              desc: "Smallest file size for web and sharing.",
            },
            {
              id: "ebook" as const,
              name: "Ebook",
              desc: "Balanced size and visual clarity.",
            },
            {
              id: "printer" as const,
              name: "Printer",
              desc: "High quality for print-ready documents.",
            },
          ],
          run: "Compress PDF",
          remove: "Remove file",
          processingTitle: "Compressing PDF…",
          processingSub: "Keep this tab open until processing finishes.",
          steps: [
            { id: "upload", label: "Uploading PDF" },
            { id: "queue", label: "Queued on server" },
            { id: "compress", label: "Compressing document" },
            { id: "download", label: "Preparing download" },
          ],
          readyBadge: "Ready to download",
          readyTitle: "Your compressed PDF is ready",
          download: "Download PDF",
          downloadFile: "Download",
          again: "Compress another PDF",
          missing: "Choose a PDF file first.",
          tooLarge: "PDF exceeds the 25 MB limit.",
          unavailable: "Server service is not configured.",
          rateLimited: "Server limit reached. Try again shortly.",
          failed: "Couldn't compress this PDF. Check the file and try again.",
          compact: "Already compact. Original file kept.",
          reduced: (percent: number) => `File size reduced by ${percent}%.`,
        },
  );

  function clearDownload() {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = "";
    resultSummary = "";
    resultStat = "";
    outputSize = 0;
  }

  function pickFile(picked: File | null) {
    if (!picked) return;
    if (picked.type !== "application/pdf" && !/\.pdf$/i.test(picked.name)) {
      error = copy.failed;
      return;
    }
    if (picked.size > 25 * 1024 * 1024) {
      error = copy.tooLarge;
      return;
    }
    file = picked;
    error = "";
    clearDownload();
  }

  async function compress() {
    if (!file || busy) {
      error = copy.missing;
      return;
    }
    if (!API) {
      error = copy.unavailable;
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      error = copy.tooLarge;
      return;
    }

    busy = true;
    error = "";
    clearDownload();
    activeStep = 0;
    progressPercent = 15;
    elapsedSeconds = 0;
    let objectUrl = "";

    const timer = setInterval(() => {
      elapsedSeconds += 1;
      if (activeStep === 2 && progressPercent < 86) {
        progressPercent += 2;
      }
    }, 1000);

    try {
      const key = crypto.randomUUID();
      const createdResponse = await fetch(`${API}/v1/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({
          tool: "compress-pdf",
          filename: file.name,
          mimeType: "application/pdf",
          size: file.size,
          options: { preset },
        }),
      });
      const job = await createdResponse.json();
      if (!createdResponse.ok) {
        throw new Error(
          createdResponse.status === 429 ? "rate-limited" : "create failed",
        );
      }

      const uploaded = await fetch(`${API}${job.uploadHref}`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${job.uploadToken}`,
          "x-kovert-file-size": String(file.size),
          "content-type": "application/pdf",
        },
        body: file,
      });
      if (!uploaded.ok) throw new Error("upload failed");

      activeStep = 1;
      progressPercent = 38;

      const submitted = await fetch(`${API}/v1/jobs/${job.jobId}/submit`, {
        method: "POST",
        headers: { authorization: `Bearer ${job.accessToken}` },
      });
      if (!submitted.ok) throw new Error("submit failed");

      let result: { state?: string; output?: { href?: string; name?: string; bytes?: number }; error?: { code?: string } } | undefined;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const response = await fetch(`${API}${job.statusHref}`, {
          headers: { authorization: `Bearer ${job.accessToken}` },
        });
        result = await response.json();
        if (result?.state === "processing" && activeStep < 2) {
          activeStep = 2;
          progressPercent = 60;
        }
        if (result?.state === "completed" || result?.state === "failed") break;
      }
      if (result?.state !== "completed" || !result.output?.href)
        throw new Error("processing failed");

      activeStep = 3;
      progressPercent = 90;

      const downloaded = await fetch(`${API}${result.output.href}`, {
        headers: { authorization: `Bearer ${job.accessToken}` },
      });
      if (!downloaded.ok) throw new Error("download failed");
      const blob = await downloaded.blob();
      objectUrl = URL.createObjectURL(blob);
      downloadUrl = objectUrl;
      outputName = result.output.name || "compressed.pdf";
      outputSize = Number(result.output.bytes ?? blob.size);
      progressPercent = 100;

      if (outputSize >= file.size) {
        resultSummary = copy.compact;
        resultStat = formatBytes(outputSize);
      } else {
        const pct = Math.max(1, Math.round((1 - outputSize / file.size) * 100));
        resultSummary = copy.reduced(pct);
        resultStat = `${formatBytes(file.size)} → ${formatBytes(outputSize)} (-${pct}%)`;
      }
    } catch (cause) {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      error =
        cause instanceof Error && cause.message === "rate-limited"
          ? copy.rateLimited
          : copy.failed;
    } finally {
      clearInterval(timer);
      busy = false;
    }
  }

  function reset() {
    file = null;
    error = "";
    clearDownload();
  }

  syncStageHistory(
    () => (busy ? "workspace" : downloadUrl ? "complete" : file ? "workspace" : "upload"),
    (target) => {
      if (busy) return;
      if (target === "workspace") {
        clearDownload();
        error = "";
      } else if (target === "upload") {
        reset();
      }
    },
  );

  $effect(() => () => {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  });
</script>

<section
  class="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 py-10 sm:px-6 sm:py-14"
  aria-labelledby="compress-pdf-title"
>
  <header class="mb-7 text-center">
    <div class="mb-5">
      <a
        href="/"
        class="inline-flex items-center gap-1.5 rounded-lg text-xs font-semibold text-text-muted no-underline transition-colors duration-150 hover:text-text-primary"
      >
        <ArrowLeft size={14} aria-hidden="true" />
        <span>{copy.back}</span>
      </a>
    </div>

    <div class="mb-3 flex justify-center">
      <span
        class="inline-flex items-center gap-2 rounded-full bg-cat-pdf-bg px-3.5 py-1 text-xs font-semibold text-cat-pdf-fg"
      >
        <FileText size={14} aria-hidden="true" />
        <span>{copy.category}</span>
      </span>
    </div>

    <h1
      id="compress-pdf-title"
      class="m-0 text-[clamp(1.75rem,3.5vw,2.4rem)] font-extrabold leading-[1.15] tracking-[-0.025em] text-text-primary"
    >
      {copy.title}
    </h1>
    <p class="mx-auto mt-2.5 mb-0 max-w-lg text-sm leading-6 text-text-muted sm:text-base">
      {copy.description}
    </p>
  </header>

  {#if busy}
    <ProcessingProgressCard
      title={copy.processingTitle}
      subtitle={copy.processingSub}
      steps={copy.steps}
      activeStepIndex={activeStep}
      percent={progressPercent}
      {elapsedSeconds}
    />
  {:else if downloadUrl}
    <WorkspaceResultCard
      badgeLabel={copy.readyBadge}
      title={copy.readyTitle}
      summary={resultSummary}
      highlightStat={resultStat}
      primaryDownloadLabel={copy.download}
      primaryDownloadHref={downloadUrl}
      primaryDownloadName={outputName}
      files={[{ name: outputName, size: outputSize, href: downloadUrl }]}
      downloadFileLabel={copy.downloadFile}
      resetLabel={copy.again}
      onReset={reset}
    />
  {:else if !file}
    <div
      role="region"
      aria-label={copy.select}
      ondragenter={(event) => {
        event.preventDefault();
        draggingZone = true;
      }}
      ondragover={(event) => {
        event.preventDefault();
        draggingZone = true;
      }}
      ondragleave={() => {
        draggingZone = false;
      }}
      ondrop={(event) => {
        event.preventDefault();
        draggingZone = false;
        pickFile(event.dataTransfer?.files?.[0] ?? null);
      }}
      class="animate-stage-in flex flex-col items-center rounded-2xl border-2 border-dashed p-8 text-center transition-colors duration-150 sm:p-11 {draggingZone
        ? 'border-primary bg-primary-soft'
        : 'border-border bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_12px_rgba(0,0,0,0.03)]'}"
    >
      <label
        class="inline-flex min-h-14 cursor-pointer items-center justify-center gap-2.5 rounded-xl bg-primary-control px-8 py-3.5 text-base font-bold text-primary-foreground shadow-[0_4px_14px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary"
      >
        <Upload size={20} aria-hidden="true" />
        <span>{copy.select}</span>
        <input
          class="sr-only"
          type="file"
          accept="application/pdf,.pdf"
          onchange={(event) => {
            pickFile(event.currentTarget.files?.[0] ?? null);
            event.currentTarget.value = "";
          }}
        />
      </label>
      <p class="mt-4 mb-0 text-sm font-medium text-text-muted">
        {copy.orDrop}
      </p>
    </div>

    {#if error}
      <p
        class="mt-4 flex items-center gap-2 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm font-medium text-danger"
        role="alert"
      >
        <AlertCircle size={16} class="shrink-0" aria-hidden="true" />
        <span>{error}</span>
      </p>
    {/if}
  {:else}
    <div
      class="animate-stage-in rounded-2xl border border-border bg-surface p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_12px_rgba(0,0,0,0.03)] sm:p-6"
    >
      <div
        class="flex items-center gap-3 rounded-xl border border-border bg-surface-subtle p-3.5"
      >
        <span
          class="grid size-11 shrink-0 place-items-center rounded-xl bg-cat-pdf-bg text-cat-pdf-fg"
        >
          <FileText size={20} aria-hidden="true" />
        </span>
        <div class="min-w-0 flex-1">
          <p
            class="m-0 truncate text-sm font-bold text-text-primary"
            title={file.name}
          >
            {file.name}
          </p>
          <p class="mt-0.5 mb-0 text-xs font-medium text-text-muted tabular-nums">
            {formatBytes(file.size)}
          </p>
        </div>
        <button
          type="button"
          aria-label={copy.remove}
          onclick={reset}
          class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-colors duration-150 hover:border-danger/50 hover:bg-danger-soft hover:text-danger"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div class="mt-5">
        <p class="m-0 mb-2.5 text-sm font-bold text-text-primary">
          {copy.presetLabel}
        </p>
        <div class="grid gap-2.5 sm:grid-cols-3" role="radiogroup" aria-label={copy.presetLabel}>
          {#each copy.presets as item (item.id)}
            {@const selected = preset === item.id}
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              onclick={() => (preset = item.id)}
              class="flex flex-col items-start rounded-xl border p-3.5 text-left transition-colors duration-150 {selected
                ? 'border-primary bg-primary-soft'
                : 'border-border bg-surface-subtle hover:border-primary/40'}"
            >
              <span class="flex w-full items-center justify-between gap-2">
                <span class="text-sm font-bold text-text-primary">
                  {item.name}
                </span>
                {#if selected}
                  <Check size={16} class="text-primary-control" aria-hidden="true" />
                {/if}
              </span>
              <span class="mt-1 text-xs leading-5 text-text-muted">
                {item.desc}
              </span>
            </button>
          {/each}
        </div>
      </div>

      {#if error}
        <p
          class="mt-4 flex items-center gap-2 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm font-medium text-danger"
          role="alert"
        >
          <AlertCircle size={16} class="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      {/if}

      <button
        type="button"
        disabled={busy || !file}
        onclick={compress}
        class="mt-6 inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-6 py-3.5 text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary disabled:opacity-50 disabled:shadow-none"
      >
        <Minimize2 size={19} aria-hidden="true" />
        <span>{copy.run}</span>
      </button>
    </div>
  {/if}

  <p
    class="mt-6 flex items-center justify-center gap-1.5 text-xs font-medium text-text-muted"
  >
    <Server size={14} class="text-primary-control" aria-hidden="true" />
    <span>{copy.serverBadge}</span>
  </p>
</section>
