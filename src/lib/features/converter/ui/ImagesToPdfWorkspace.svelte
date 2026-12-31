<script lang="ts">
  import { PDFDocument } from "pdf-lib";
  import {
    AlertCircle,
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    FilePlus2,
    Image as ImageIcon,
    Plus,
    ShieldCheck,
    Upload,
    X,
  } from "@lucide/svelte";
  import { getContext } from "svelte";
  import {
    PREFERENCES_CONTEXT,
    type Preferences,
  } from "$lib/features/preferences/preferences-context";
  import { formatBytes } from "../shared/files";
  import { syncStageHistory } from "../shared/stage-history.svelte";
  import ProcessingProgressCard from "./ProcessingProgressCard.svelte";
  import WorkspaceResultCard from "./WorkspaceResultCard.svelte";

  interface ImageItem {
    id: string;
    file: File;
    previewUrl: string;
  }

  type PageSizeMode = "fit" | "a4" | "letter";
  type MarginMode = "none" | "small" | "normal";

  const PAGE_DIMENSIONS: Record<Exclude<PageSizeMode, "fit">, [number, number]> = {
    a4: [595.28, 841.89],
    letter: [612, 792],
  };

  const MARGIN_PT: Record<MarginMode, number> = {
    none: 0,
    small: 24,
    normal: 48,
  };

  const preferences = getContext<Preferences>(PREFERENCES_CONTEXT);
  const isId = $derived(preferences.language === "id");

  let items = $state<ImageItem[]>([]);
  let pageSize = $state<PageSizeMode>("a4");
  let margin = $state<MarginMode>("small");
  let busy = $state(false);
  let activeStep = $state(0);
  let progressPercent = $state(0);
  let elapsedSeconds = $state(0);
  let draggingZone = $state(false);
  let error = $state("");
  let outputUrl = $state("");
  let outputSize = $state(0);

  const copy = $derived(
    isId
      ? {
          back: "Semua alat",
          category: "Gambar",
          title: "Gabungkan Gambar ke PDF",
          subtitle:
            "Susun beberapa gambar JPG, PNG, atau WebP menjadi satu file PDF multi-halaman di browser.",
          localBadge: "Diproses lokal di perangkat Anda",
          select: "Pilih gambar",
          orDrop: "atau seret beberapa gambar ke sini (JPG, PNG, WebP)",
          addMore: "Tambah gambar",
          clearAll: "Hapus semua",
          pageSizeLabel: "Ukuran halaman",
          fit: "Sesuai gambar",
          marginLabel: "Margin",
          marginNone: "Tanpa margin",
          marginSmall: "Kecil",
          marginNormal: "Normal",
          moveUp: "Naikkan urutan",
          moveDown: "Turunkan urutan",
          remove: "Hapus",
          run: "Buat PDF",
          processingTitle: "Menyusun PDF multi-halaman…",
          processingSub: "Diproses langsung di browser Anda.",
          steps: [
            { id: "decode", label: "Membaca gambar" },
            { id: "layout", label: "Menyusun halaman PDF" },
            { id: "save", label: "Menyimpan file PDF" },
          ],
          readyBadge: "Siap diunduh",
          readyTitle: "PDF multi-halaman sudah siap",
          readySummary: "Semua gambar berhasil digabungkan ke satu PDF.",
          download: "Unduh PDF",
          downloadFile: "Unduh",
          again: "Buat PDF lain",
          failed:
            "Beberapa gambar tidak dapat dibaca. Gunakan format JPG, PNG, atau WebP.",
        }
      : {
          back: "All tools",
          category: "Image",
          title: "Images to Single PDF",
          subtitle:
            "Combine multiple JPG, PNG, or WebP images into one multi-page PDF locally in your browser.",
          localBadge: "Processed locally on your device",
          select: "Select images",
          orDrop: "or drop multiple images here (JPG, PNG, WebP)",
          addMore: "Add images",
          clearAll: "Clear all",
          pageSizeLabel: "Page size",
          fit: "Fit image",
          marginLabel: "Margin",
          marginNone: "None",
          marginSmall: "Small",
          marginNormal: "Normal",
          moveUp: "Move up",
          moveDown: "Move down",
          remove: "Remove",
          run: "Create PDF",
          processingTitle: "Building multi-page PDF…",
          processingSub: "Running locally in your browser.",
          steps: [
            { id: "decode", label: "Reading images" },
            { id: "layout", label: "Arranging PDF pages" },
            { id: "save", label: "Saving PDF file" },
          ],
          readyBadge: "Ready to download",
          readyTitle: "Your multi-page PDF is ready",
          readySummary: "All images have been combined into one PDF.",
          download: "Download PDF",
          downloadFile: "Download",
          again: "Create another PDF",
          failed:
            "Couldn't read one of the images. Use JPG, PNG, or WebP files.",
        },
  );

  function clearOutput() {
    if (outputUrl) URL.revokeObjectURL(outputUrl);
    outputUrl = "";
    outputSize = 0;
  }

  function addImages(incoming: File[]) {
    const valid = incoming.filter(
      (f) =>
        f.type.startsWith("image/") ||
        /\.(jpe?g|png|webp|bmp|gif)$/i.test(f.name),
    );
    if (!valid.length) {
      error = copy.failed;
      return;
    }
    error = "";
    clearOutput();
    const added = valid.map((file) => ({
      id: crypto.randomUUID(),
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    items = [...items, ...added];
  }

  function removeItem(id: string) {
    const target = items.find((item) => item.id === id);
    if (target) URL.revokeObjectURL(target.previewUrl);
    items = items.filter((item) => item.id !== id);
  }

  function moveItem(from: number, to: number) {
    if (to < 0 || to >= items.length) return;
    const copyList = [...items];
    const [moved] = copyList.splice(from, 1);
    copyList.splice(to, 0, moved);
    items = copyList;
  }

  async function toPngOrJpgBytes(
    file: File,
  ): Promise<{ bytes: Uint8Array; kind: "jpg" | "png" }> {
    const raw = new Uint8Array(await file.arrayBuffer());
    if (file.type === "image/jpeg" || /\.jpe?g$/i.test(file.name)) {
      return { bytes: raw, kind: "jpg" };
    }
    if (file.type === "image/png" || /\.png$/i.test(file.name)) {
      return { bytes: raw, kind: "png" };
    }
    // Rasterize WebP / GIF / BMP onto a white-backed canvas to PNG for pdf-lib
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas unavailable");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("encode failed"))),
        "image/png",
      );
    });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), kind: "png" };
  }

  async function buildPdf() {
    if (!items.length || busy) return;
    busy = true;
    error = "";
    clearOutput();
    activeStep = 0;
    progressPercent = 10;
    elapsedSeconds = 0;

    const timer = setInterval(() => {
      elapsedSeconds += 1;
    }, 1000);

    try {
      const pdf = await PDFDocument.create();
      const pad = MARGIN_PT[margin];

      for (let i = 0; i < items.length; i += 1) {
        activeStep = i === 0 ? 0 : 1;
        progressPercent = Math.round(15 + (i / items.length) * 70);

        const encoded = await toPngOrJpgBytes(items[i].file);
        const embedded =
          encoded.kind === "jpg"
            ? await pdf.embedJpg(encoded.bytes)
            : await pdf.embedPng(encoded.bytes);

        const imgW = embedded.width;
        const imgH = embedded.height;

        if (pageSize === "fit") {
          const page = pdf.addPage([imgW + pad * 2, imgH + pad * 2]);
          page.drawImage(embedded, { x: pad, y: pad, width: imgW, height: imgH });
        } else {
          const [baseW, baseH] = PAGE_DIMENSIONS[pageSize];
          const landscape = imgW > imgH;
          const pageW = landscape ? baseH : baseW;
          const pageH = landscape ? baseW : baseH;
          const page = pdf.addPage([pageW, pageH]);
          const maxW = Math.max(1, pageW - pad * 2);
          const maxH = Math.max(1, pageH - pad * 2);
          const scale = Math.min(maxW / imgW, maxH / imgH);
          const drawW = imgW * scale;
          const drawH = imgH * scale;
          page.drawImage(embedded, {
            x: (pageW - drawW) / 2,
            y: (pageH - drawH) / 2,
            width: drawW,
            height: drawH,
          });
        }
      }

      activeStep = 2;
      progressPercent = 95;
      const pdfBytes = await pdf.save();
      const blob = new Blob([pdfBytes as BlobPart], { type: "application/pdf" });
      outputUrl = URL.createObjectURL(blob);
      outputSize = blob.size;
      progressPercent = 100;
    } catch {
      error = copy.failed;
    } finally {
      clearInterval(timer);
      busy = false;
    }
  }

  function reset() {
    for (const item of items) URL.revokeObjectURL(item.previewUrl);
    items = [];
    error = "";
    clearOutput();
  }

  syncStageHistory(
    () =>
      busy
        ? "workspace"
        : outputUrl
          ? "complete"
          : items.length > 0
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
    for (const item of items) URL.revokeObjectURL(item.previewUrl);
    if (outputUrl) URL.revokeObjectURL(outputUrl);
  });
