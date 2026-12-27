<script lang="ts">
  import {
    AlertCircle,
    ArrowLeft,
    Image as ImageIcon,
    Link2,
    Link2Off,
    Maximize2,
    Minimize2,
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

  type ImageUtilityOp = "compress-image" | "resize-image";
  let { operation }: { operation: ImageUtilityOp } = $props();

  const preferences = getContext<Preferences>(PREFERENCES_CONTEXT);
  const isId = $derived(preferences.language === "id");
  const isCompress = $derived(operation === "compress-image");

  let file = $state<File | null>(null);
  let previewUrl = $state("");
  let naturalWidth = $state(0);
  let naturalHeight = $state(0);

  let quality = $state(0.75);
  let compressFormat = $state<"image/webp" | "image/jpeg">("image/webp");

  let resizeMode = $state<"px" | "pct">("px");
  let targetWidth = $state(1280);
  let targetHeight = $state(720);
  let scalePercent = $state(50);
  let lockAspect = $state(true);

  let busy = $state(false);
  let activeStep = $state(0);
  let progressPercent = $state(0);
  let elapsedSeconds = $state(0);
  let draggingZone = $state(false);
  let error = $state("");
  let outputUrl = $state("");
  let outputName = $state("");
  let outputSize = $state(0);
  let resultStat = $state("");

  const copy = $derived(
    isId
      ? {
          back: "Semua alat",
          category: "Gambar",
          title: isCompress ? "Kompres Gambar" : "Ubah Ukuran Gambar",
          subtitle: isCompress
            ? "Perkecil ukuran file JPG, PNG, atau WebP langsung di browser tanpa unggah."
            : "Ubah dimensi gambar berdasarkan piksel atau persentase secara lokal.",
          localBadge: "Diproses lokal di perangkat Anda",
          select: "Pilih gambar",
          orDrop: "atau seret gambar ke sini (JPG, PNG, WebP, AVIF)",
          remove: "Hapus file",
          qualityLabel: "Kualitas kompresi",
          formatLabel: "Format hasil",
          modeLabel: "Mode ukuran",
          modePx: "Piksel (px)",
          modePct: "Persentase (%)",
          width: "Lebar (px)",
          height: "Tinggi (px)",
          percent: "Skala (%)",
          lockRatio: "Kunci rasio aspek",
          run: isCompress ? "Kompres Gambar" : "Ubah Ukuran",
          processingTitle: isCompress
            ? "Mengompres gambar…"
            : "Mengubah ukuran gambar…",
          processingSub: "Diproses langsung di browser Anda.",
          steps: [
            { id: "decode", label: "Membaca gambar" },
            { id: "render", label: isCompress ? "Mengompres piksel" : "Menskala resolusi" },
            { id: "encode", label: "Menyimpan file hasil" },
          ],
          readyBadge: "Siap diunduh",
          readyTitle: isCompress
            ? "Gambar selesai dikompres"
            : "Ukuran gambar berhasil diubah",
          readySummary: "File siap disimpan ke perangkat Anda.",
          download: "Unduh gambar",
          downloadFile: "Unduh",
          again: "Proses gambar lain",
          failed: "Gambar tidak dapat diproses. Coba format gambar lain.",
        }
      : {
          back: "All tools",
          category: "Image",
          title: isCompress ? "Compress Image" : "Resize Image",
          subtitle: isCompress
            ? "Reduce JPG, PNG, or WebP file size locally in your browser."
            : "Resize images by exact pixels or percentage on your device.",
          localBadge: "Processed locally on your device",
          select: "Select image",
          orDrop: "or drop an image here (JPG, PNG, WebP, AVIF)",
          remove: "Remove file",
          qualityLabel: "Compression quality",
          formatLabel: "Output format",
          modeLabel: "Resize mode",
          modePx: "Pixels (px)",
          modePct: "Percentage (%)",
          width: "Width (px)",
          height: "Height (px)",
          percent: "Scale (%)",
          lockRatio: "Lock aspect ratio",
          run: isCompress ? "Compress Image" : "Resize Image",
          processingTitle: isCompress
            ? "Compressing image…"
            : "Resizing image…",
          processingSub: "Running locally in your browser.",
          steps: [
            { id: "decode", label: "Reading image" },
            { id: "render", label: isCompress ? "Compressing image" : "Scaling dimensions" },
            { id: "encode", label: "Encoding output file" },
          ],
          readyBadge: "Ready to download",
          readyTitle: isCompress
            ? "Your compressed image is ready"
            : "Your resized image is ready",
          readySummary: "Your file is ready to save to your device.",
          download: "Download image",
          downloadFile: "Download",
          again: "Process another image",
          failed: "Couldn't process this image. Try another image file.",
        },
  );

  function clearOutput() {
    if (outputUrl) URL.revokeObjectURL(outputUrl);
    outputUrl = "";
    outputName = "";
    outputSize = 0;
    resultStat = "";
  }

  function clearPreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
    naturalWidth = 0;
    naturalHeight = 0;
  }

  async function pickFile(picked: File | null) {
    if (!picked) return;
    if (
      !picked.type.startsWith("image/") &&
      !/\.(jpe?g|png|webp|avif|bmp|gif)$/i.test(picked.name)
    ) {
      error = copy.failed;
      return;
    }
    clearPreview();
    clearOutput();
    error = "";
    file = picked;
    previewUrl = URL.createObjectURL(picked);

    try {
      const bitmap = await createImageBitmap(picked);
      naturalWidth = bitmap.width;
      naturalHeight = bitmap.height;
      targetWidth = bitmap.width;
      targetHeight = bitmap.height;
      bitmap.close();
    } catch {
      error = copy.failed;
    }
  }

  function updateWidth(next: number) {
    const clamped = Math.max(1, Math.min(16384, Math.round(next) || 1));
    targetWidth = clamped;
    if (lockAspect && naturalWidth > 0 && naturalHeight > 0) {
      targetHeight = Math.max(1, Math.round((clamped / naturalWidth) * naturalHeight));
    }
  }

  function updateHeight(next: number) {
    const clamped = Math.max(1, Math.min(16384, Math.round(next) || 1));
    targetHeight = clamped;
    if (lockAspect && naturalWidth > 0 && naturalHeight > 0) {
      targetWidth = Math.max(1, Math.round((clamped / naturalHeight) * naturalWidth));
    }
  }

  async function runUtility() {
    if (!file || busy) return;
    busy = true;
    error = "";
    clearOutput();
    activeStep = 0;
    progressPercent = 20;
    elapsedSeconds = 0;

    const timer = setInterval(() => {
      elapsedSeconds += 1;
    }, 1000);

    try {
      const bitmap = await createImageBitmap(file);
      activeStep = 1;
      progressPercent = 55;

      let outW = bitmap.width;
      let outH = bitmap.height;
      if (!isCompress) {
        if (resizeMode === "pct") {
          const factor = Math.max(5, Math.min(400, scalePercent)) / 100;
          outW = Math.max(1, Math.round(bitmap.width * factor));
          outH = Math.max(1, Math.round(bitmap.height * factor));
        } else {
          outW = Math.max(1, Math.min(16384, Math.round(targetWidth)));
          outH = Math.max(1, Math.min(16384, Math.round(targetHeight)));
        }
      }

      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        bitmap.close();
        throw new Error("canvas unavailable");
      }

      const mime = isCompress
        ? compressFormat
        : file.type === "image/png" || file.type === "image/webp" || file.type === "image/jpeg"
          ? file.type
          : "image/png";

      if (mime === "image/jpeg") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, outW, outH);
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, outW, outH);
      bitmap.close();

      activeStep = 2;
      progressPercent = 88;

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("encode failed"))),
          mime,
          isCompress ? quality : 0.92,
        );
      });

      const ext =
        mime === "image/webp" ? ".webp" : mime === "image/jpeg" ? ".jpg" : ".png";
      const stem = removeExtension(file.name);
      outputName = `${stem}-${isCompress ? "compressed" : `${outW}x${outH}`}${ext}`;
      outputUrl = URL.createObjectURL(blob);
      outputSize = blob.size;
      progressPercent = 100;

      if (isCompress) {
        if (outputSize < file.size) {
          const pct = Math.max(1, Math.round((1 - outputSize / file.size) * 100));
          resultStat = `${formatBytes(file.size)} → ${formatBytes(outputSize)} (-${pct}%)`;
        } else {
          resultStat = formatBytes(outputSize);
        }
      } else {
        resultStat = `${outW} × ${outH} px · ${formatBytes(outputSize)}`;
      }
    } catch {
      error = copy.failed;
    } finally {
      clearInterval(timer);
      busy = false;
    }
  }

  function reset() {
    file = null;
    error = "";
    clearPreview();
    clearOutput();
  }

  syncStageHistory(
    () =>
      busy
        ? "workspace"
        : outputUrl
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
    clearPreview();
    clearOutput();
  });
