<script lang="ts">
  import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
  import {
    AlertCircle,
    ArrowLeft,
    Check,
    Copy,
    FileSearch,
    ScanText,
    ShieldCheck,
    Upload,
    X,
  } from "@lucide/svelte";
  import { getContext } from "svelte";
  import {
    PREFERENCES_CONTEXT,
    type Preferences,
  } from "$lib/features/preferences/preferences-context";
  import { formatBytes, removeExtension } from "../shared/files";
  import { syncStageHistory } from "../shared/stage-history.svelte";
  import ProcessingProgressCard from "./ProcessingProgressCard.svelte";
  import WorkspaceResultCard from "./WorkspaceResultCard.svelte";

  type OcrLang = "eng" | "ind" | "eng+ind";
  const MAX_OCR_PAGES = 5;
  const MAX_FILE_BYTES = 25 * 1024 * 1024;

  const preferences = getContext<Preferences>(PREFERENCES_CONTEXT);
  const isId = $derived(preferences.language === "id");

  let file = $state<File | null>(null);
  let ocrLang = $state<OcrLang>("eng+ind");
  let busy = $state(false);
  let activeStep = $state(0);
  let progressPercent = $state(0);
  let elapsedSeconds = $state(0);
  let draggingZone = $state(false);
  let error = $state("");
  let extractedText = $state("");
  let downloadUrl = $state("");
  let outputName = $state("ocr-text.txt");
  let outputSize = $state(0);
  let resultStat = $state("");
  let copied = $state(false);

  const copy = $derived(
    isId
      ? {
          back: "Semua alat",
          category: "PDF & Gambar",
          title: "OCR PDF & Gambar ke Teks",
          subtitle:
            "Ekstrak teks dari PDF hasil pindai (hingga 5 halaman) atau foto/screenshot langsung di browser.",
          localBadge: "Diproses lokal di perangkat Anda (model bahasa diunduh sekali)",
          select: "Pilih PDF atau Gambar",
          orDrop: "atau seret PDF, JPG, PNG, atau WebP ke sini (maks. 25 MB)",
          remove: "Hapus file",
          langLabel: "Bahasa teks pada dokumen",
          run: "Mulai OCR",
          processingTitle: "Membaca teks dengan OCR…",
          processingSub:
            "Penggunaan pertama mengunduh model bahasa ke browser Anda.",
          steps: [
            { id: "prepare", label: "Menyiapkan halaman / gambar" },
            { id: "load", label: "Memuat mesin OCR" },
            { id: "recognize", label: "Mengenali teks dokumen" },
          ],
          readyBadge: "Siap diunduh",
          readyTitle: "Teks berhasil diekstrak",
          readySummary: "Anda dapat langsung menyalin teks atau mengunduhnya sebagai .txt.",
          download: "Unduh TXT",
          downloadFile: "Unduh",
          again: "OCR file lain",
          previewHeading: "Hasil teks OCR",
          copyText: "Salin teks",
          copied: "Tersalin",
          tooLarge: "Ukuran file melebihi batas 25 MB.",
          noText: "Tidak ada teks yang berhasil dikenali pada file ini.",
          failed: "Gagal menjalankan OCR. Periksa file lalu coba lagi.",
        }
      : {
          back: "All tools",
          category: "PDF & Image",
          title: "OCR PDF & Image to Text",
          subtitle:
            "Extract text from scanned PDFs (up to 5 pages) or images locally in your browser.",
          localBadge: "Processed locally on your device (language data cached once)",
          select: "Select PDF or Image",
          orDrop: "or drop a PDF, JPG, PNG, or WebP file here (max 25 MB)",
          remove: "Remove file",
          langLabel: "Document text language",
          run: "Run OCR",
          processingTitle: "Recognizing text with OCR…",
          processingSub:
            "The first run downloads language data into your browser cache.",
          steps: [
            { id: "prepare", label: "Preparing pages / image" },
            { id: "load", label: "Loading OCR engine" },
            { id: "recognize", label: "Recognizing text" },
          ],
          readyBadge: "Ready to download",
          readyTitle: "Text extraction complete",
          readySummary: "Copy the extracted text below or download it as a .txt file.",
          download: "Download TXT",
          downloadFile: "Download",
          again: "OCR another file",
          previewHeading: "Extracted text",
          copyText: "Copy text",
          copied: "Copied",
          tooLarge: "File exceeds the 25 MB limit.",
          noText: "No readable text was detected in this file.",
          failed: "OCR failed. Check the file and try again.",
        },
  );

  function clearOutput() {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = "";
    extractedText = "";
    outputName = "ocr-text.txt";
    outputSize = 0;
    resultStat = "";
    copied = false;
  }

  function pickFile(picked: File | null) {
    if (!picked) return;
    const ok =
      picked.type === "application/pdf" ||
      picked.type.startsWith("image/") ||
      /\.(pdf|jpe?g|png|webp|bmp)$/i.test(picked.name);
    if (!ok) {
      error = copy.failed;
      return;
    }
    if (picked.size <= 0 || picked.size > MAX_FILE_BYTES) {
      error = copy.tooLarge;
      return;
    }
    file = picked;
    error = "";
    clearOutput();
  }

  async function renderPdfPagesToBlobs(pdfFile: File): Promise<{ blobs: Blob[]; totalPages: number }> {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(await pdfFile.arrayBuffer()),
    });
    const doc = await loadingTask.promise;
    const totalPages = doc.numPages;
    const limit = Math.min(totalPages, MAX_OCR_PAGES);
    const blobs: Blob[] = [];

    try {
      for (let pageNum = 1; pageNum <= limit; pageNum += 1) {
        const page = await doc.getPage(pageNum);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(
          2,
          2400 / Math.max(baseViewport.width, baseViewport.height, 1),
        );
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas unavailable");
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("render failed"))),
            "image/png",
          );
        });
        blobs.push(blob);
      }
    } finally {
      await loadingTask.destroy();
    }

    return { blobs, totalPages };
  }

  async function runOcr() {
    if (!file || busy) return;
    busy = true;
    error = "";
    clearOutput();
    activeStep = 0;
    progressPercent = 8;
    elapsedSeconds = 0;

    const timer = setInterval(() => {
      elapsedSeconds += 1;
    }, 1000);

    let worker: { recognize: (image: Blob) => Promise<{ data: { text: string } }>; terminate: () => Promise<unknown> } | null = null;

    try {
      const isPdf =
        file.type === "application/pdf" || /\.pdf$/i.test(file.name);
      const inputs = isPdf
        ? await renderPdfPagesToBlobs(file)
        : { blobs: [file], totalPages: 1 };

      activeStep = 1;
      progressPercent = 20;

      const { createWorker } = await import("tesseract.js");
      let currentPageIdx = 0;
      const pageCount = inputs.blobs.length;

      worker = await createWorker(ocrLang, 1, {
        logger: (info: { status?: string; progress?: number }) => {
          if (info.status === "recognizing text" && typeof info.progress === "number") {
            activeStep = 2;
            const overall =
              ((currentPageIdx + info.progress) / Math.max(1, pageCount)) * 75;
            progressPercent = Math.min(98, Math.round(22 + overall));
          }
        },
      });

      activeStep = 2;
      const chunks: string[] = [];
      for (let i = 0; i < pageCount; i += 1) {
        currentPageIdx = i;
        const res = await worker.recognize(inputs.blobs[i]);
        const cleaned = res.data.text.trim();
        if (cleaned) {
          chunks.push(
            pageCount > 1 ? `--- ${isId ? "Halaman" : "Page"} ${i + 1} ---\n${cleaned}` : cleaned,
          );
        }
      }

      const fullText = chunks.join("\n\n").trim();
      if (!fullText) {
        error = copy.noText;
        return;
      }

      const blob = new Blob([fullText], { type: "text/plain;charset=utf-8" });
      extractedText = fullText;
      downloadUrl = URL.createObjectURL(blob);
      outputName = `${removeExtension(file.name)}-ocr.txt`;
      outputSize = blob.size;
      const wordCount = fullText.split(/\s+/u).filter(Boolean).length;
      const pageNote =
        inputs.totalPages > MAX_OCR_PAGES
          ? ` (${MAX_OCR_PAGES}/${inputs.totalPages} ${isId ? "hal." : "pages"})`
          : "";
      resultStat = `${wordCount} ${isId ? "kata" : "words"}${pageNote}`;
      progressPercent = 100;
    } catch {
      error = copy.failed;
    } finally {
      if (worker) {
        await worker.terminate().catch(() => undefined);
      }
      clearInterval(timer);
      busy = false;
    }
  }

  async function copyExtractedText() {
    if (!extractedText) return;
    try {
      await navigator.clipboard.writeText(extractedText);
      copied = true;
      setTimeout(() => {
        copied = false;
      }, 2000);
    } catch {
      copied = false;
    }
  }

  function reset() {
    file = null;
    error = "";
    clearOutput();
  }

  syncStageHistory(
    () =>
      busy
        ? "workspace"
        : downloadUrl
          ? "complete"
          : file
            ? "workspace"
            : "upload",
    (target) => {
      if (busy) return;
      if (target === "workspace") {
        clearOutput();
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
  aria-labelledby="ocr-title"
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
        <ScanText size={14} aria-hidden="true" />
        <span>{copy.category}</span>
      </span>
    </div>

    <h1
      id="ocr-title"
      class="m-0 text-[clamp(1.75rem,3.5vw,2.4rem)] font-extrabold leading-[1.15] tracking-[-0.025em] text-text-primary"
    >
      {copy.title}
    </h1>
    <p class="mx-auto mt-2.5 mb-0 max-w-lg text-sm leading-6 text-text-muted sm:text-base">
      {copy.subtitle}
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
    <div class="space-y-5">
      <WorkspaceResultCard
        badgeLabel={copy.readyBadge}
        title={copy.readyTitle}
        summary={copy.readySummary}
        highlightStat={resultStat}
        primaryDownloadLabel={copy.download}
        primaryDownloadHref={downloadUrl}
        primaryDownloadName={outputName}
        files={[{ name: outputName, size: outputSize, href: downloadUrl }]}
        downloadFileLabel={copy.downloadFile}
        resetLabel={copy.again}
        onReset={reset}
      />

      <div
        class="animate-stage-in rounded-2xl border border-border bg-surface p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] sm:p-6"
      >
        <div class="mb-3 flex items-center justify-between gap-2">
          <label
            for="ocr-preview-text"
            class="text-sm font-bold text-text-primary"
          >
            {copy.previewHeading}
          </label>
          <button
            type="button"
            onclick={copyExtractedText}
            class="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-subtle px-3 text-xs font-semibold text-text-primary transition-colors duration-150 hover:border-primary/50 hover:text-primary-control"
          >
            {#if copied}
              <Check size={14} class="text-success" aria-hidden="true" />
              <span>{copy.copied}</span>
            {:else}
              <Copy size={14} aria-hidden="true" />
              <span>{copy.copyText}</span>
            {/if}
          </button>
        </div>
        <textarea
          id="ocr-preview-text"
          readonly
          rows="8"
          class="w-full rounded-xl border border-border bg-surface-subtle p-3.5 text-sm leading-6 text-text-primary"
          value={extractedText}
        ></textarea>
      </div>
    </div>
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
          accept="application/pdf,.pdf,image/jpeg,image/png,image/webp,image/bmp,.jpg,.jpeg,.png,.webp,.bmp"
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
          <FileSearch size={20} aria-hidden="true" />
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
        <p class="m-0 mb-2 text-sm font-bold text-text-primary">
          {copy.langLabel}
        </p>
        <div class="grid grid-cols-3 gap-2" role="group" aria-label={copy.langLabel}>
          {#each [{ id: "eng+ind" as const, label: "EN + ID" }, { id: "eng" as const, label: "English" }, { id: "ind" as const, label: "Indonesia" }] as opt (opt.id)}
            <button
              type="button"
              aria-pressed={ocrLang === opt.id}
              onclick={() => (ocrLang = opt.id)}
              class="min-h-11 rounded-xl border text-xs font-bold transition-colors duration-150 {ocrLang ===
              opt.id
                ? 'border-primary bg-primary-soft text-primary-control'
                : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
            >
              {opt.label}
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
        onclick={runOcr}
        class="mt-6 inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-6 py-3.5 text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary disabled:opacity-50 disabled:shadow-none"
      >
        <ScanText size={19} aria-hidden="true" />
        <span>{copy.run}</span>
      </button>
    </div>
  {/if}

  <p
    class="mt-6 flex items-center justify-center gap-1.5 text-xs font-medium text-text-muted"
  >
    <ShieldCheck size={14} class="text-primary-control" aria-hidden="true" />
    <span>{copy.localBadge}</span>
  </p>
</section>
