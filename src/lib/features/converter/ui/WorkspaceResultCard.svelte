<script lang="ts">
  import {
    CheckCircle2,
    Download,
    FileCheck2,
    RotateCcw,
  } from "@lucide/svelte";
  import { formatBytes } from "../shared/files";

  export interface ResultFileItem {
    name: string;
    size?: number;
    href?: string;
    onDownload?: () => void;
  }

  let {
    badgeLabel,
    title,
    summary,
    highlightStat,
    primaryDownloadLabel,
    primaryDownloadHref,
    primaryDownloadName,
    onPrimaryDownload,
    files = [],
    downloadFileLabel,
    resetLabel,
    onReset,
  }: {
    badgeLabel: string;
    title: string;
    summary?: string;
    highlightStat?: string;
    primaryDownloadLabel: string;
    primaryDownloadHref?: string;
    primaryDownloadName?: string;
    onPrimaryDownload?: () => void;
    files?: ResultFileItem[];
    downloadFileLabel: string;
    resetLabel: string;
    onReset: () => void;
  } = $props();
</script>

<div
  class="animate-stage-in rounded-2xl border border-success/40 bg-surface p-6 text-center shadow-[0_6px_24px_rgba(21,128,61,0.08)] sm:p-8"
  role="status"
  aria-live="polite"
>
  <div class="flex flex-col items-center">
    <span
      class="grid size-16 place-items-center rounded-2xl bg-success-soft text-success ring-1 ring-success/25"
    >
      <CheckCircle2 size={34} aria-hidden="true" />
    </span>

    <span
      class="mt-4 inline-flex items-center gap-1.5 rounded-full bg-success-soft px-3.5 py-1 text-xs font-bold text-success ring-1 ring-success/25"
    >
      <FileCheck2 size={14} aria-hidden="true" />
      <span>{badgeLabel}</span>
    </span>

    <h2
      class="mt-3 mb-0 text-xl font-extrabold tracking-[-0.02em] text-text-primary sm:text-2xl"
    >
      {title}
    </h2>

    {#if summary}
      <p class="mt-1.5 mb-0 max-w-md text-sm leading-6 text-text-muted">
        {summary}
      </p>
    {/if}

    {#if highlightStat}
      <p
        class="mt-3 mb-0 inline-flex items-center rounded-xl border border-border bg-surface-subtle px-4 py-2 text-sm font-bold text-text-primary tabular-nums"
      >
        {highlightStat}
      </p>
    {/if}
  </div>

  <div class="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
    {#if primaryDownloadHref}
      <a
        href={primaryDownloadHref}
        download={primaryDownloadName}
        class="inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-8 py-3.5 text-base font-bold text-primary-foreground no-underline shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary active:scale-[0.99] sm:w-auto"
      >
        <Download size={20} aria-hidden="true" />
        <span>{primaryDownloadLabel}</span>
      </a>
    {:else if onPrimaryDownload}
      <button
        type="button"
        onclick={onPrimaryDownload}
        class="inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-control px-8 py-3.5 text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(2,132,199,0.28)] transition-colors duration-150 hover:bg-primary active:scale-[0.99] sm:w-auto"
      >
        <Download size={20} aria-hidden="true" />
        <span>{primaryDownloadLabel}</span>
      </button>
    {/if}

    <button
      type="button"
      onclick={onReset}
      class="inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-xl border border-border bg-surface-subtle px-5 py-3 text-sm font-semibold text-text-primary transition-colors duration-150 hover:border-primary/50 hover:bg-surface sm:w-auto"
    >
      <RotateCcw size={16} aria-hidden="true" />
      <span>{resetLabel}</span>
    </button>
  </div>

  {#if files.length > 0}
    <ul
      class="mt-7 m-0 list-none divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-subtle text-left p-0"
    >
      {#each files as item, index (`${item.name}-${index}`)}
        <li class="flex items-center justify-between gap-3 px-4 py-3">
          <div class="min-w-0 flex-1">
            <p
              class="m-0 truncate text-sm font-semibold text-text-primary"
              title={item.name}
            >
              {item.name}
            </p>
            {#if item.size !== undefined}
              <p class="mt-0.5 mb-0 text-xs font-medium text-text-muted tabular-nums">
                {formatBytes(item.size)}
              </p>
            {/if}
          </div>
          {#if item.href}
            <a
              href={item.href}
              download={item.name}
              class="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 text-xs font-semibold text-text-primary no-underline transition-colors duration-150 hover:border-primary/50 hover:text-primary-control"
            >
              <Download size={14} aria-hidden="true" />
              <span>{downloadFileLabel}</span>
            </a>
          {:else if item.onDownload}
            <button
              type="button"
              onclick={item.onDownload}
              class="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 text-xs font-semibold text-text-primary transition-colors duration-150 hover:border-primary/50 hover:text-primary-control"
            >
              <Download size={14} aria-hidden="true" />
              <span>{downloadFileLabel}</span>
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>
