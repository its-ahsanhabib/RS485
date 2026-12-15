<script lang="ts">
  import Tabs from '../../ui/Tabs.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { setShortcuts } from '../../app/shortcuts';
  import { onDestroy, onMount } from 'svelte';
  import { getDb } from '../../store/db';
  import { liveQueryState } from '../../store/live.svelte';
  import { saveBlobFile, saveTextFile, timestampedName } from '../../store/fileIO';
  import { fmtClock } from '../../util/time';
  import { pollRun } from '../poller/poller.svelte';
  import { sniff } from '../sniffer/sniffer.svelte';
  import {
    WINDOWS,
    activeStore,
    charts,
    clearLive,
    currentView,
    loadReplay,
    pan,
    plotData,
    plotUi,
    resetView,
    setSource,
    togglePause,
    view,
    zoom,
  } from './plot.svelte';
  import { plotToCsv } from './csv';
  import { composePng } from './png';
  import PlotChart from './PlotChart.svelte';
  import { toast } from '../../ui/toasts.svelte';

  const maps = liveQueryState(
    () => getDb().registerMaps.toArray(),
    [] as Array<{ id: string; name: string; entries: unknown[] }>,
  );
  const captures = liveQueryState(
    () =>
      getDb()
        .captures.toArray()
        .then((r) => r.map((c) => ({ id: c.id, name: c.name, frames: c.frameCount })).reverse()),
    [] as Array<{ id: string; name: string; frames: number }>,
  );
  onDestroy(() => {
    maps.destroy();
    captures.destroy();
  });

  const hasReplay = $derived(plotData.replay !== null);
  const store = $derived(activeStore());
  const live = $derived(plotUi.source === 'live');
  /** Re-read the (non-reactive) store whenever data arrives. */
  const meta = $derived.by(() => {
    void plotUi.tick;
    void plotUi.source;
    return store.meta.map((m) => ({ ...m }));
  });
  const metaKey = $derived(meta.map((m) => `${m.key}|${m.name}|${m.unit}|${m.slot}`).join(';'));
  const groups = $derived.by(() => {
    const out: Array<{ unit: string; idx: number[] }> = [];
    meta.forEach((m, i) => {
      let g = out.find((x) => x.unit === m.unit);
      if (!g) out.push((g = { unit: m.unit, idx: [] }));
      g.idx.push(i);
    });
    return out;
  });
  const overflow = $derived.by(() => {
    void plotUi.tick;
    return [...store.overflow];
  });
  const rows = $derived.by(() => {
    void plotUi.tick;
    return store.rows;
  });
  const dropped = $derived.by(() => {
    void plotUi.tick;
    return store.dropped;
  });

  let hoverX = $state<number | null>(null);
  const fmt = (v: number | null) => (v === null ? '–' : String(Number(v.toPrecision(6))));
  /** Hovered value if the pointer is on the chart, otherwise the newest value. */
  function shown(i: number): number | null {
    void plotUi.tick;
    if (hoverX !== null) {
      const r = store.nearestRow(hoverX);
      return r >= 0 ? store.valueAt(i, r) : null;
    }
    return store.last(i);
  }
  const readoutTime = $derived(hoverX !== null ? fmtClock(hoverX * 1000) : null);

  const visibleSeries = $derived(meta.map((_, i) => i).filter((i) => !plotUi.hidden[meta[i]!.key]));

  function toggle(key: string) {
    plotUi.hidden[key] = !plotUi.hidden[key];
  }

  const yFixedBad = $derived(plotUi.yMode === 'fixed' && !(plotUi.yMax > plotUi.yMin));

  // ---- exports ----
  async function exportCsv() {
    if (!store.rows) return toast('info', 'Nothing to export yet.');
    const v = plotUi.xView ?? currentView();
    const csv = plotToCsv(store, { x0: v.min, x1: v.max, series: visibleSeries });
    const r = await saveTextFile(timestampedName('plot', 'csv'), csv, 'text/csv');
    if (r === 'saved')
      toast('success', `Exported ${csv.split('\r\n').length - 2} rows of the visible series.`);
  }

  async function exportPng() {
    const root = document.querySelector('.plot') as HTMLElement | null;
    const cs = root ? getComputedStyle(root) : null;
    const panels = groups
      .map((g) => ({ title: g.unit || 'value', chart: charts.get(g.unit)! }))
      .filter((p) => p.chart);
    const legend = meta
      .filter((m) => !plotUi.hidden[m.key])
      .map((m) => ({
        color: cs?.getPropertyValue(`--series-${m.slot + 1}`).trim() || '#888',
        label: m.unit ? `${m.name} (${m.unit})` : m.name,
      }));
    const blob = await composePng(panels, legend, {
      background: cs?.getPropertyValue('--panel').trim() || '#fff',
      ink: cs?.getPropertyValue('--text').trim() || '#111',
      muted: cs?.getPropertyValue('--muted').trim() || '#666',
      title: live ? 'Live plot' : `Replay: ${plotUi.replayName}`,
    });
    if (!blob) return toast('info', 'Nothing to export yet.');
    const r = await saveBlobFile(timestampedName('plot', 'png'), blob);
    if (r === 'saved') toast('success', 'Chart exported as PNG.');
  }

  function onKey(e: KeyboardEvent) {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const k = e.key;
    if (k === 'ArrowLeft') pan(-0.25);
    else if (k === 'ArrowRight') pan(0.25);
    else if (k === '+' || k === '=') zoom(0.5);
    else if (k === '-') zoom(2);
    else if (k === '0' || k === 'Home') resetView();
    else return;
    e.preventDefault();
  }

  // ---- table view: the newest rows of the visible series (an alternative to hovering) ----
  const tableRows = $derived.by(() => {
    void plotUi.tick;
    const n = store.rows;
    const out: Array<{ x: number; vals: Array<number | null> }> = [];
    for (let r = n - 1; r >= Math.max(0, n - 20); r--)
      out.push({ x: store.xAt(r), vals: visibleSeries.map((i) => store.valueAt(i, r)) });
    return out;
  });

  const livePollerOn = $derived(pollRun.running);
  const sniffOn = $derived(sniff.running);
  void view;

  // Keyboard shortcuts for this page (Ctrl+Enter, Alt+P, Alt+C); removed when the page closes.
  onMount(() =>
    setShortcuts({
      pause: () => {
        if (live) togglePause();
      },
      clear: () => {
        if (live) clearLive();
      },
    }),
  );
