<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    count,
    rowHeight = 20,
    autoscroll = $bindable(true),
    follow = true,
    row,
    label = 'List',
  }: {
    count: number;
    rowHeight?: number;
    autoscroll?: boolean;
    /** Stay pinned to the bottom as rows arrive (logs). Off for tables. */
    follow?: boolean;
    row: Snippet<[number]>;
    label?: string;
  } = $props();

  const OVERSCAN = 6;

  let viewport: HTMLDivElement | undefined = $state();
  let scrollTop = $state(0);
  let height = $state(400);

  const start = $derived(Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN));
  const end = $derived(Math.min(count, Math.ceil((scrollTop + height) / rowHeight) + OVERSCAN));
  const indices = $derived(Array.from({ length: Math.max(0, end - start) }, (_, k) => start + k));

  // Keep pinned to the bottom while new rows arrive.
  $effect(() => {
    void count;
    if (follow && autoscroll && viewport) viewport.scrollTop = viewport.scrollHeight;
  });

  function onscroll() {
    if (!viewport) return;
    scrollTop = viewport.scrollTop;
    if (!follow) return;
    const atBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 4;
    if (atBottom !== autoscroll) autoscroll = atBottom;
  }
</script>

<!-- A scrollable log must be focusable so keyboard users can scroll it. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="viewport"
  bind:this={viewport}
  bind:clientHeight={height}
  {onscroll}
  role="log"
  aria-label={label}
  tabindex="0"
>
  <div class="spacer" style:height="{count * rowHeight}px">
    <div class="window" style:top="{start * rowHeight}px">
      {#each indices as i (i)}
        <div class="row" style:height="{rowHeight}px">{@render row(i)}</div>
      {/each}
    </div>
  </div>
</div>

<style>
  .viewport {
    overflow: auto;
    position: relative;
    height: 100%;
    min-height: 0;
  }
  .spacer {
    position: relative;
    min-width: 100%;
  }
  .window {
    position: absolute;
    left: 0;
    min-width: 100%;
  }
  .row {
    white-space: nowrap;
    overflow: hidden;
  }
</style>
