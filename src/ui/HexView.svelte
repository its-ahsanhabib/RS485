<script lang="ts">
  import type { FieldSpan } from '../protocols/types';

  let {
    bytes,
    spans = [],
    label = 'Frame bytes',
  }: { bytes: Uint8Array; spans?: FieldSpan[]; label?: string } = $props();

  /** Index of the span under the pointer or keyboard focus. */
  let active = $state<number | null>(null);

  const spanOf = $derived.by(() => {
    const m = new Array<number>(bytes.length).fill(-1);
    spans.forEach((s, k) => {
      for (let i = s.start; i < Math.min(s.end, bytes.length); i++) m[i] = k;
    });
    return m;
  });

  const hue = (k: number) => (k * 47 + 200) % 360;
  const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
  const activeSpan = $derived(active !== null ? spans[active] : undefined);
</script>

<div class="hexview" role="group" aria-label={label}>
  <div class="bytes mono">
    {#each bytes as b, i (i)}
      {@const k = spanOf[i] ?? -1}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <span
        class="b"
        class:hl={k >= 0 && k === active}
        class:plain={k < 0}
        style:--h={k >= 0 ? hue(k) : null}
        title={k >= 0 ? `${spans[k]!.name} = ${spans[k]!.value}` : undefined}
        onmouseenter={() => (active = k >= 0 ? k : null)}
        onmouseleave={() => (active = null)}>{hex2(b)}</span
      >
    {/each}
  </div>

  <p class="detail" aria-live="polite">
    {#if activeSpan}
      <strong>{activeSpan.name}</strong> = {activeSpan.value}
      <span class="muted">
        (byte{activeSpan.end - activeSpan.start > 1
          ? `s ${activeSpan.start}–${activeSpan.end - 1}`
          : ` ${activeSpan.start}`})
      </span>
    {:else if spans.length}
      <span class="muted">Hover a byte or a field below.</span>
    {/if}
  </p>

  {#if spans.length}
    <ul class="legend">
      {#each spans as s, k (k)}
        <li>
          <button
            type="button"
            class="chip"
            class:hl={k === active}
            style:--h={hue(k)}
            onmouseenter={() => (active = k)}
            onmouseleave={() => (active = null)}
            onfocus={() => (active = k)}
            onblur={() => (active = null)}
          >
            <span class="name">{s.name}</span>
            <span class="val mono">{s.value}</span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .bytes {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
  }
  .b {
    padding: 2px 4px;
    border-radius: 3px;
    background: hsl(var(--h) 70% 50% / 0.18);
    border-bottom: 2px solid hsl(var(--h) 65% 50%);
    cursor: default;
  }
  .b.plain {
    background: var(--panel-2);
    border-bottom-color: var(--border);
  }
  .b.hl {
    background: hsl(var(--h) 75% 50% / 0.5);
    outline: 1px solid hsl(var(--h) 75% 45%);
  }
  .detail {
    min-height: 1.4em;
    margin: 0.3rem 0;
  }
  .muted {
    color: var(--muted);
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .chip {
    display: inline-flex;
    gap: 0.4rem;
    align-items: baseline;
    padding: 0.1rem 0.45rem;
    font-size: 0.85em;
    border-left: 4px solid hsl(var(--h) 65% 50%);
  }
  .chip.hl {
    background: hsl(var(--h) 75% 50% / 0.25);
  }
  .val {
    color: var(--muted);
  }
</style>
