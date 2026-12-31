<script lang="ts">
  import {
    AlertCircle,
    ArrowLeft,
    Eye,
    EyeOff,
    FileText,
    Lock,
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
  let password = $state("");
  let showPassword = $state(false);
  let busy = $state(false);
  let activeStep = $state(0);
  let progressPercent = $state(0);
  let elapsedSeconds = $state(0);
  let draggingZone = $state(false);
  let error = $state("");
  let downloadUrl = $state("");
  let outputName = $state("protected.pdf");
  let outputSize = $state(0);

  const copy = $derived(
    isId
      ? {
          back: "Semua alat",
          category: "PDF",
          title: "Lindungi PDF dengan password",
          privacy:
            "Diproses di server. File dan password terenkripsi dihapus otomatis setelah 15 menit.",
          serverBadge: "Diproses di server, dihapus otomatis",
          select: "Pilih file PDF",
          orDrop: "atau seret file PDF ke sini (maks. 25 MB)",
          password: "Password untuk membuka PDF",
          passwordPlaceholder: "Masukkan password",
          showPass: "Tampilkan password",
          hidePass: "Sembunyikan password",
          run: "Lindungi PDF",
          remove: "Hapus file",
          processingTitle: "Mengunci PDF…",
          processingSub: "Biarkan tab ini tetap terbuka sampai selesai.",
          steps: [
            { id: "upload", label: "Mengunggah PDF & enkripsi password" },
            { id: "queue", label: "Masuk antrean server" },
            { id: "lock", label: "Menerapkan proteksi PDF" },
            { id: "download", label: "Menyiapkan hasil unduhan" },
          ],
          readyBadge: "Siap diunduh",
          readyTitle: "PDF berhasil dilindungi",
          readySummary: "PDF kini memerlukan password saat dibuka.",
          download: "Unduh PDF terlindungi",
          downloadFile: "Unduh",
          again: "Lindungi PDF lain",
          missing: "Pilih file PDF dan masukkan password.",
          tooLarge: "Ukuran PDF melebihi batas 25 MB.",
          unavailable: "Layanan server belum dikonfigurasi.",
          rateLimited: "Batas server tercapai. Coba lagi nanti.",
          failed: "PDF tidak dapat diproses. Periksa file dan coba lagi.",
        }
      : {
          back: "All tools",
          category: "PDF",
          title: "Protect PDF with a password",
          privacy:
            "Processed on our server. Files and encrypted passwords are deleted automatically after 15 minutes.",
          serverBadge: "Processed on server, deleted automatically",
          select: "Select PDF file",
          orDrop: "or drop a PDF file here (max 25 MB)",
          password: "Password to open the PDF",
          passwordPlaceholder: "Enter a password",
          showPass: "Show password",
          hidePass: "Hide password",
          run: "Protect PDF",
          remove: "Remove file",
          processingTitle: "Locking PDF…",
          processingSub: "Keep this tab open until processing finishes.",
          steps: [
            { id: "upload", label: "Uploading PDF & encrypting password" },
            { id: "queue", label: "Queued on server" },
            { id: "lock", label: "Applying PDF encryption" },
            { id: "download", label: "Preparing download" },
          ],
          readyBadge: "Ready to download",
          readyTitle: "Your protected PDF is ready",
          readySummary: "Opening this PDF now requires your password.",
          download: "Download protected PDF",
          downloadFile: "Download",
          again: "Protect another PDF",
          missing: "Choose a PDF and enter a password.",
          tooLarge: "PDF exceeds the 25 MB limit.",
          unavailable: "Server service is not configured.",
          rateLimited: "Server limit reached. Try again shortly.",
          failed: "Couldn't process this PDF. Check the file and try again.",
        },
  );

  function clearDownload() {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = "";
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

  async function protect() {
    if (!file || !password || busy) {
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
          tool: "protect-pdf",
          filename: file.name,
          mimeType: "application/pdf",
          size: file.size,
          options: {},
          password,
        }),
      });
      const job = await createdResponse.json();
      if (!createdResponse.ok) {
        throw new Error(
          createdResponse.status === 429
            ? "rate-limited"
            : (job?.error?.code ?? "create failed"),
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
        await new Promise((resolve) => setTimeout(resolve, 1000));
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
      outputName = result.output.name || "protected.pdf";
      outputSize = Number(result.output.bytes ?? blob.size);
      progressPercent = 100;
      password = "";
      showPassword = false;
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
    password = "";
    showPassword = false;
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
  aria-labelledby="protect-pdf-title"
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
      id="protect-pdf-title"
      class="m-0 text-[clamp(1.75rem,3.5vw,2.4rem)] font-extrabold leading-[1.15] tracking-[-0.025em] text-text-primary"
    >
      {copy.title}
    </h1>
    <p class="mx-auto mt-2.5 mb-0 max-w-lg text-sm leading-6 text-text-muted sm:text-base">
      {copy.privacy}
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
      summary={copy.readySummary}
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
    <form
      class="animate-stage-in rounded-2xl border border-border bg-surface p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_12px_rgba(0,0,0,0.03)] sm:p-6"
      onsubmit={(event) => {
        event.preventDefault();
        void protect();
      }}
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
        <label
          class="block text-sm font-bold text-text-primary"
          for="protect-password"
        >
          {copy.password}
        </label>
        <div class="relative mt-2 flex items-center">
          <input
            id="protect-password"
            class="min-h-12 w-full rounded-xl border border-border bg-surface-subtle pr-12 pl-3.5 py-2.5 text-sm text-text-primary"
            type={showPassword ? "text" : "password"}
            autocomplete="new-password"
            maxlength="127"
            placeholder={copy.passwordPlaceholder}
            bind:value={password}
          />
          <button
            type="button"
            aria-label={showPassword ? copy.hidePass : copy.showPass}
            aria-pressed={showPassword}
            onclick={() => (showPassword = !showPassword)}
            class="absolute right-2 inline-flex size-9 items-center justify-center rounded-lg text-text-muted transition-colors duration-150 hover:bg-surface hover:text-text-primary"
          >
            {#if showPassword}
              <EyeOff size={18} aria-hidden="true" />
            {:else}
              <Eye size={18} aria-hidden="true" />
            {/if}
          </button>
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
        type="submit"
        disabled={busy || !file || !password}
        class="mt-6 inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-6 py-3.5 text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary disabled:opacity-50 disabled:shadow-none"
      >
        <Lock size={19} aria-hidden="true" />
        <span>{copy.run}</span>
      </button>
    </form>
  {/if}

  <p
    class="mt-6 flex items-center justify-center gap-1.5 text-xs font-medium text-text-muted"
  >
    <Server size={14} class="text-primary-control" aria-hidden="true" />
    <span>{copy.serverBadge}</span>
  </p>
</section>