</script>

<section
  class="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 py-10 sm:px-6 sm:py-14"
  aria-labelledby="image-utility-title"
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
      id="image-utility-title"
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
      highlightStat={resultStat}
      primaryDownloadLabel={copy.download}
      primaryDownloadHref={outputUrl}
      primaryDownloadName={outputName}
      files={[{ name: outputName, size: outputSize, href: outputUrl }]}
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
        void pickFile(event.dataTransfer?.files?.[0] ?? null);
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
          accept="image/jpeg,image/png,image/webp,image/avif,.jpg,.jpeg,.png,.webp,.avif"
          onchange={(event) => {
            void pickFile(event.currentTarget.files?.[0] ?? null);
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
        class="flex items-center gap-3.5 rounded-xl border border-border bg-surface-subtle p-3"
      >
        {#if previewUrl}
          <img
            src={previewUrl}
            alt={file.name}
            width="52"
            height="52"
            class="size-13 shrink-0 rounded-lg border border-border bg-surface object-cover"
          />
        {/if}
        <div class="min-w-0 flex-1">
          <p
            class="m-0 truncate text-sm font-bold text-text-primary"
            title={file.name}
          >
            {file.name}
          </p>
          <p class="mt-0.5 mb-0 text-xs font-medium text-text-muted tabular-nums">
            {formatBytes(file.size)}{#if naturalWidth > 0} · {naturalWidth} × {naturalHeight} px{/if}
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

      {#if isCompress}
        <div class="mt-5 space-y-5">
          <label class="flex flex-col gap-2 text-sm font-bold text-text-primary">
            <span class="flex items-center justify-between">
              <span>{copy.qualityLabel}</span>
              <span class="text-primary-control tabular-nums">{Math.round(quality * 100)}%</span>
            </span>
            <input
              class="w-full accent-primary"
              type="range"
              min="0.15"
              max="0.95"
              step="0.05"
              bind:value={quality}
            />
          </label>

          <div>
            <p class="m-0 mb-2 text-sm font-bold text-text-primary">
              {copy.formatLabel}
            </p>
            <div class="grid grid-cols-2 gap-2" role="group" aria-label={copy.formatLabel}>
              {#each [{ id: "image/webp" as const, label: "WebP" }, { id: "image/jpeg" as const, label: "JPEG" }] as fmt (fmt.id)}
                <button
                  type="button"
                  aria-pressed={compressFormat === fmt.id}
                  onclick={() => (compressFormat = fmt.id)}
                  class="min-h-11 rounded-xl border text-xs font-bold transition-colors duration-150 {compressFormat ===
                  fmt.id
                    ? 'border-primary bg-primary-soft text-primary-control'
                    : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
                >
                  {fmt.label}
                </button>
              {/each}
            </div>
          </div>
        </div>
      {:else}
        <div class="mt-5 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex gap-2" role="group" aria-label={copy.modeLabel}>
              <button
                type="button"
                aria-pressed={resizeMode === "px"}
                onclick={() => (resizeMode = "px")}
                class="min-h-10 rounded-lg border px-3.5 text-xs font-semibold transition-colors duration-150 {resizeMode ===
                'px'
                  ? 'border-primary bg-primary-soft text-primary-control'
                  : 'border-border bg-surface-subtle text-text-muted hover:text-text-primary'}"
              >
                {copy.modePx}
              </button>
              <button
                type="button"
                aria-pressed={resizeMode === "pct"}
                onclick={() => (resizeMode = "pct")}
                class="min-h-10 rounded-lg border px-3.5 text-xs font-semibold transition-colors duration-150 {resizeMode ===
                'pct'
                  ? 'border-primary bg-primary-soft text-primary-control'
                  : 'border-border bg-surface-subtle text-text-muted hover:text-text-primary'}"
              >
                {copy.modePct}
              </button>
            </div>

            {#if resizeMode === "px"}
              <button
                type="button"
                aria-pressed={lockAspect}
                onclick={() => (lockAspect = !lockAspect)}
                class="inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors duration-150 {lockAspect
                  ? 'border-primary bg-primary-soft text-primary-control'
                  : 'border-border bg-surface-subtle text-text-muted hover:text-text-primary'}"
              >
                {#if lockAspect}
                  <Link2 size={14} aria-hidden="true" />
                {:else}
                  <Link2Off size={14} aria-hidden="true" />
                {/if}
                <span>{copy.lockRatio}</span>
              </button>
            {/if}
          </div>

          {#if resizeMode === "px"}
            <div class="grid grid-cols-2 gap-3">
              <label class="text-sm font-bold text-text-primary">
                {copy.width}
                <input
                  class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
                  type="number"
                  min="1"
                  max="16384"
                  value={targetWidth}
                  oninput={(event) => updateWidth(Number(event.currentTarget.value))}
                />
              </label>
              <label class="text-sm font-bold text-text-primary">
                {copy.height}
                <input
                  class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
                  type="number"
                  min="1"
                  max="16384"
                  value={targetHeight}
                  oninput={(event) => updateHeight(Number(event.currentTarget.value))}
                />
              </label>
            </div>
          {:else}
            <div class="space-y-3">
              <div class="grid grid-cols-3 gap-2">
                {#each [75, 50, 25] as pct (pct)}
                  <button
                    type="button"
                    aria-pressed={scalePercent === pct}
                    onclick={() => (scalePercent = pct)}
                    class="min-h-10 rounded-xl border text-xs font-bold tabular-nums transition-colors duration-150 {scalePercent ===
                    pct
                      ? 'border-primary bg-primary-soft text-primary-control'
                      : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
                  >
                    {pct}%
                  </button>
                {/each}
              </div>
              <label class="block text-sm font-bold text-text-primary">
                {copy.percent}
                <input
                  class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
                  type="number"
                  min="5"
                  max="400"
                  bind:value={scalePercent}
                />
              </label>
            </div>
          {/if}
        </div>
      {/if}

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
        onclick={runUtility}
        class="mt-6 inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-6 py-3.5 text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary disabled:opacity-50 disabled:shadow-none"
      >
        {#if isCompress}
          <Minimize2 size={19} aria-hidden="true" />
        {:else}
          <Maximize2 size={19} aria-hidden="true" />
        {/if}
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
