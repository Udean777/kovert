<script lang="ts">
  import {
    AlertCircle,
    ArrowLeft,
    Film,
    ShieldCheck,
    Upload,
    X,
  } from "@lucide/svelte";
  import { getContext } from "svelte";
  import {
    PREFERENCES_CONTEXT,
    type Preferences,
  } from "$lib/features/preferences/preferences-context";
  import { convertMediaInWorker } from "../media/worker-client";
  import { formatBytes } from "../shared/files";
  import ProcessingProgressCard from "./ProcessingProgressCard.svelte";
  import WorkspaceResultCard from "./WorkspaceResultCard.svelte";
  import { syncStageHistory } from "../shared/stage-history.svelte";

  let {
    operation,
    title,
  }: { operation: "extract-audio" | "video-to-gif"; title: string } = $props();

  const preferences = getContext<Preferences>(PREFERENCES_CONTEXT);
  const id = $derived(preferences.language === "id");
  const isGif = $derived(operation === "video-to-gif");

  let file = $state<File | null>(null);
  let busy = $state(false);
  let draggingZone = $state(false);
  let error = $state("");
  let output = $state<Blob | null>(null);
  let progress = $state(0);
  let elapsedSeconds = $state(0);
  let start = $state(0);
  let duration = $state(10);
  let width = $state(480);
  let fps = $state(12);

  const activeStep = $derived(progress < 15 ? 0 : progress < 95 ? 1 : 2);
  const outputFilename = $derived(isGif ? "converted.gif" : "audio.mp3");

  const copy = $derived(
    id
      ? {
          back: "Semua alat",
          category: "Video",
          subtitle: isGif
            ? "Buat GIF ringkas dari klip video langsung di browser."
            : "Ekstrak audio MP3 dari video langsung di browser.",
          localBadge: "Diproses lokal di perangkat Anda",
          choose: "Pilih file video",
          orDrop: "atau seret video ke sini (.mp4, .mov, .mkv, .webm)",
          remove: "Hapus file",
          run: isGif ? "Buat GIF" : "Ekstrak MP3",
          processingTitle: isGif ? "Membuat GIF…" : "Mengekstrak MP3…",
          processingSub: "Diproses langsung di browser Anda.",
          steps: [
            { id: "init", label: "Menyiapkan mesin media" },
            { id: "work", label: isGif ? "Merender frame GIF" : "Mengekstrak audio MP3" },
            { id: "pack", label: "Menyiapkan file hasil" },
          ],
          readyBadge: "Siap diunduh",
          readyTitle: isGif ? "GIF Anda sudah siap" : "Audio MP3 sudah siap",
          readySummary: "Konversi selesai di perangkat Anda.",
          download: isGif ? "Unduh GIF" : "Unduh MP3",
          downloadFile: "Unduh",
          again: "Proses video lain",
          failed:
            "File tidak dapat dikonversi. Coba video dengan audio dan durasi maksimal 30 detik.",
        }
      : {
          back: "All tools",
          category: "Video",
          subtitle: isGif
            ? "Create a compact GIF from a short video clip locally."
            : "Extract MP3 audio from a video file in your browser.",
          localBadge: "Processed locally on your device",
          choose: "Select video file",
          orDrop: "or drop a video here (.mp4, .mov, .mkv, .webm)",
          remove: "Remove file",
          run: isGif ? "Create GIF" : "Extract MP3",
          processingTitle: isGif ? "Creating GIF…" : "Extracting MP3…",
          processingSub: "Running locally in your browser.",
          steps: [
            { id: "init", label: "Loading media engine" },
            { id: "work", label: isGif ? "Rendering GIF frames" : "Extracting MP3 audio" },
            { id: "pack", label: "Packaging output" },
          ],
          readyBadge: "Ready to download",
          readyTitle: isGif ? "Your GIF is ready" : "Your MP3 is ready",
          readySummary: "Conversion finished locally on your device.",
          download: isGif ? "Download GIF" : "Download MP3",
          downloadFile: "Download",
          again: "Process another video",
          failed:
            "Could not convert this file. Try a video with audio under 30 seconds.",
        },
  );

  async function convert() {
    if (!file || busy) return;
    busy = true;
    error = "";
    output = null;
    progress = 5;
    elapsedSeconds = 0;

    const timer = setInterval(() => {
      elapsedSeconds += 1;
    }, 1000);

    try {
      output = await convertMediaInWorker(
        "video",
        file,
        (isGif ? "video/gif" : "audio/mpeg") as never,
        (value) => {
          progress = Math.max(5, Math.round(value));
        },
        operation,
        { start, duration, width, fps },
      );
      progress = 100;
    } catch {
      error = copy.failed;
    } finally {
      clearInterval(timer);
      busy = false;
    }
  }

  function download() {
    if (!output) return;
    const url = URL.createObjectURL(output);
    const link = document.createElement("a");
    link.href = url;
    link.download = outputFilename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  function reset() {
    file = null;
    output = null;
    error = "";
    progress = 0;
  }

  syncStageHistory(
    () => (busy ? "workspace" : output ? "complete" : file ? "workspace" : "upload"),
    (target) => {
      if (busy) return;
      if (target === "workspace") {
        output = null;
        error = "";
      } else if (target === "upload") {
        reset();
      }
    },
  );
</script>

<section
  class="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 py-10 sm:px-6 sm:py-14"
  aria-labelledby="media-shortcut-title"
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
        class="inline-flex items-center gap-2 rounded-full bg-cat-video-bg px-3.5 py-1 text-xs font-semibold text-cat-video-fg"
      >
        <Film size={14} aria-hidden="true" />
        <span>{copy.category}</span>
      </span>
    </div>

    <h1
      id="media-shortcut-title"
      class="m-0 text-[clamp(1.75rem,3.5vw,2.4rem)] font-extrabold leading-[1.15] tracking-[-0.025em] text-text-primary"
    >
      {title}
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
      percent={progress}
      {elapsedSeconds}
    />
  {:else if output}
    <WorkspaceResultCard
      badgeLabel={copy.readyBadge}
      title={copy.readyTitle}
      summary={copy.readySummary}
      highlightStat={formatBytes(output.size)}
      primaryDownloadLabel={copy.download}
      onPrimaryDownload={download}
      files={[
        {
          name: outputFilename,
          size: output.size,
          onDownload: download,
        },
      ]}
      downloadFileLabel={copy.downloadFile}
      resetLabel={copy.again}
      onReset={reset}
    />
  {:else if !file}
    <div
      role="region"
      aria-label={copy.choose}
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
        const dropped = event.dataTransfer?.files?.[0] ?? null;
        if (dropped) {
          file = dropped;
          error = "";
        }
      }}
      class="animate-stage-in flex flex-col items-center rounded-2xl border-2 border-dashed p-8 text-center transition-colors duration-150 sm:p-11 {draggingZone
        ? 'border-primary bg-primary-soft'
        : 'border-border bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_12px_rgba(0,0,0,0.03)]'}"
    >
      <label
        class="inline-flex min-h-14 cursor-pointer items-center justify-center gap-2.5 rounded-xl bg-primary-control px-8 py-3.5 text-base font-bold text-primary-foreground shadow-[0_4px_14px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary"
      >
        <Upload size={20} aria-hidden="true" />
        <span>{copy.choose}</span>
        <input
          class="sr-only"
          type="file"
          accept="video/*,.mp4,.mov,.mkv,.webm"
          onchange={(event) => {
            file = event.currentTarget.files?.[0] ?? null;
            error = "";
            event.currentTarget.value = "";
          }}
        />
      </label>
      <p class="mt-4 mb-0 text-sm font-medium text-text-muted">
        {copy.orDrop}
      </p>
    </div>
  {:else}
    <div
      class="animate-stage-in rounded-2xl border border-border bg-surface p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_12px_rgba(0,0,0,0.03)] sm:p-6"
    >
      <div
        class="flex items-center gap-3 rounded-xl border border-border bg-surface-subtle p-3.5"
      >
        <span
          class="grid size-11 shrink-0 place-items-center rounded-xl bg-cat-video-bg text-cat-video-fg"
        >
          <Film size={20} aria-hidden="true" />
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

      {#if isGif}
        <div class="mt-5 grid gap-3 sm:grid-cols-2">
          <label class="text-sm font-bold text-text-primary">
            {id ? "Mulai (detik)" : "Start (seconds)"}
            <input
              class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
              type="number"
              min="0"
              step="0.1"
              bind:value={start}
            />
          </label>
          <label class="text-sm font-bold text-text-primary">
            {id ? "Durasi (maks. 30 detik)" : "Duration (max 30 s)"}
            <input
              class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
              type="number"
              min="1"
              max="30"
              bind:value={duration}
            />
          </label>
          <label class="text-sm font-bold text-text-primary">
            {id ? "Lebar (320–640 px)" : "Width (320–640 px)"}
            <input
              class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
              type="number"
              min="320"
              max="640"
              step="10"
              bind:value={width}
            />
          </label>
          <label class="text-sm font-bold text-text-primary">
            {id ? "Frame rate (5–15 fps)" : "Frame rate (5–15 fps)"}
            <input
              class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
              type="number"
              min="5"
              max="15"
              bind:value={fps}
            />
          </label>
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
        disabled={!file || busy}
        onclick={convert}
        class="mt-6 inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-6 py-3.5 text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary disabled:opacity-50 disabled:shadow-none"
      >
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
