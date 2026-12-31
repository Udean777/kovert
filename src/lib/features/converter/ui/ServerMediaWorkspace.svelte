<script lang="ts">
  import {
    AlertCircle,
    ArrowLeft,
    Check,
    Film,
    Music,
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
  import { syncStageHistory } from "../shared/stage-history.svelte";
  import ProcessingProgressCard from "./ProcessingProgressCard.svelte";
  import WorkspaceResultCard from "./WorkspaceResultCard.svelte";

  type MediaOperation =
    | "extract-audio"
    | "video-to-gif"
    | "compress-video"
    | "convert-video"
    | "convert-audio"
    | "trim-video"
    | "mute-video";

  let { operation, title }: { operation: MediaOperation; title: string } =
    $props();

  const API = import.meta.env.VITE_GATEWAY_URL?.replace(/\/$/u, "") ?? "";
  const ENABLED = import.meta.env.VITE_MEDIA_FFMPEG_ENABLED === "true";
  const preferences = getContext<Preferences>(PREFERENCES_CONTEXT);
  const id = $derived(preferences.language === "id");
  const isAudioTool = $derived(operation === "convert-audio");
  const maxBytes = 100 * 1024 * 1024;

  let file = $state<File | null>(null);
  let busy = $state(false);
  let activeStep = $state(0);
  let progressPercent = $state(0);
  let elapsedSeconds = $state(0);
  let draggingZone = $state(false);
  let error = $state("");
  let downloadUrl = $state("");
  let outputName = $state("");
  let outputSize = $state(0);
  let resultStat = $state("");

  let start = $state(0);
  let end = $state(10);
  let duration = $state(10);
  let width = $state(480);
  let fps = $state(12);
  let preset = $state<"balanced" | "smaller">("balanced");
  let videoFormat = $state<"mp4" | "mov" | "webm">("mp4");
  let resolution = $state<"original" | "1080p" | "720p" | "480p">("original");
  let audioFormat = $state<"mp3" | "wav" | "m4a" | "ogg" | "flac">("mp3");
  let bitrate = $state<"128k" | "192k" | "320k">("192k");

  const acceptAttr = $derived(
    isAudioTool
      ? ".mp3,.wav,.m4a,.aac,.ogg,.opus,.flac,.aiff,.wma,audio/*"
      : ".mp4,.mov,.m4v,.webm,.mkv,.avi,video/*",
  );

  const copy = $derived(
    id
      ? {
          back: "Semua alat",
          category: isAudioTool ? "Audio" : "Video",
          description:
            "Diproses di server lalu dihapus otomatis. Maks. 100 MB, durasi 10 menit.",
          serverBadge: "Diproses di server, dihapus otomatis",
          choose: isAudioTool ? "Pilih file audio" : "Pilih file video",
          orDrop: isAudioTool
            ? "atau seret audio ke sini (.mp3, .wav, .m4a, .ogg, .flac)"
            : "atau seret video ke sini (.mp4, .mov, .webm, .mkv, .avi)",
          remove: "Hapus file",
          run:
            operation === "video-to-gif"
              ? "Buat GIF"
              : operation === "compress-video"
                ? "Kompres video"
                : operation === "convert-video"
                  ? `Konversi ke ${videoFormat.toUpperCase()}`
                  : operation === "convert-audio"
                    ? `Konversi ke ${audioFormat.toUpperCase()}`
                    : operation === "trim-video"
                      ? "Potong video"
                      : operation === "mute-video"
                        ? "Hapus audio"
                        : "Ekstrak MP3",
          processingTitle:
            operation === "video-to-gif"
              ? "Membuat GIF…"
              : operation === "compress-video"
                ? "Mengompres video…"
                : operation === "convert-video"
                  ? "Mengonversi video…"
                  : operation === "convert-audio"
                    ? "Mengonversi audio…"
                    : operation === "trim-video"
                      ? "Memotong video…"
                      : operation === "mute-video"
                        ? "Menghapus track audio…"
                        : "Mengekstrak audio MP3…",
          processingSub:
            "Proses dapat memakan waktu hingga 2 menit. Biarkan tab ini terbuka.",
          steps: [
            { id: "upload", label: isAudioTool ? "Mengunggah audio" : "Mengunggah video" },
            { id: "queue", label: "Masuk antrean server" },
            { id: "ffmpeg", label: "Memproses media (FFmpeg)" },
            { id: "download", label: "Menyiapkan hasil unduhan" },
          ],
          presets: [
            {
              id: "balanced" as const,
              name: "Seimbang",
              desc: "Kualitas visual terjaga dengan ukuran lebih ringan.",
            },
            {
              id: "smaller" as const,
              name: "Ukuran lebih kecil",
              desc: "Kompresi lebih agresif untuk hemat kuota & penyimpanan.",
            },
          ],
          readyBadge: "Siap diunduh",
          readyTitle: "Media Anda sudah siap",
          readySummary: "Pemrosesan selesai dan file siap diunduh.",
          download: "Unduh hasil",
          downloadFile: "Unduh",
          again: isAudioTool ? "Proses audio lain" : "Proses video lain",
          unavailable: "Layanan server media belum tersedia.",
          rate: "Batas server tercapai. Coba lagi nanti.",
          failed:
            "Media tidak dapat diproses. Periksa format, durasi, dan pengaturannya.",
          tooLong: "Durasi melebihi batas 10 menit.",
          noAudio: "File ini tidak memiliki track audio.",
          tooLarge: "Ukuran file melebihi batas yang diizinkan.",
          unsupported: "Format atau codec media belum didukung.",
        }
      : {
          back: "All tools",
          category: isAudioTool ? "Audio" : "Video",
          description:
            "Processed on our server and deleted automatically. Max 100 MB, 10 min.",
          serverBadge: "Processed on server, deleted automatically",
          choose: isAudioTool ? "Select audio file" : "Select video file",
          orDrop: isAudioTool
            ? "or drop an audio file here (.mp3, .wav, .m4a, .ogg, .flac)"
            : "or drop a video here (.mp4, .mov, .webm, .mkv, .avi)",
          remove: "Remove file",
          run:
            operation === "video-to-gif"
              ? "Create GIF"
              : operation === "compress-video"
                ? "Compress video"
                : operation === "convert-video"
                  ? `Convert to ${videoFormat.toUpperCase()}`
                  : operation === "convert-audio"
                    ? `Convert to ${audioFormat.toUpperCase()}`
                    : operation === "trim-video"
                      ? "Trim video"
                      : operation === "mute-video"
                        ? "Remove audio"
                        : "Extract MP3",
          processingTitle:
            operation === "video-to-gif"
              ? "Creating GIF…"
              : operation === "compress-video"
                ? "Compressing video…"
                : operation === "convert-video"
                  ? "Converting video…"
                  : operation === "convert-audio"
                    ? "Converting audio…"
                    : operation === "trim-video"
                      ? "Trimming video…"
                      : operation === "mute-video"
                        ? "Removing audio track…"
                        : "Extracting MP3 audio…",
          processingSub: "This may take up to 2 minutes. Keep this tab open.",
          steps: [
            { id: "upload", label: isAudioTool ? "Uploading audio" : "Uploading video" },
            { id: "queue", label: "Queued on server" },
            { id: "ffmpeg", label: "Processing media (FFmpeg)" },
            { id: "download", label: "Preparing download" },
          ],
          presets: [
            {
              id: "balanced" as const,
              name: "Balanced",
              desc: "Keeps crisp quality while reducing file size.",
            },
            {
              id: "smaller" as const,
              name: "Smaller file",
              desc: "Stronger compression for faster sharing.",
            },
          ],
          readyBadge: "Ready to download",
          readyTitle: "Your media is ready",
          readySummary: "Processing finished and your file is ready to save.",
          download: "Download result",
          downloadFile: "Download",
          again: isAudioTool ? "Process another audio file" : "Process another video",
          unavailable: "Server media service is unavailable.",
          rate: "Server limit reached. Try again shortly.",
          failed:
            "Couldn't process this media file. Check its format, duration, and options.",
          tooLong: "Duration exceeds the 10-minute limit.",
          noAudio: "This file has no audio track.",
          tooLarge: "File exceeds the allowed size limit.",
          unsupported: "Unsupported media format or codec.",
        },
  );

  function mimeFor(name: string): string {
    const extension = name.toLowerCase().split(".").at(-1);
    return (
      (
        {
          mp4: "video/mp4",
          mov: "video/quicktime",
          m4v: "video/x-m4v",
          webm: "video/webm",
          mkv: "video/x-matroska",
          avi: "video/x-msvideo",
          mp3: "audio/mpeg",
          wav: "audio/wav",
          m4a: "audio/mp4",
          aac: "audio/aac",
          ogg: "audio/ogg",
          opus: "audio/opus",
          flac: "audio/flac",
          aiff: "audio/aiff",
          wma: "audio/x-ms-wma",
        } as Record<string, string>
      )[extension ?? ""] ?? "application/octet-stream"
    );
  }

  function errorMessage(code: string): string {
    if (code === "TOOL_UNAVAILABLE" || code === "ENGINE_NOT_READY")
      return copy.unavailable;
    if (code === "MEDIA_TOO_LONG") return copy.tooLong;
    if (code === "AUDIO_TRACK_REQUIRED") return copy.noAudio;
    if (code === "OUTPUT_TOO_LARGE" || code === "INPUT_TOO_LARGE")
      return copy.tooLarge;
    if (code === "UNSUPPORTED_CODEC" || code === "UNSUPPORTED_FILE_TYPE")
      return copy.unsupported;
    return copy.failed;
  }

  function clearDownload() {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = "";
    outputName = "";
    outputSize = 0;
    resultStat = "";
  }

  function pickFile(picked: File | null) {
    if (!picked) return;
    if (picked.size <= 0 || picked.size > maxBytes) {
      error = copy.tooLarge;
      return;
    }
    file = picked;
    error = "";
    clearDownload();
  }

  function buildOptions(): Record<string, unknown> {
    if (operation === "video-to-gif") {
      return {
        start: Number(start),
        duration: Number(duration),
        width: Number(width),
        fps: Number(fps),
      };
    }
    if (operation === "compress-video") {
      return { preset };
    }
    if (operation === "convert-video") {
      return { format: videoFormat, resolution };
    }
    if (operation === "convert-audio") {
      return { format: audioFormat, bitrate };
    }
    if (operation === "trim-video") {
      return { start: Number(start), end: Number(end) };
    }
    return {};
  }

  async function process() {
    if (!file || busy) return;
    if (!API || !ENABLED) {
      error = copy.unavailable;
      return;
    }
    if (file.size <= 0 || file.size > maxBytes) {
      error = copy.tooLarge;
      return;
    }
    if (operation === "trim-video" && Number(end) <= Number(start)) {
      error = copy.failed;
      return;
    }

    busy = true;
    error = "";
    clearDownload();
    activeStep = 0;
    progressPercent = 12;
    elapsedSeconds = 0;
    let objectUrl = "";

    const timer = setInterval(() => {
      elapsedSeconds += 1;
      if (activeStep === 2 && progressPercent < 88) {
        progressPercent += 1;
      }
    }, 1000);

    try {
      const createdResponse = await fetch(`${API}/v1/jobs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          tool: operation,
          filename: file.name,
          mimeType: mimeFor(file.name),
          size: file.size,
          options: buildOptions(),
        }),
      });
      const created = await createdResponse.json();
      if (!createdResponse.ok)
        throw new Error(
          createdResponse.status === 429
            ? "rate-limited"
            : (created?.error?.code ?? "create failed"),
        );

      const uploaded = await fetch(`${API}${created.uploadHref}`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${created.uploadToken}`,
          "x-kovert-file-size": String(file.size),
          "content-type": mimeFor(file.name),
        },
        body: file,
      });
      if (!uploaded.ok) throw new Error("upload failed");

      activeStep = 1;
      progressPercent = 34;

      const submitted = await fetch(`${API}/v1/jobs/${created.jobId}/submit`, {
        method: "POST",
        headers: { authorization: `Bearer ${created.accessToken}` },
      });
      if (!submitted.ok) throw new Error("submit failed");

      let result: { state?: string; output?: { href?: string; name?: string; bytes?: number }; error?: { code?: string } } | undefined;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const response = await fetch(`${API}${created.statusHref}`, {
          headers: { authorization: `Bearer ${created.accessToken}` },
        });
        result = await response.json();
        if (result?.state === "processing" && activeStep < 2) {
          activeStep = 2;
          progressPercent = 52;
        }
        if (result?.state === "completed" || result?.state === "failed") break;
      }
      if (result?.state !== "completed" || !result.output?.href)
        throw new Error(result?.error?.code ?? "processing failed");

      activeStep = 3;
      progressPercent = 92;

      const downloaded = await fetch(`${API}${result.output.href}`, {
        headers: { authorization: `Bearer ${created.accessToken}` },
      });
      if (!downloaded.ok) throw new Error("download failed");
      const blob = await downloaded.blob();
      objectUrl = URL.createObjectURL(blob);
      downloadUrl = objectUrl;
      outputName = result.output.name ?? "converted-media";
      outputSize = Number(result.output.bytes ?? blob.size);
      progressPercent = 100;

      if (operation === "compress-video" && outputSize < file.size) {
        const pct = Math.max(1, Math.round((1 - outputSize / file.size) * 100));
        resultStat = `${formatBytes(file.size)} → ${formatBytes(outputSize)} (-${pct}%)`;
      } else {
        resultStat = formatBytes(outputSize);
      }
    } catch (cause) {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      const message = cause instanceof Error ? cause.message : "";
      error = message === "rate-limited" ? copy.rate : errorMessage(message);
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
  aria-labelledby="server-media-title"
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
        class="inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-xs font-semibold {isAudioTool
          ? 'bg-cat-audio-bg text-cat-audio-fg'
          : 'bg-cat-video-bg text-cat-video-fg'}"
      >
        {#if isAudioTool}
          <Music size={14} aria-hidden="true" />
        {:else}
          <Film size={14} aria-hidden="true" />
        {/if}
        <span>{copy.category}</span>
      </span>
    </div>

    <h1
      id="server-media-title"
      class="m-0 text-[clamp(1.75rem,3.5vw,2.4rem)] font-extrabold leading-[1.15] tracking-[-0.025em] text-text-primary"
    >
      {title}
    </h1>
    <p class="mx-auto mt-2.5 mb-0 max-w-lg text-sm leading-6 text-text-muted sm:text-base">
      {copy.description}
    </p>
  </header>

  {#if !ENABLED}
    <div
      class="rounded-2xl border border-border bg-surface p-6 text-center text-sm font-medium text-text-muted"
      role="status"
    >
      {copy.unavailable}
    </div>
  {:else if busy}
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
        <span>{copy.choose}</span>
        <input
          class="sr-only"
          type="file"
          accept={acceptAttr}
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
          class="grid size-11 shrink-0 place-items-center rounded-xl {isAudioTool
            ? 'bg-cat-audio-bg text-cat-audio-fg'
            : 'bg-cat-video-bg text-cat-video-fg'}"
        >
          {#if isAudioTool}
            <Music size={20} aria-hidden="true" />
          {:else}
            <Film size={20} aria-hidden="true" />
          {/if}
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

      {#if operation === "video-to-gif"}
        <div class="mt-5 space-y-4">
          <div class="grid grid-cols-2 gap-3">
            <label class="text-sm font-bold text-text-primary">
              {id ? "Mulai (detik)" : "Start (seconds)"}
              <input
                class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
                type="number"
                min="0"
                max="590"
                step="0.1"
                bind:value={start}
              />
            </label>
            <label class="text-sm font-bold text-text-primary">
              {id ? "Durasi (1–30 detik)" : "Duration (1–30 s)"}
              <input
                class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
                type="number"
                min="1"
                max="30"
                step="0.1"
                bind:value={duration}
              />
            </label>
          </div>

          <div>
            <p class="m-0 mb-2 text-sm font-bold text-text-primary">
              {id ? "Lebar GIF" : "GIF width"}
            </p>
            <div class="grid grid-cols-3 gap-2" role="group" aria-label={id ? "Lebar GIF" : "GIF width"}>
              {#each [320, 480, 640] as w (w)}
                <button
                  type="button"
                  aria-pressed={width === w}
                  onclick={() => (width = w)}
                  class="min-h-10 rounded-xl border text-xs font-bold tabular-nums transition-colors duration-150 {width ===
                  w
                    ? 'border-primary bg-primary-soft text-primary-control'
                    : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
                >
                  {w} px
                </button>
              {/each}
            </div>
          </div>

          <div>
            <p class="m-0 mb-2 text-sm font-bold text-text-primary">FPS</p>
            <div class="grid grid-cols-5 gap-2" role="group" aria-label="FPS">
              {#each [5, 8, 10, 12, 15] as f (f)}
                <button
                  type="button"
                  aria-pressed={fps === f}
                  onclick={() => (fps = f)}
                  class="min-h-10 rounded-xl border text-xs font-bold tabular-nums transition-colors duration-150 {fps ===
                  f
                    ? 'border-primary bg-primary-soft text-primary-control'
                    : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
                >
                  {f}
                </button>
              {/each}
            </div>
          </div>
        </div>
      {:else if operation === "compress-video"}
        <div class="mt-5">
          <p class="m-0 mb-2.5 text-sm font-bold text-text-primary">
            {id ? "Preset kompresi" : "Compression preset"}
          </p>
          <div class="grid gap-2.5 sm:grid-cols-2" role="radiogroup" aria-label={id ? "Preset kompresi" : "Compression preset"}>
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
      {:else if operation === "convert-video"}
        <div class="mt-5 space-y-4">
          <div>
            <p class="m-0 mb-2 text-sm font-bold text-text-primary">
              {id ? "Format tujuan" : "Output format"}
            </p>
            <div class="grid grid-cols-3 gap-2" role="group" aria-label={id ? "Format tujuan" : "Output format"}>
              {#each ["mp4", "mov", "webm"] as fmt (fmt)}
                <button
                  type="button"
                  aria-pressed={videoFormat === fmt}
                  onclick={() => (videoFormat = fmt as "mp4" | "mov" | "webm")}
                  class="min-h-11 rounded-xl border text-xs font-bold uppercase transition-colors duration-150 {videoFormat ===
                  fmt
                    ? 'border-primary bg-primary-soft text-primary-control'
                    : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
                >
                  {fmt}
                </button>
              {/each}
            </div>
          </div>

          <div>
            <p class="m-0 mb-2 text-sm font-bold text-text-primary">
              {id ? "Resolusi" : "Resolution"}
            </p>
            <div class="grid grid-cols-4 gap-2" role="group" aria-label={id ? "Resolusi" : "Resolution"}>
              {#each [{ id: "original" as const, label: id ? "Asli" : "Original" }, { id: "1080p" as const, label: "1080p" }, { id: "720p" as const, label: "720p" }, { id: "480p" as const, label: "480p" }] as res (res.id)}
                <button
                  type="button"
                  aria-pressed={resolution === res.id}
                  onclick={() => (resolution = res.id)}
                  class="min-h-10 rounded-xl border text-xs font-bold transition-colors duration-150 {resolution ===
                  res.id
                    ? 'border-primary bg-primary-soft text-primary-control'
                    : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
                >
                  {res.label}
                </button>
              {/each}
            </div>
          </div>
        </div>
      {:else if operation === "convert-audio"}
        <div class="mt-5 space-y-4">
          <div>
            <p class="m-0 mb-2 text-sm font-bold text-text-primary">
              {id ? "Format audio tujuan" : "Output format"}
            </p>
            <div class="grid grid-cols-5 gap-2" role="group" aria-label={id ? "Format audio tujuan" : "Output format"}>
              {#each ["mp3", "wav", "m4a", "ogg", "flac"] as fmt (fmt)}
                <button
                  type="button"
                  aria-pressed={audioFormat === fmt}
                  onclick={() =>
                    (audioFormat = fmt as "mp3" | "wav" | "m4a" | "ogg" | "flac")}
                  class="min-h-11 rounded-xl border text-xs font-bold uppercase transition-colors duration-150 {audioFormat ===
                  fmt
                    ? 'border-primary bg-primary-soft text-primary-control'
                    : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
                >
                  {fmt}
                </button>
              {/each}
            </div>
          </div>

          {#if audioFormat !== "wav" && audioFormat !== "flac"}
            <div>
              <p class="m-0 mb-2 text-sm font-bold text-text-primary">Bitrate</p>
              <div class="grid grid-cols-3 gap-2" role="group" aria-label="Bitrate">
                {#each ["128k", "192k", "320k"] as br (br)}
                  <button
                    type="button"
                    aria-pressed={bitrate === br}
                    onclick={() => (bitrate = br as "128k" | "192k" | "320k")}
                    class="min-h-10 rounded-xl border text-xs font-bold tabular-nums transition-colors duration-150 {bitrate ===
                    br
                      ? 'border-primary bg-primary-soft text-primary-control'
                      : 'border-border bg-surface-subtle text-text-primary hover:border-primary/40'}"
                  >
                    {br}
                  </button>
                {/each}
              </div>
            </div>
          {/if}
        </div>
      {:else if operation === "trim-video"}
        <div class="mt-5 grid grid-cols-2 gap-3">
          <label class="text-sm font-bold text-text-primary">
            {id ? "Mulai (detik)" : "Start (seconds)"}
            <input
              class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
              type="number"
              min="0"
              max="599"
              step="0.1"
              bind:value={start}
            />
          </label>
          <label class="text-sm font-bold text-text-primary">
            {id ? "Selesai (detik)" : "End (seconds)"}
            <input
              class="mt-1.5 min-h-11 w-full rounded-xl border border-border bg-surface-subtle px-3 py-2 text-sm font-medium text-text-primary tabular-nums"
              type="number"
              min="0.5"
              max="600"
              step="0.1"
              bind:value={end}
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
        disabled={busy || !file || !ENABLED}
        onclick={process}
        class="mt-6 inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-6 py-3.5 text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary disabled:opacity-50 disabled:shadow-none"
      >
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
