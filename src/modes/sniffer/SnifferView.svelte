<script lang="ts">
  import Tabs from '../../ui/Tabs.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { setShortcuts } from '../../app/shortcuts';
  import { onDestroy, onMount } from 'svelte';
  import { app, persistUi } from '../../app/state.svelte';
  import { getDb } from '../../store/db';
  import { liveQueryState } from '../../store/live.svelte';
  import { busLabel } from '../../transport/types';
  import { exportCaptureCsv, exportToFile } from '../../app/libraryActions';
  import { listSnifferProtocols } from './snifferProtocols';
  import VirtualList from '../../ui/VirtualList.svelte';
  import FrameInspector from './FrameInspector.svelte';
  import {
    activeProtocol,
    backToLive,
    clearTable,
    currentGapMs,
    getStore,
    setGap,
    sniff,
    startSniffing,
    stopSniffing,
    viewCapture,
  } from './sniffer.svelte';
  import { toast } from '../../ui/toasts.svelte';

  const captures = liveQueryState(
    () =>
      getDb()
        .captures.toArray()
        .then((rows) =>
          rows.map((c) => ({ id: c.id, name: c.name, frames: c.frameCount })).reverse(),
        ),
    [] as Array<{ id: string; name: string; frames: number }>,
  );
  onDestroy(captures.destroy);

  let openId = $state('');
  const connected = $derived(app.port.status === 'connected');
  const rows = $derived.by(() => {
    void sniff.version;
    return getStore().viewLength;
  });
  const selected = $derived.by(() => {
    void sniff.version;
    return sniff.selectedN === null ? undefined : getStore().getBySeq(sniff.selectedN);
  });
  const slaves = $derived.by(() => {
    void sniff.version;
    return [...getStore().slavesSeen].sort((a, b) => a - b);
  });
  const fcs = $derived.by(() => {
    void sniff.version;
    return [...getStore().fcsSeen].sort((a, b) => a - b);
  });
  const gap = $derived.by(() => {
    void app.bus.baudRate;
    return currentGapMs();
  });
  const c = $derived(sniff.counters);

  async function start() {
    const err = await startSniffing();
    if (err) toast('error', err);
  }

  function rowAt(i: number, _v: number) {
    return getStore().viewAt(i);
  }
  function select(n: number) {
    sniff.selectedN = n;
    sniff.autoscroll = false; // keep the frame you are looking at in place
  }
  const hex2 = (n: number | null) =>
    n === null ? '–' : n.toString(16).toUpperCase().padStart(2, '0');
  const fcTitle = (fc: number | null) =>
    fc === null
      ? ''
      : fnLabel(fc) +
        (fc & 0x80 && (proto.id === 'modbus-rtu' || proto.id === 'modbus-tcp')
          ? ' (exception)'
          : '');
  const proto = $derived(activeProtocol());
  const fnLabel = (fc: number) => proto.functionLabel?.(fc) ?? '';
  const protocols = listSnifferProtocols();
  const num = (e: Event) => Number((e.currentTarget as HTMLInputElement).value);

  // Keyboard shortcuts for this page (Ctrl+Enter, Alt+P, Alt+C); removed when the page closes.
  onMount(() =>
    setShortcuts({
      run: () => {
        if (!sniff.running) void start();
      },
      pause: () => void stopSniffing(),
      clear: clearTable,
    }),
  );
</script>