</script>

<section
  class="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 py-10 sm:px-6 sm:py-14"
  aria-labelledby="images-to-pdf-title"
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
        class="inline-flex items-center gap-2 rounded-full bg-cat-image-bg px-3.5 py-1 text-xs font-semibold text-cat-image-fg"
      >
        <ImageIcon size={14} aria-hidden="true" />
        <span>{copy.category}</span>
      </span>
    </div>

    <h1
      id="images-to-pdf-title"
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
  {:else if outputUrl}
    <WorkspaceResultCard
      badgeLabel={copy.readyBadge}
      title={copy.readyTitle}
      summary={copy.readySummary}
      highlightStat={`${items.length} ${isId ? "halaman" : "pages"} · ${formatBytes(outputSize)}`}
      primaryDownloadLabel={copy.download}
      primaryDownloadHref={outputUrl}
      primaryDownloadName="images-combined.pdf"
      files={[
        {
          name: "images-combined.pdf",
          size: outputSize,
          href: outputUrl,
        },
      ]}
      downloadFileLabel={copy.downloadFile}
      resetLabel={copy.again}
      onReset={reset}
    />
  {:else if items.length === 0}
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
        const dropped = Array.from(event.dataTransfer?.files ?? []);
        if (dropped.length) addImages(dropped);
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
          accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
          multiple
          onchange={(event) => {
            const picked = Array.from(event.currentTarget.files ?? []);
            if (picked.length) addImages(picked);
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
      <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
        <span
          class="inline-flex items-center rounded-full border border-border bg-surface-subtle px-3 py-1 text-xs font-bold text-text-primary tabular-nums"
        >
          {items.length} {isId ? "gambar" : items.length === 1 ? "image" : "images"}
        </span>

        <div class="flex items-center gap-2">
          <label
            class="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-primary/40 bg-primary-soft px-3 text-xs font-bold text-primary-control transition-colors duration-150 hover:border-primary"
          >
            <Plus size={14} aria-hidden="true" />
            <span>{copy.addMore}</span>
            <input
              class="sr-only"
              type="file"
              accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
              multiple
              onchange={(event) => {
                const picked = Array.from(event.currentTarget.files ?? []);
                if (picked.length) addImages(picked);
                event.currentTarget.value = "";
              }}
            />
          </label>
          <button
            type="button"
            onclick={reset}
            class="inline-flex min-h-9 items-center rounded-lg border border-border bg-surface-subtle px-3 text-xs font-semibold text-text-muted transition-colors duration-150 hover:border-danger/50 hover:text-danger"
          >
            {copy.clearAll}
          </button>
        </div>
      </div>

      <ol class="m-0 mb-5 list-none space-y-2 p-0">
        {#each items as item, index (item.id)}
          <li
            class="flex items-center gap-3 rounded-xl border border-border bg-surface-subtle p-2.5"
          >
            <span
              class="grid size-6 shrink-0 place-items-center rounded-full bg-cat-image-bg text-xs font-bold text-cat-image-fg tabular-nums"
            >
              {index + 1}
            </span>
            <img
              src={item.previewUrl}
              alt={item.file.name}
              width="44"
              height="44"
              class="size-11 shrink-0 rounded-lg border border-border bg-surface object-cover"
            />
            <div class="min-w-0 flex-1">
              <p
                class="m-0 truncate text-sm font-semibold text-text-primary"
                title={item.file.name}
              >
                {item.file.name}
              </p>
              <p class="mt-0.5 mb-0 text-xs font-medium text-text-muted tabular-nums">
                {formatBytes(item.file.size)}
              </p>
            </div>
            <div class="flex items-center gap-1">
              <button
                type="button"
                disabled={index === 0}
                aria-label={`${copy.moveUp}: ${item.file.name}`}
                onclick={() => moveItem(index, index - 1)}
                class="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-colors duration-150 hover:border-primary/50 hover:text-text-primary disabled:opacity-35"
              >
                <ArrowUp size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={index === items.length - 1}
                aria-label={`${copy.moveDown}: ${item.file.name}`}
                onclick={() => moveItem(index, index + 1)}
                class="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-colors duration-150 hover:border-primary/50 hover:text-text-primary disabled:opacity-35"
              >
                <ArrowDown size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={`${copy.remove} ${item.file.name}`}
                onclick={() => removeItem(item.id)}
                class="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-colors duration-150 hover:border-danger/50 hover:bg-danger-soft hover:text-danger"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          </li>
        {/each}
      </ol>

      <div class="grid gap-4 border-t border-border pt-5 sm:grid-cols-2">
        <div>
          <p class="m-0 mb-2 text-xs font-bold text-text-primary uppercase tracking-wide">
            {copy.pageSizeLabel}
          </p>
          <div class="grid grid-cols-3 gap-1.5" role="group" aria-label={copy.pageSizeLabel}>
            {#each [{ id: "a4" as const, label: "A4" }, { id: "letter" as const, label: "Letter" }, { id: "fit" as const, label: copy.fit }] as opt (opt.id)}
              <button
                type="button"
                aria-pressed={pageSize === opt.id}
                onclick={() => (pageSize = opt.id)}
                class="min-h-10 rounded-lg border px-2 text-xs font-semibold transition-colors duration-150 {pageSize ===
                opt.id
                  ? 'border-primary bg-primary-soft text-primary-control'
                  : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
              >
                {opt.label}
              </button>
            {/each}
          </div>
        </div>

        <div>
          <p class="m-0 mb-2 text-xs font-bold text-text-primary uppercase tracking-wide">
            {copy.marginLabel}
          </p>
          <div class="grid grid-cols-3 gap-1.5" role="group" aria-label={copy.marginLabel}>
            {#each [{ id: "none" as const, label: copy.marginNone }, { id: "small" as const, label: copy.marginSmall }, { id: "normal" as const, label: copy.marginNormal }] as opt (opt.id)}
              <button
                type="button"
                aria-pressed={margin === opt.id}
                onclick={() => (margin = opt.id)}
                class="min-h-10 rounded-lg border px-2 text-xs font-semibold transition-colors duration-150 {margin ===
                opt.id
                  ? 'border-primary bg-primary-soft text-primary-control'
                  : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
              >
                {opt.label}
              </button>
            {/each}
          </div>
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
        disabled={busy || items.length === 0}
        onclick={buildPdf}
        class="mt-6 inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-6 py-3.5 text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary disabled:opacity-50 disabled:shadow-none"
      >
        <FilePlus2 size={19} aria-hidden="true" />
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
