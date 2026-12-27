<script lang="ts">
  import { PDFDocument } from "pdf-lib";
  import {
    AlertCircle,
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    Combine,
    FileText,
    GripVertical,
    Plus,
    RotateCw,
    Scissors,
    ShieldCheck,
    Upload,
    X,
  } from "@lucide/svelte";
  import { getContext } from "svelte";
  import {
    PREFERENCES_CONTEXT,
    type Preferences,
  } from "$lib/features/preferences/preferences-context";
  import { runPdfOperation } from "../pdf/operations-worker-client";
  import { downloadOutputs } from "../shared/download";
  import { formatBytes } from "../shared/files";
  import {
    MAX_PDF_OPERATION_INPUT_BYTES,
    MAX_PDF_OPERATION_PAGES,
  } from "../shared/limits";
  import ProcessingProgressCard from "./ProcessingProgressCard.svelte";
  import WorkspaceResultCard from "./WorkspaceResultCard.svelte";
  import { syncStageHistory } from "../shared/stage-history.svelte";

  let {
    operation,
    title,
  }: { operation: "merge-pdf" | "split-pdf" | "rotate-pdf"; title: string } =
    $props();

  const preferences = getContext<Preferences>(PREFERENCES_CONTEXT);
  const isId = $derived(preferences.language === "id");

  let files = $state<File[]>([]);
  let ranges = $state("");
  let angle = $state(90);
  let rotateScope = $state<"all" | "selected">("all");
  let pageSelection = $state("");
  let busy = $state(false);
  let activeStep = $state(0);
  let progressPercent = $state(0);
  let elapsedSeconds = $state(0);
  let error = $state("");
  let outputs = $state<{ name: string; blob: Blob }[]>([]);
  let pageCount = $state(0);
  let draggingZone = $state(false);
  let draggedIndex = $state<number | null>(null);
  let dropIndex = $state<number | null>(null);

  const labels = $derived(
    isId
      ? {
          back: "Semua alat",
          category: "PDF",
          localBadge: "Diproses lokal di perangkat Anda",
          subtitle:
            operation === "merge-pdf"
              ? "Gabungkan beberapa PDF sesuai urutan yang Anda tentukan."
              : operation === "split-pdf"
                ? "Pisahkan halaman PDF menjadi beberapa file terpisah."
                : "Putar semua atau sebagian halaman PDF secara instan.",
          choose:
            operation === "merge-pdf" ? "Pilih file PDF" : "Pilih file PDF",
          orDrop:
            operation === "merge-pdf"
              ? "atau seret beberapa file PDF ke sini"
              : "atau seret file PDF ke sini",
          addMore: "Tambah PDF",
          clearAll: "Hapus semua",
          run:
            operation === "merge-pdf"
              ? "Gabungkan PDF"
              : operation === "split-pdf"
                ? "Pisahkan PDF"
                : "Putar PDF",
          needMore: "Tambahkan minimal 1 file PDF lagi untuk digabungkan.",
          dragHint: "Seret atau gunakan tombol panah untuk mengatur urutan.",
          moveUp: "Naikkan urutan",
          moveDown: "Turunkan urutan",
          remove: "Hapus",
          pages: "Total halaman",
          rangesLabel: "Rentang halaman",
          rangesHint: "Pisahkan file keluaran dengan titik koma (;). Contoh: 1-3; 4-6",
          presetEveryPage: "Pisah tiap halaman",
          presetHalf: "Bagi dua",
          rotationLabel: "Sudut rotasi",
          scopeLabel: "Halaman yang diputar",
          allPages: "Semua halaman",
          specificPages: "Halaman tertentu",
          specificPlaceholder: "Contoh: 1-3, 5",
          processingTitle:
            operation === "merge-pdf"
              ? "Menggabungkan PDF…"
              : operation === "split-pdf"
                ? "Memisahkan halaman PDF…"
                : "Memutar halaman PDF…",
          processingSub: "Diproses langsung di browser Anda.",
          steps: [
            { id: "read", label: "Membaca file PDF" },
            {
              id: "work",
              label:
                operation === "merge-pdf"
                  ? "Menyusun & menggabungkan halaman"
                  : operation === "split-pdf"
                    ? "Mengekstrak rentang halaman"
                    : "Menerapkan rotasi halaman",
            },
            { id: "pack", label: "Menyiapkan file hasil" },
          ],
          readyBadge: "Siap diunduh",
          readyTitle:
            operation === "merge-pdf"
              ? "PDF berhasil digabungkan"
              : operation === "split-pdf"
                ? "PDF berhasil dipisahkan"
                : "PDF berhasil diputar",
          readySummary: "File siap disimpan ke perangkat Anda.",
          download: "Unduh PDF",
          downloadZip: "Unduh semua (ZIP)",
          downloadFile: "Unduh",
          again: "Proses PDF lain",
          invalid: "Periksa file PDF dan pengaturan halaman, lalu coba lagi.",
        }
      : {
          back: "All tools",
          category: "PDF",
          localBadge: "Processed locally on your device",
          subtitle:
            operation === "merge-pdf"
              ? "Combine multiple PDFs in the exact order you want."
              : operation === "split-pdf"
                ? "Extract page ranges into separate PDF files."
                : "Rotate all pages or selected pages in a PDF.",
          choose:
            operation === "merge-pdf" ? "Select PDF files" : "Select PDF file",
          orDrop:
            operation === "merge-pdf"
              ? "or drop PDF files here"
              : "or drop a PDF file here",
          addMore: "Add PDFs",
          clearAll: "Clear all",
          run:
            operation === "merge-pdf"
              ? "Merge PDF"
              : operation === "split-pdf"
                ? "Split PDF"
                : "Rotate PDF",
          needMore: "Add at least 1 more PDF to merge.",
          dragHint: "Drag or use the arrow buttons to set merge order.",
          moveUp: "Move up",
          moveDown: "Move down",
          remove: "Remove",
          pages: "Total pages",
          rangesLabel: "Page ranges",
          rangesHint: "Separate output files with semicolons (;). Example: 1-3; 4-6",
          presetEveryPage: "Every page",
          presetHalf: "Split in half",
          rotationLabel: "Rotation angle",
          scopeLabel: "Pages to rotate",
          allPages: "All pages",
          specificPages: "Specific pages",
          specificPlaceholder: "Example: 1-3, 5",
          processingTitle:
            operation === "merge-pdf"
              ? "Merging PDFs…"
              : operation === "split-pdf"
                ? "Splitting PDF…"
                : "Rotating PDF…",
          processingSub: "Running locally in your browser.",
          steps: [
            { id: "read", label: "Reading PDF files" },
            {
              id: "work",
              label:
                operation === "merge-pdf"
                  ? "Combining pages in order"
                  : operation === "split-pdf"
                    ? "Extracting page ranges"
                    : "Applying page rotation",
            },
            { id: "pack", label: "Packaging output" },
          ],
          readyBadge: "Ready to download",
          readyTitle:
            operation === "merge-pdf"
              ? "Your merged PDF is ready"
              : operation === "split-pdf"
                ? "Your split PDFs are ready"
                : "Your rotated PDF is ready",
          readySummary: "Your file is ready to save to your device.",
          download: "Download PDF",
          downloadZip: "Download all (ZIP)",
          downloadFile: "Download",
          again: "Process another PDF",
          invalid: "Check the PDF files and page ranges, then try again.",
        },
  );

  const canRun = $derived(
    !busy &&
      files.length > 0 &&
      (operation !== "merge-pdf" || files.length >= 2) &&
      (operation !== "split-pdf" || ranges.trim().length > 0),
  );

  async function inspect(file: File) {
    if (file.size > MAX_PDF_OPERATION_INPUT_BYTES) {
      pageCount = 0;
      error = labels.invalid;
      return;
    }
    try {
      pageCount = (
        await PDFDocument.load(await file.arrayBuffer())
      ).getPageCount();
      if (pageCount > MAX_PDF_OPERATION_PAGES) {
        pageCount = 0;
        error = labels.invalid;
      }
    } catch {
      pageCount = 0;
    }
  }

  function addIncomingFiles(incoming: File[]) {
    const pdfs = incoming.filter(
      (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name),
    );
    if (!pdfs.length) {
      error = labels.invalid;
      return;
    }
    error = "";
    outputs = [];
    if (operation === "merge-pdf") {
      files = [...files, ...pdfs];
    } else {
      files = [pdfs[0]];
      void inspect(pdfs[0]);
    }
  }

  function applySplitPreset(preset: "every" | "half") {
    if (pageCount < 2) {
      ranges = "1";
      return;
    }
    if (preset === "every") {
      ranges = Array.from({ length: pageCount }, (_, i) => String(i + 1)).join(
        "; ",
      );
    } else {
      const mid = Math.ceil(pageCount / 2);
      ranges = `1-${mid}; ${mid + 1}-${pageCount}`;
    }
  }

  async function process() {
    if (!canRun) return;
    busy = true;
    error = "";
    outputs = [];
    activeStep = 0;
    progressPercent = 18;
    elapsedSeconds = 0;

    const timer = setInterval(() => {
      elapsedSeconds += 1;
      if (progressPercent < 88) {
        progressPercent = Math.min(88, progressPercent + 10);
      }
    }, 500);

    try {
      const inputBytes = files.reduce((total, file) => total + file.size, 0);
      if (inputBytes > MAX_PDF_OPERATION_INPUT_BYTES)
        throw new Error("input too large");
      if (operation === "merge-pdf" && files.length < 2)
        throw new Error("need two PDFs");

      activeStep = 1;
      progressPercent = 45;
      const result = await runPdfOperation(operation, files, {
        ranges,
        angle,
        pageSelection: rotateScope === "selected" ? pageSelection : "",
      });
      activeStep = 2;
      progressPercent = 96;
      await new Promise((resolve) => setTimeout(resolve, 180));
      progressPercent = 100;
      outputs = result;
    } catch {
      error = labels.invalid;
    } finally {
      clearInterval(timer);
      busy = false;
    }
  }

  function moveFile(from: number, to: number) {
    if (
      from < 0 ||
      to < 0 ||
      from >= files.length ||
      to >= files.length ||
      from === to
    )
      return;
    const reordered = [...files];
    const [file] = reordered.splice(from, 1);
    reordered.splice(to, 0, file);
    files = reordered;
  }

  function handleDragStart(event: DragEvent, index: number) {
    if (operation !== "merge-pdf") return;
    draggedIndex = index;
    event.dataTransfer?.setData("text/plain", String(index));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  }

  function handleDragOver(event: DragEvent, index: number) {
    if (operation !== "merge-pdf" || draggedIndex === null) return;
    event.preventDefault();
    dropIndex = index;
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  }

  function handleDrop(event: DragEvent, index: number) {
    if (operation !== "merge-pdf" || draggedIndex === null) return;
    event.preventDefault();
    const transferredIndex = event.dataTransfer?.getData("text/plain");
    const source = transferredIndex ? Number(transferredIndex) : draggedIndex;
    moveFile(Number.isInteger(source) ? source : draggedIndex, index);
    draggedIndex = null;
    dropIndex = null;
  }

  function handleDragEnd() {
    draggedIndex = null;
    dropIndex = null;
  }

  function handleReorderKeyDown(event: KeyboardEvent, index: number) {
    if (operation !== "merge-pdf") return;
    if (event.key === "ArrowUp" && index > 0) {
      event.preventDefault();
      moveFile(index, index - 1);
    } else if (event.key === "ArrowDown" && index < files.length - 1) {
      event.preventDefault();
      moveFile(index, index + 1);
    }
  }

  function downloadSingle(output: { name: string; blob: Blob }) {
    const url = URL.createObjectURL(output.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = output.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  function reset() {
    files = [];
    outputs = [];
    pageCount = 0;
    ranges = "";
    pageSelection = "";
    error = "";
  }

  syncStageHistory(
    () => (busy ? "workspace" : outputs.length > 0 ? "complete" : files.length > 0 ? "workspace" : "upload"),
    (target) => {
      if (busy) return;
      if (target === "workspace") {
        outputs = [];
        error = "";
      } else if (target === "upload") {
        reset();
      }
    },
  );
</script>

<section
  class="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 py-10 sm:px-6 sm:py-14"
  aria-labelledby="pdf-op-title"
>
  <header class="mb-7 text-center">
    <div class="mb-5">
      <a
        href="/"
        class="inline-flex items-center gap-1.5 rounded-lg text-xs font-semibold text-text-muted no-underline transition-colors duration-150 hover:text-text-primary"
      >
        <ArrowLeft size={14} aria-hidden="true" />
        <span>{labels.back}</span>
      </a>
    </div>

    <div class="mb-3 flex justify-center">
      <span
        class="inline-flex items-center gap-2 rounded-full bg-cat-pdf-bg px-3.5 py-1 text-xs font-semibold text-cat-pdf-fg"
      >
        <FileText size={14} aria-hidden="true" />
        <span>{labels.category}</span>
      </span>
    </div>

    <h1
      id="pdf-op-title"
      class="m-0 text-[clamp(1.75rem,3.5vw,2.4rem)] font-extrabold leading-[1.15] tracking-[-0.025em] text-text-primary"
    >
      {title}
    </h1>
    <p class="mx-auto mt-2.5 mb-0 max-w-lg text-sm leading-6 text-text-muted sm:text-base">
      {labels.subtitle}
    </p>
  </header>

  {#if busy}
    <ProcessingProgressCard
      title={labels.processingTitle}
      subtitle={labels.processingSub}
      steps={labels.steps}
      activeStepIndex={activeStep}
      percent={progressPercent}
      {elapsedSeconds}
    />
  {:else if outputs.length > 0}
    <WorkspaceResultCard
      badgeLabel={labels.readyBadge}
      title={labels.readyTitle}
      summary={labels.readySummary}
      primaryDownloadLabel={outputs.length > 1
        ? `${labels.downloadZip} (${outputs.length})`
        : labels.download}
      onPrimaryDownload={() =>
        outputs.length > 1
          ? void downloadOutputs(outputs, `${operation}-result.zip`)
          : downloadSingle(outputs[0])}
      files={outputs.map((out) => ({
        name: out.name,
        size: out.blob.size,
        onDownload: () => downloadSingle(out),
      }))}
      downloadFileLabel={labels.downloadFile}
      resetLabel={labels.again}
      onReset={reset}
    />
  {:else if files.length === 0}
    <div
      role="region"
      aria-label={labels.choose}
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
        const dropped = Array.from(event.dataTransfer?.files ?? []);
        if (dropped.length) addIncomingFiles(dropped);
      }}
      class="animate-stage-in flex flex-col items-center rounded-2xl border-2 border-dashed p-8 text-center transition-colors duration-150 sm:p-11 {draggingZone
        ? 'border-primary bg-primary-soft'
        : 'border-border bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_12px_rgba(0,0,0,0.03)]'}"
    >
      <label
        class="inline-flex min-h-14 cursor-pointer items-center justify-center gap-2.5 rounded-xl bg-primary-control px-8 py-3.5 text-base font-bold text-primary-foreground shadow-[0_4px_14px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary"
      >
        <Upload size={20} aria-hidden="true" />
        <span>{labels.choose}</span>
        <input
          class="sr-only"
          type="file"
          accept="application/pdf,.pdf"
          multiple={operation === "merge-pdf"}
          onchange={(event) => {
            const picked = Array.from(event.currentTarget.files ?? []);
            if (picked.length) addIncomingFiles(picked);
            event.currentTarget.value = "";
          }}
        />
      </label>
      <p class="mt-4 mb-0 text-sm font-medium text-text-muted">
        {labels.orDrop}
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
      <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span
            class="inline-flex items-center rounded-full border border-border bg-surface-subtle px-3 py-1 text-xs font-bold text-text-primary tabular-nums"
          >
            {files.length} PDF
          </span>
          {#if pageCount > 0 && operation !== "merge-pdf"}
            <span
              class="inline-flex items-center rounded-full bg-primary-soft px-3 py-1 text-xs font-bold text-primary-control tabular-nums"
            >
              {labels.pages}: {pageCount}
            </span>
          {/if}
        </div>

        <div class="flex items-center gap-2">
          {#if operation === "merge-pdf"}
            <label
              class="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-primary/40 bg-primary-soft px-3 text-xs font-bold text-primary-control transition-colors duration-150 hover:border-primary"
            >
              <Plus size={14} aria-hidden="true" />
              <span>{labels.addMore}</span>
              <input
                class="sr-only"
                type="file"
                accept="application/pdf,.pdf"
                multiple
                onchange={(event) => {
                  const picked = Array.from(event.currentTarget.files ?? []);
                  if (picked.length) addIncomingFiles(picked);
                  event.currentTarget.value = "";
                }}
              />
            </label>
          {/if}
          <button
            type="button"
            onclick={reset}
            class="inline-flex min-h-9 items-center rounded-lg border border-border bg-surface-subtle px-3 text-xs font-semibold text-text-muted transition-colors duration-150 hover:border-danger/50 hover:text-danger"
          >
            {labels.clearAll}
          </button>
        </div>
      </div>

      {#if operation === "merge-pdf"}
        <p class="mt-0 mb-3 text-xs font-medium text-text-muted">
          {labels.dragHint}
        </p>
      {/if}

      <ol class="m-0 mb-5 list-none space-y-2 p-0">
        {#each files as file, index (`${file.name}-${file.size}-${index}`)}
          <li
            ondragover={(event) => handleDragOver(event, index)}
            ondrop={(event) => handleDrop(event, index)}
            class="flex items-center gap-3 rounded-xl border bg-surface-subtle p-3 transition-colors duration-150 {draggedIndex ===
            index
              ? 'opacity-50'
              : ''} {dropIndex === index ? 'border-primary bg-primary-soft' : 'border-border'}"
          >
            {#if operation === "merge-pdf"}
              <span
                role="button"
                tabindex="0"
                aria-label={`${labels.dragHint} ${file.name}`}
                aria-keyshortcuts="ArrowUp ArrowDown"
                draggable="true"
                ondragstart={(event) => handleDragStart(event, index)}
                ondragend={handleDragEnd}
                onkeydown={(event) => handleReorderKeyDown(event, index)}
                class="cursor-grab rounded p-1 text-text-muted active:cursor-grabbing"
              >
                <GripVertical size={18} aria-hidden="true" />
              </span>
              <span
                class="grid size-6 shrink-0 place-items-center rounded-full bg-cat-pdf-bg text-xs font-bold text-cat-pdf-fg tabular-nums"
              >
                {index + 1}
              </span>
            {:else}
              <span
                class="grid size-10 shrink-0 place-items-center rounded-lg bg-cat-pdf-bg text-cat-pdf-fg"
              >
                <FileText size={18} aria-hidden="true" />
              </span>
            {/if}

            <div class="min-w-0 flex-1">
              <p
                class="m-0 truncate text-sm font-semibold text-text-primary"
                title={file.name}
              >
                {file.name}
              </p>
              <p class="mt-0.5 mb-0 text-xs font-medium text-text-muted tabular-nums">
                {formatBytes(file.size)}
              </p>
            </div>

            {#if operation === "merge-pdf"}
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  disabled={index === 0}
                  aria-label={`${labels.moveUp}: ${file.name}`}
                  onclick={() => moveFile(index, index - 1)}
                  class="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-colors duration-150 hover:border-primary/50 hover:text-text-primary disabled:opacity-35"
                >
                  <ArrowUp size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={index === files.length - 1}
                  aria-label={`${labels.moveDown}: ${file.name}`}
                  onclick={() => moveFile(index, index + 1)}
                  class="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-colors duration-150 hover:border-primary/50 hover:text-text-primary disabled:opacity-35"
                >
                  <ArrowDown size={14} aria-hidden="true" />
                </button>
              </div>
            {/if}

            <button
              type="button"
              aria-label={`${labels.remove} ${file.name}`}
              onclick={() => {
                files = files.filter((_, current) => current !== index);
                if (!files.length) pageCount = 0;
              }}
              class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-colors duration-150 hover:border-danger/50 hover:bg-danger-soft hover:text-danger"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </li>
        {/each}
      </ol>

      {#if operation === "merge-pdf" && files.length < 2}
        <p
          class="mb-5 rounded-xl border border-primary/30 bg-primary-soft px-4 py-2.5 text-xs font-semibold text-primary-control"
          role="status"
        >
          {labels.needMore}
        </p>
      {/if}

      {#if operation === "split-pdf"}
        <div class="mb-5 space-y-3 border-t border-border pt-5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label
              for="split-ranges"
              class="text-sm font-bold text-text-primary"
            >
              {labels.rangesLabel}
            </label>
            {#if pageCount >= 2}
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  onclick={() => applySplitPreset("every")}
                  class="rounded-lg border border-border bg-surface-subtle px-2.5 py-1 text-xs font-semibold text-text-primary transition-colors duration-150 hover:border-primary/50 hover:text-primary-control"
                >
                  {labels.presetEveryPage}
                </button>
                <button
                  type="button"
                  onclick={() => applySplitPreset("half")}
                  class="rounded-lg border border-border bg-surface-subtle px-2.5 py-1 text-xs font-semibold text-text-primary transition-colors duration-150 hover:border-primary/50 hover:text-primary-control"
                >
                  {labels.presetHalf}
                </button>
              </div>
            {/if}
          </div>
          <input
            id="split-ranges"
            class="min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-sm font-medium text-text-primary"
            bind:value={ranges}
            placeholder="1-3; 4-6"
          />
          <p class="m-0 text-xs text-text-muted">{labels.rangesHint}</p>
        </div>
      {:else if operation === "rotate-pdf"}
        <div class="mb-5 space-y-4 border-t border-border pt-5">
          <div>
            <p class="m-0 mb-2.5 text-sm font-bold text-text-primary">
              {labels.rotationLabel}
            </p>
            <div class="grid grid-cols-3 gap-2.5" role="group" aria-label={labels.rotationLabel}>
              {#each [90, 180, 270] as deg (deg)}
                {@const active = angle === deg}
                <button
                  type="button"
                  aria-pressed={active}
                  onclick={() => (angle = deg)}
                  class="flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border px-3 py-2.5 text-sm font-bold transition-colors duration-150 {active
                    ? 'border-primary bg-primary-soft text-primary-control'
                    : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
                >
                  <RotateCw
                    size={18}
                    aria-hidden="true"
                    style={`transform: rotate(${deg - 90}deg)`}
                  />
                  <span class="tabular-nums">{deg}°</span>
                </button>
              {/each}
            </div>
          </div>

          <div>
            <p class="m-0 mb-2 text-sm font-bold text-text-primary">
              {labels.scopeLabel}
            </p>
            <div class="flex flex-wrap gap-2" role="group" aria-label={labels.scopeLabel}>
              <button
                type="button"
                aria-pressed={rotateScope === "all"}
                onclick={() => (rotateScope = "all")}
                class="min-h-10 rounded-lg border px-3.5 text-xs font-semibold transition-colors duration-150 {rotateScope ===
                'all'
                  ? 'border-primary bg-primary-soft text-primary-control'
                  : 'border-border bg-surface-subtle text-text-muted hover:text-text-primary'}"
              >
                {labels.allPages}
              </button>
              <button
                type="button"
                aria-pressed={rotateScope === "selected"}
                onclick={() => (rotateScope = "selected")}
                class="min-h-10 rounded-lg border px-3.5 text-xs font-semibold transition-colors duration-150 {rotateScope ===
                'selected'
                  ? 'border-primary bg-primary-soft text-primary-control'
                  : 'border-border bg-surface-subtle text-text-muted hover:text-text-primary'}"
              >
                {labels.specificPages}
              </button>
            </div>
            {#if rotateScope === "selected"}
              <label for="rotate-pages" class="sr-only">{labels.specificPages}</label>
              <input
                id="rotate-pages"
                class="mt-2.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-sm text-text-primary"
                bind:value={pageSelection}
                placeholder={labels.specificPlaceholder}
              />
            {/if}
          </div>
        </div>
      {/if}

      {#if error}
        <p
          class="mb-4 flex items-center gap-2 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm font-medium text-danger"
          role="alert"
        >
          <AlertCircle size={16} class="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      {/if}

      <button
        type="button"
        disabled={!canRun}
        onclick={process}
        class="inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-6 py-3.5 text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary disabled:opacity-50 disabled:shadow-none"
      >
        {#if operation === "merge-pdf"}
          <Combine size={19} aria-hidden="true" />
        {:else if operation === "split-pdf"}
          <Scissors size={19} aria-hidden="true" />
        {:else}
          <RotateCw size={19} aria-hidden="true" />
        {/if}
        <span>{labels.run}</span>
      </button>
    </div>
  {/if}

  <p
    class="mt-6 flex items-center justify-center gap-1.5 text-xs font-medium text-text-muted"
  >
    <ShieldCheck size={14} class="text-primary-control" aria-hidden="true" />
    <span>{labels.localBadge}</span>
  </p>
</section>