</script>

<!-- Keyboard shortcuts (arrows, +, −, 0) act on the whole plot area; every one also has a button. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="plot" onkeydown={onKey} aria-label="Plot">
  <div class="title">
    <h2>Plot</h2>
    <span class="muted status">
      {#if live}
        Poller {livePollerOn ? '● running' : '○ stopped'} · Sniffer {sniffOn
          ? '● running'
          : '○ stopped'}
      {:else}
        Replay of “{plotUi.replayName}” (no port needed)
      {/if}
    </span>
  </div>

  <div class="filters" role="toolbar" aria-label="Plot controls">
    <span class="seg" role="group" aria-label="Source">
      <button type="button" class:on={live} aria-pressed={live} onclick={() => setSource('live')}
        ><Icon name="fiber_manual_record" /> Live</button
      >
      <button
        type="button"
        class:on={!live}
        aria-pressed={!live}
        disabled={!hasReplay}
        title={hasReplay ? '' : 'Load a capture below first'}
        onclick={() => setSource('replay')}>Replay</button
      >
    </span>
    {#if live}
      <Tabs
        label="Time window"
        variant="chips"
        value={plotUi.windowSec}
        onchange={(v) => (plotUi.windowSec = v)}
        items={WINDOWS.map((w) => ({ value: w.sec, label: w.label }))}
      />
    {/if}
    <Tabs
      label="Y axis"
      variant="chips"
      value={plotUi.yMode}
      onchange={(v) => (plotUi.yMode = v as 'auto' | 'fixed')}
      items={[
        { value: 'auto', label: 'Y: auto' },
        { value: 'fixed', label: 'Y: fixed' },
      ]}
    />
    {#if plotUi.yMode === 'fixed'}
      <input
        class="num"
        type="number"
        step="any"
        bind:value={plotUi.yMin}
        aria-label="Y minimum"
        aria-invalid={yFixedBad ? 'true' : undefined}
      />
      <span class="muted">to</span>
      <input
        class="num"
        type="number"
        step="any"
        bind:value={plotUi.yMax}
        aria-label="Y maximum"
        aria-invalid={yFixedBad ? 'true' : undefined}
      />
    {/if}
    <span class="sep"></span>
    {#if live}
      <button type="button" aria-pressed={plotUi.paused} onclick={togglePause}
        ><Icon name={plotUi.paused ? 'play_arrow' : 'pause'} />
        {plotUi.paused ? 'Resume' : 'Pause'}</button
      >
    {/if}
    <button type="button" onclick={() => zoom(0.5)} aria-label="Zoom in" title="Zoom in (+)"
      ><Icon name="zoom_in" /></button
    >
    <button type="button" onclick={() => zoom(2)} aria-label="Zoom out" title="Zoom out (−)"
      ><Icon name="zoom_out" /></button
    >
    <button type="button" onclick={() => pan(-0.25)} aria-label="Pan left" title="Pan left (←)"
      ><Icon name="chevron_left" /></button
    >
    <button type="button" onclick={() => pan(0.25)} aria-label="Pan right" title="Pan right (→)"
      ><Icon name="chevron_right" /></button
    >
    <button
      type="button"
      onclick={resetView}
      disabled={!plotUi.xView}
      title="Follow the live window / fit everything (0, or double-click the chart)"
    >
      Reset view
    </button>
    <span class="sep"></span>
    {#if live}<button type="button" onclick={clearLive} disabled={!rows}
        ><Icon name="delete_sweep" /> Clear</button
      >{/if}
    <button type="button" onclick={() => void exportCsv()} disabled={!rows}
      ><Icon name="download" /> Export CSV</button
    >
    <button type="button" onclick={() => void exportPng()} disabled={!rows}
      ><Icon name="image" /> Export PNG</button
    >
  </div>

  <div class="filters sources">
    <label>
      Register map for sniffed / replayed data
      <select bind:value={plotUi.mapId} aria-label="Register map">
        <option value={null}>(none)</option>
        {#each maps.value as m (m.id)}<option value={m.id}>{m.name} ({m.entries.length})</option
          >{/each}
      </select>
    </label>
    <label>
      Saved capture
      <select bind:value={plotUi.replayId} aria-label="Saved capture">
        <option value="">(choose)</option>
        {#each captures.value as c (c.id)}<option value={c.id}
            >{c.name} ({c.frames.toLocaleString()})</option
          >{/each}
      </select>
    </label>
    <button
      type="button"
      disabled={!plotUi.replayId || plotUi.replayLoading}
      onclick={() => void loadReplay(plotUi.replayId)}
    >
      {plotUi.replayLoading ? 'Loading…' : 'Replay capture'}
    </button>
  </div>

  {#if meta.length === 0}
    <div class="empty">
      <p><strong>No values to plot yet.</strong> There are three ways to get data:</p>
      <ol>
        <li>
          <strong>Poller:</strong> in the register map tick <em>Plot</em> for the registers you want,
          then start polling (try the Demo Modbus slave: register 0 is a sine wave).
        </li>
        <li>
          <strong>Sniffer:</strong> choose a register map above, then sniff. Values come from responses
          whose request was seen.
        </li>
        <li>
          <strong>Replay:</strong> choose a register map and a saved capture above and press
          <em>Replay capture</em>.
        </li>
      </ol>
    </div>
  {:else}
    <ul class="legend" aria-label="Series">
      {#each meta as m, i (m.key)}
        <li>
          <button
            type="button"
            class="lg"
            class:off={plotUi.hidden[m.key]}
            aria-pressed={!plotUi.hidden[m.key]}
            onclick={() => toggle(m.key)}
            title={`${plotUi.hidden[m.key] ? 'Show' : 'Hide'} ${m.name}`}
          >
            <span class="key" style:background={`var(--series-${m.slot + 1})`}></span>
            <span class="name">{m.name}</span>
            {#if m.unit}<span class="unit">{m.unit}</span>{/if}
            <span class="val">{fmt(shown(i))}</span>
          </button>
        </li>
      {/each}
    </ul>
    <p class="readout muted" aria-live="off">
      {readoutTime ? `At ${readoutTime}` : 'Latest values. Hover the chart to read any moment.'}
    </p>

    <div class="panels">
      {#each groups as g, gi (g.unit)}
        <div class="panel">
          <div class="ptitle">{g.unit || 'value'}</div>
          <PlotChart
            {store}
            unit={g.unit}
            seriesIdx={g.idx}
            {live}
            bottom={gi === groups.length - 1}
            {metaKey}
            bind:hoverX
            height={groups.length > 1 ? 190 : 300}
          />
        </div>
      {/each}
    </div>
    {#if groups.length > 1}
      <p class="muted note">
        Series with different units get their own chart (never a second Y axis); they share one time
        axis.
      </p>
    {/if}
    {#if overflow.length}
      <p class="warn" role="status">
        Only 8 series fit the palette. Not plotted: {overflow.join(', ')}. Untick “Plot” for some
        entries in the register map.
      </p>
    {/if}
    {#if dropped > 0}
      <p class="muted note">
        The oldest {dropped.toLocaleString()} points were dropped (the plot keeps the newest 100,000).
      </p>
    {/if}

    <details class="table">
      <summary>Data table (newest 20 rows of the shown series)</summary>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              {#each visibleSeries as i (i)}<th
                  >{meta[i]!.name}{meta[i]!.unit ? ` (${meta[i]!.unit})` : ''}</th
                >{/each}
            </tr>
          </thead>
          <tbody>
            {#each tableRows as r (r.x)}
              <tr
                ><td class="mono">{fmtClock(r.x * 1000)}</td>{#each r.vals as v, k (k)}<td
                    class="mono num">{fmt(v)}</td
                  >{/each}</tr
              >
            {/each}
          </tbody>
        </table>
      </div>
    </details>
  {/if}
  <p class="hint muted">
    Drag on the chart to zoom, scroll to zoom, Shift+scroll or ◀ ▶ to pan, double-click to reset.
    Keys: ← → pan, + − zoom, 0 reset.
  </p>
</section>

<style>
  .plot {
    --grid: color-mix(in srgb, var(--text) 12%, transparent);
    --series-1: #257de0;
    --series-2: #f47230;
    --series-3: #00b894;
    --series-4: #f2a600;
    --series-5: #ee7fac;
    --series-6: #008a17;
    --series-7: #6a4ce2;
    --series-8: #ec4647;
    padding: 0.75rem 1rem 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    max-width: 72rem;
  }
  /* The dark steps of the same eight hues, validated against the dark surface. */
  @media (prefers-color-scheme: dark) {
    :global(:root:where(:not([data-theme='light']))) .plot {
      --series-1: #338ced;
      --series-2: #e76624;
      --series-3: #00a888;
      --series-4: #d28e05;
      --series-5: #e24d8b;
      --series-6: #0aac23;
      --series-7: #9887ef;
      --series-8: #eb6263;
    }
  }
  :global(:root[data-theme='dark']) .plot {
    --series-1: #338ced;
    --series-2: #e76624;
    --series-3: #00a888;
    --series-4: #d28e05;
    --series-5: #e24d8b;
    --series-6: #0aac23;
    --series-7: #9887ef;
    --series-8: #eb6263;
  }
  .title {
    display: flex;
    gap: 1rem;
    align-items: baseline;
    flex-wrap: wrap;
  }
  h2 {
    margin: 0;
  }
  .muted {
    color: var(--muted);
  }
  .status {
    font-size: 0.9em;
  }
  .filters {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .filters label {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .sep {
    width: 0.4rem;
  }
  .num {
    width: 6rem;
  }
  input[aria-invalid='true'] {
    border-color: var(--err);
  }
  .seg {
    display: inline-flex;
  }
  .seg button {
    border-radius: 0;
  }
  .seg button:first-child {
    border-radius: var(--radius) 0 0 var(--radius);
  }
  .seg button:last-child {
    border-radius: 0 var(--radius) var(--radius) 0;
    margin-left: -1px;
  }
  .seg button.on {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
  }
  .empty {
    background: var(--panel);
    border: 1px dashed var(--border);
    border-radius: var(--radius);
    padding: 0.8rem 1.2rem;
  }
  .empty p {
    margin: 0 0 0.4rem;
  }
  .empty ol {
    margin: 0;
    padding-left: 1.2rem;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  .legend {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .lg {
    display: inline-flex;
    gap: 0.45rem;
    align-items: center;
    padding: 0.2rem 0.6rem;
    border-radius: 999px;
  }
  .lg.off {
    opacity: 0.45;
  }
  .lg.off .name {
    text-decoration: line-through;
  }
  /* the line key carries the series colour; all text stays in the text inks */
  .key {
    width: 18px;
    height: 3px;
    border-radius: 2px;
  }
  .name {
    color: var(--text);
  }
  .unit {
    color: var(--muted);
    font-size: 0.85em;
  }
  .val {
    color: var(--text);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    min-width: 3.5rem;
    text-align: right;
  }
  .readout {
    margin: 0;
    min-height: 1.3em;
  }
  .panels {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.6rem 0.8rem;
  }
  .ptitle {
    font-size: 0.85em;
    color: var(--muted);
  }
  .note,
  .warn {
    margin: 0;
    font-size: 0.85em;
  }
  .warn {
    color: var(--warn);
  }
  .table summary {
    cursor: pointer;
  }
  .scroll {
    overflow: auto;
    max-height: 16rem;
    margin-top: 0.4rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  th,
  td {
    padding: 0.15rem 0.7rem;
    text-align: left;
    white-space: nowrap;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--panel-2);
  }
  .num {
    text-align: right;
  }
  .hint {
    margin: 0;
    font-size: 0.85em;
  }
</style>