<section class="sniffer">
  <div class="title">
    <h2>Sniffer</h2>
    <span
      class="passive"
      title="While this page is sniffing, every transmit path in the app is disabled"
    >
      🔒 Passive: never transmits
    </span>
  </div>

  <details class="help">
    <summary>Help: timing, adapters and how frames are found</summary>
    <ul>
      <li>
        <strong>Windows + FTDI adapters:</strong> set the <em>Latency Timer</em> to
        <strong>1 ms</strong>
        (Device Manager → Ports → your COM port → Properties → Port Settings → Advanced). The default
        of 16 ms delivers bytes in bursts, so several frames arrive as one chunk and timestamps are blurred.
        The sniffer still separates merged frames by their CRC, but a 1 ms timer gives accurate gaps.
      </li>
      <li>
        A frame ends after silence longer than <code>max(min gap, 3.5 character times) + slack</code
        >. Raise the slack if one frame is being cut in two (slow or bursty adapter); lower it if
        two frames are running together.
      </li>
      <li>
        Direction is unknown on a shared bus, so requests and responses are told apart by length and
        function code, and each response is paired with the most recent matching request.
      </li>
      <li>
        Connect the adapter in parallel (A/B) with the existing master and slaves. It only listens.
      </li>
    </ul>
  </details>

  <Tabs
    label="Protocol"
    variant="chips"
    value={sniff.protocolId}
    onchange={(v) => (sniff.protocolId = v)}
    disabled={sniff.running || sniff.loading || !!sniff.viewing}
    items={protocols.map((p) => ({ value: p.id, label: p.label, title: p.description }))}
  />

  <div class="card controls">
    {#if sniff.running}
      <button type="button" onclick={() => void stopSniffing()}
        ><Icon name="stop" /> Stop and save</button
      >
      <span class="live" aria-live="polite">● Sniffing {busLabel(app.bus)}</span>
    {:else}
      <button
        type="button"
        class="primary"
        disabled={!connected || sniff.loading}
        onclick={() => void start()}
        ><Icon name="play_arrow" /> Start sniffing
      </button>
      {#if !connected}<span class="muted"
          >Connect a port, or open the “Demo: bus traffic” port.</span
        >{/if}
    {/if}
    <label class="check" title="Store every frame in the browser, in batches">
      <input type="checkbox" bind:checked={sniff.recording} disabled={sniff.running} /> Record to a capture
    </label>

    <span class="spacer"></span>
    {#if proto.usesGap}
      <label>
        Min gap
        <input
          class="ms"
          type="number"
          min="0"
          step="0.5"
          value={sniff.minGapMs}
          onchange={(e) => setGap(num(e), sniff.slackMs)}
        /> ms
      </label>
      <label>
        Slack
        <input
          class="ms"
          type="number"
          min="0"
          step="0.5"
          value={sniff.slackMs}
          onchange={(e) => setGap(sniff.minGapMs, num(e))}
        /> ms
      </label>
      <span class="muted" title="Silence that separates two frames at the current serial settings">
        frame gap {gap.toFixed(2)} ms
      </span>
    {/if}
  </div>

  {#if sniff.running && sniff.recording}
    <p class="muted rec">
      Recording: {sniff.recordedFrames.toLocaleString()} frames saved in batches.
    </p>
  {/if}
  {#if sniff.error}<p class="err" role="alert">{sniff.error}</p>{/if}
  {#if sniff.lastCapture && !sniff.running}
    <div class="card saved">
      Saved <strong>{sniff.lastCapture.name}</strong> ({sniff.lastCapture.frames.toLocaleString()} frames).
      <button
        type="button"
        onclick={() =>
          void exportToFile(
            { captures: [sniff.lastCapture!.id] },
            `capture "${sniff.lastCapture!.name}"`,
          )}><Icon name="download" /> Export JSON</button
      >
      <button type="button" onclick={() => void exportCaptureCsv(sniff.lastCapture!.id)}
        ><Icon name="download" /> Export CSV</button
      >
      <button type="button" onclick={() => ((app.mode = 'library'), persistUi())}
        ><Icon name="folder_open" /> Open Library</button
      >
    </div>
  {/if}

  <div class="card counters" aria-label="Live counters">
    <div>
      <dt>Frames</dt>
      <dd>{c.frames.toLocaleString()}</dd>
    </div>
    <div>
      <dt>Bytes</dt>
      <dd>{c.bytes.toLocaleString()}</dd>
    </div>
    <div>
      <dt>Requests</dt>
      <dd>{c.requests.toLocaleString()}</dd>
    </div>
    <div>
      <dt>Responses</dt>
      <dd>{c.responses.toLocaleString()}</dd>
    </div>
    <div>
      <dt>Exceptions</dt>
      <dd class:warn={c.exceptions > 0}>{c.exceptions.toLocaleString()}</dd>
    </div>
    <div>
      <dt>CRC errors</dt>
      <dd class:bad={c.crcBad > 0}>{c.crcBad.toLocaleString()}</dd>
    </div>
    <div>
      <dt>Unmatched</dt>
      <dd class:warn={c.orphans > 0}>{c.orphans.toLocaleString()}</dd>
    </div>
    <div>
      <dt>Split from merged</dt>
      <dd>{c.split.toLocaleString()}</dd>
    </div>
  </div>

  <div class="viewbar">
    {#if sniff.viewing}
      <span class="banner">
        Viewing capture <strong>{sniff.viewing.name}</strong>{sniff.viewing.truncated
          ? ' (newest 200,000 frames)'
          : ''}
        <button type="button" onclick={backToLive}><Icon name="undo" /> Back to live</button>
      </span>
    {:else}
      <label>
        Open a saved capture
        <select bind:value={openId} disabled={sniff.running || sniff.loading}>
          <option value="">(choose)</option>
          {#each captures.value as cp (cp.id)}<option value={cp.id}
              >{cp.name} ({cp.frames.toLocaleString()})</option
            >{/each}
        </select>
      </label>
      <button
        type="button"
        disabled={!openId || sniff.running || sniff.loading}
        onclick={() => void viewCapture(openId)}
      >
        {sniff.loading ? 'Loading…' : 'View'}
      </button>
    {/if}
  </div>

  <div class="filters">
    <label>
      {proto.columns.address}
      <select
        value={sniff.filter.slave ?? ''}
        onchange={(e) =>
          (sniff.filter.slave =
            e.currentTarget.value === '' ? null : Number(e.currentTarget.value))}
      >
        <option value="">All</option>
        {#each slaves as s (s)}<option value={s}>{s}</option>{/each}
      </select>
    </label>
    <label>
      {proto.columns.function}
      <select
        value={sniff.filter.fc ?? ''}
        onchange={(e) =>
          (sniff.filter.fc = e.currentTarget.value === '' ? null : Number(e.currentTarget.value))}
      >
        <option value="">All</option>
        {#each fcs as f (f)}<option value={f}>{hex2(f)} {fnLabel(f)}</option>{/each}
      </select>
    </label>
    <label>
      CRC
      <select bind:value={sniff.filter.crc}>
        <option value="all">All</option>
        <option value="ok">OK</option>
        <option value="bad">Bad</option>
      </select>
    </label>
    <input
      class="search"
      type="search"
      placeholder="Search bytes or text…"
      aria-label="Search frames"
      bind:value={sniff.filter.text}
    />
    <label class="check"
      ><input type="checkbox" bind:checked={sniff.autoscroll} /> Follow newest</label
    >
    <button type="button" onclick={clearTable} disabled={!!sniff.viewing}
      ><Icon name="delete_sweep" /> Clear table</button
    >
    <span class="muted count">{rows.toLocaleString()} shown</span>
  </div>

  <div class="card tablecard">
    <div class="thead" role="row">
      <span class="r">#</span><span class="r">Time (s)</span><span class="r">Δt (ms)</span><span
        class="r">{proto.columns.address}</span
      ><span>{proto.columns.function}</span><span>Kind</span><span class="r">Len</span><span
        >CRC</span
      ><span>Summary</span>
    </div>
    <div class="tbody mono">
      <VirtualList
        count={rows}
        rowHeight={24}
        bind:autoscroll={sniff.autoscroll}
        label="Sniffed frames"
      >
        {#snippet row(i)}
          {@const f = rowAt(i, sniff.version)}
          {#if f}
            <button
              type="button"
              class="trow {f.kind}"
              class:sel={sniff.selectedN === f.n}
              class:badcrc={!f.crcOk}
              onclick={() => select(f.n)}
              aria-label={`Frame ${f.n}: ${f.summary}`}
            >
              <span class="r">{f.n}</span>
              <span class="r">{(f.t / 1000).toFixed(3)}</span>
              <span class="r">{f.dt === null ? '' : f.dt.toFixed(1)}</span>
              <span class="r">{f.slave ?? '–'}</span>
              <span title={fcTitle(f.fc)}>{hex2(f.fc)}</span>
              <span class="k"
                >{f.kind}{f.pairN !== null ? ` ↩${f.pairN}` : ''}{f.orphan ? ' ?' : ''}</span
              >
              <span class="r">{f.len}</span>
              <span class:badtxt={!f.crcOk}>{f.crcOk ? 'ok' : 'BAD'}</span>
              <span class="sum" title={f.summary}>{f.summary}</span>
            </button>
          {/if}
        {/snippet}
      </VirtualList>
    </div>
  </div>

  {#if selected}
    <FrameInspector frame={selected} />
  {:else if sniff.selectedN !== null}
    <p class="muted">
      Frame #{sniff.selectedN} is no longer in the table (the newest 50,000 frames are kept; the capture
      has them all).
    </p>
  {:else}
    <p class="muted">Click a frame to inspect its bytes and decoded fields.</p>
  {/if}
</section>

<style>
  .sniffer {
    padding: 0.75rem 1rem 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.7rem;
    max-width: 72rem;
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
  .passive {
    color: var(--ok);
    font-size: 0.9em;
  }
  .help {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.4rem 0.9rem;
  }
  .help summary {
    cursor: pointer;
    font-weight: 600;
  }
  .help ul {
    margin: 0.5rem 0;
    padding-left: 1.2rem;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.6rem 0.9rem;
  }
  .controls,
  .filters,
  .viewbar,
  .saved {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .controls label,
  .filters label,
  .viewbar label {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .ms {
    width: 4.5rem;
  }
  .spacer {
    flex: 1;
  }
  .live {
    color: var(--ok);
  }
  .muted {
    color: var(--muted);
  }
  .rec,
  .err {
    margin: 0;
  }
  .err {
    color: var(--err);
  }
  .banner {
    background: var(--warn-bg);
    color: var(--warn);
    padding: 0.3rem 0.7rem;
    border-radius: var(--radius);
  }
  .search {
    flex: 1;
    min-width: 12rem;
  }
  .count {
    margin-left: auto;
  }
  .counters {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
    gap: 0.4rem 1rem;
  }
  .counters dt {
    color: var(--muted);
    font-size: 0.8em;
  }
  .counters dd {
    margin: 0;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .counters dd.bad {
    color: var(--err);
  }
  .counters dd.warn {
    color: var(--warn);
  }
  .tablecard {
    padding: 0;
    overflow: hidden;
  }
  .thead,
  .trow {
    display: grid;
    grid-template-columns: 4.5rem 5.5rem 5rem 3.5rem 3rem 8.5rem 3rem 3rem minmax(10rem, 1fr);
    gap: 0.6rem;
    padding: 0 0.7rem;
    align-items: center;
    text-align: left;
  }
  .thead {
    background: var(--panel-2);
    font-weight: 600;
    font-size: 0.85em;
    height: 1.9rem;
    border-bottom: 1px solid var(--border);
  }
  .r {
    text-align: right;
  }
  .tbody {
    height: min(24rem, 50vh);
    font-size: 13px;
  }
  .trow {
    width: 100%;
    height: 24px;
    border: 0;
    border-radius: 0;
    background: transparent;
    padding-top: 0;
    padding-bottom: 0;
    font: inherit;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  }
  .trow > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .trow.request .k {
    color: var(--tx);
  }
  .trow.response .k {
    color: var(--rx);
  }
  .trow.exception {
    background: color-mix(in srgb, var(--warn) 12%, transparent);
  }
  .trow.exception .k {
    color: var(--warn);
  }
  .trow.badcrc {
    background: color-mix(in srgb, var(--err) 12%, transparent);
  }
  .trow.sel {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .badtxt {
    color: var(--err);
    font-weight: 700;
  }
  .sum {
    color: var(--muted);
  }
</style>
