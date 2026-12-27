<script lang="ts">
  import { CheckCircle2, LoaderCircle } from "@lucide/svelte";

  export interface ProgressStep {
    id: string;
    label: string;
  }

  let {
    title,
    subtitle,
    steps,
    activeStepIndex,
    percent = null,
    elapsedSeconds = 0,
  }: {
    title: string;
    subtitle?: string;
    steps: ProgressStep[];
    activeStepIndex: number;
    percent?: number | null;
    elapsedSeconds?: number;
  } = $props();

  const formattedElapsed = $derived.by(() => {
    const mins = Math.floor(elapsedSeconds / 60);
    const secs = elapsedSeconds % 60;
    return `${mins}:${String(secs).padStart(2, "0")}`;
  });

  const clampedPercent = $derived(
    percent === null ? null : Math.max(0, Math.min(100, Math.round(percent))),
  );
</script>

<div
  class="animate-stage-in rounded-2xl border border-primary/30 bg-surface p-6 shadow-[0_4px_20px_rgba(2,132,199,0.08)] sm:p-8"
  role="status"
  aria-live="polite"
>
  <div class="flex items-start justify-between gap-4">
    <div class="flex items-center gap-3.5">
      <span
        class="grid size-12 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-control"
      >
        <LoaderCircle size={24} class="animate-spin" aria-hidden="true" />
      </span>
      <div class="text-left">
        <h2 class="m-0 text-lg font-bold text-text-primary">{title}</h2>
        {#if subtitle}
          <p class="mt-0.5 mb-0 text-sm text-text-muted">{subtitle}</p>
        {/if}
      </div>
    </div>

    <div class="flex shrink-0 flex-col items-end gap-0.5 text-right tabular-nums">
      {#if clampedPercent !== null}
        <span class="text-lg font-extrabold text-primary-control">
          {clampedPercent}%
        </span>
      {/if}
      <span class="text-xs font-semibold text-text-muted">
        {formattedElapsed}
      </span>
    </div>
  </div>

  <div class="mt-6">
    <div
      class="relative h-2.5 w-full overflow-hidden rounded-full bg-surface-subtle ring-1 ring-border"
      role="progressbar"
      aria-label={title}
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow={clampedPercent ?? undefined}
    >
      {#if clampedPercent !== null}
        <div
          class="h-full rounded-full bg-primary-control transition-[width] duration-200 ease-out"
          style={`width: ${Math.max(4, clampedPercent)}%`}
        ></div>
      {:else}
        <div
          class="animate-kovert-indeterminate h-full w-1/3 rounded-full bg-primary-control"
        ></div>
      {/if}
    </div>
  </div>

  <ol class="mt-6 m-0 grid list-none gap-2.5 p-0 sm:grid-cols-2">
    {#each steps as step, index (step.id)}
      {@const done = index < activeStepIndex}
      {@const active = index === activeStepIndex}
      <li
        class="flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm transition-colors duration-150 {done
          ? 'border-success/30 bg-success-soft text-success'
          : active
            ? 'border-primary/50 bg-primary-soft font-semibold text-text-primary'
            : 'border-border bg-surface-subtle text-text-muted'}"
      >
        {#if done}
          <CheckCircle2 size={16} class="shrink-0 text-success" aria-hidden="true" />
        {:else if active}
          <LoaderCircle
            size={16}
            class="shrink-0 animate-spin text-primary-control"
            aria-hidden="true"
          />
        {:else}
          <span
            class="grid size-5 shrink-0 place-items-center rounded-full border border-border bg-surface text-[0.7rem] font-bold text-text-muted tabular-nums"
          >
            {index + 1}
          </span>
        {/if}
        <span class="truncate">{step.label}</span>
      </li>
    {/each}
  </ol>
</div>
