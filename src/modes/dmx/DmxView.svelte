<script lang="ts">
  import Tabs from '../../ui/Tabs.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { setShortcuts } from '../../app/shortcuts';
  import { onMount } from 'svelte';
  import { app } from '../../app/state.svelte';
  import { DMX_CHANNELS } from '../../protocols/dmx';
  import { toast } from '../../ui/toasts.svelte';
  import DmxMonitor from './DmxMonitor.svelte';
  import DmxShow from './DmxShow.svelte';
  import {
    applyDmxBus,
    applySettings,
    busOk,
    dmx,
    maxHz,
    ramp,
    setChannel,
    setRange,
    startDmx,
    stopDmx,
    values,
  } from './dmx.svelte';

  const PAGE = 32;
  const PAGES = DMX_CHANNELS / PAGE;
  const connected = $derived(app.port.status === 'connected');
  const locked = $derived(app.port.readOnlyBy !== null);
  const bus = $derived(busOk()); // reads the reactive bus settings
  const channels = $derived(Array.from({ length: PAGE }, (_, i) => dmx.page * PAGE + i + 1));

  let overview: HTMLCanvasElement | undefined = $state();
  let from = $state(1);
  let to = $state(32);
  let level = $state(255);

  const valueOf = (ch: number, _v: number) => values[ch - 1] ?? 0;
  const pageHasValue = (p: number, _v: number) =>
    values.subarray(p * PAGE, (p + 1) * PAGE).some((x) => x > 0);

  function start() {
    const err = startDmx();
    if (err) toast('error', err);
  }

  function setup() {
    applySettings();
  }

  // 512 channels as a 32 × 16 grid of grey squares: a whole-universe overview
  $effect(() => {
    void dmx.version;
    const c = overview;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const cs = getComputedStyle(c);
    const cell = 10;
    ctx.clearRect(0, 0, c.width, c.height);
    for (let i = 0; i < DMX_CHANNELS; i++) {
      const x = (i % 32) * cell;
      const y = Math.floor(i / 32) * cell;
      const v = values[i]!;
      ctx.fillStyle = cs.getPropertyValue('--panel-2').trim() || '#eee';
      ctx.fillRect(x, y, cell - 1, cell - 1);
      if (v > 0) {
        ctx.fillStyle = `rgba(37, 125, 224, ${0.2 + (v / 255) * 0.8})`;
        ctx.fillRect(x, y, cell - 1, cell - 1);
      }
    }
    ctx.strokeStyle = cs.getPropertyValue('--text').trim() || '#000';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, dmx.page * cell + 1, 32 * cell - 3, cell - 3);
  });

  function onOverviewClick(e: MouseEvent) {
    const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    const row = Math.floor(((e.clientY - r.top) / r.height) * PAGES);
    dmx.page = Math.max(0, Math.min(PAGES - 1, row));
  }

  // Keyboard shortcuts for this page (Ctrl+Enter, Alt+P, Alt+C); removed when the page closes.
  onMount(() =>
    setShortcuts({
      run: () => {
        if (!dmx.running) start();
      },
      pause: () => void stopDmx(),
    }),
  );
</script>

<section class="dmx">
  <div class="title">
    <h2>DMX512 sender</h2>
    <span class="exp" title="Adapter support varies">Experimental</span>
  </div>

  <p class="note">
    Transmit-only. A DMX packet needs a BREAK, which is made by holding the serial line low through
    the port's control signals. <strong>Many USB-RS485 adapters and drivers can't do this</strong>
    (or time it poorly), so there is a second method, <em>baud-rate trick</em>, that sends a 0x00 at
    a lower baud rate and reopens the port every packet (slower, at most 20 Hz). If your fixtures
    stay dark, try the other BREAK method before suspecting the sliders. You need 250000 baud, 8
    data bits, no parity, 2 stop bits.
  </p>

  {#if !bus}
    <div class="warn" role="status">
      <span>
        Serial settings are {app.bus.baudRate}
        {app.bus.dataBits}{app.bus.parity[0]!.toUpperCase()}{app.bus.stopBits}, not DMX.
        {#if connected}Disconnect, apply the DMX settings and reconnect.{/if}
      </span>
      <button type="button" disabled={connected} onclick={() => applyDmxBus()}
        ><Icon name="tune" /> Use DMX settings (250000 8N2)</button
      >
    </div>
  {/if}

  <div class="card controls">
    {#if dmx.running}
      <button type="button" onclick={() => void stopDmx()}><Icon name="stop" /> Stop</button>
      <span class="live" aria-live="polite">● Sending · {dmx.packets.toLocaleString()} packets</span
      >
    {:else}
      <button type="button" class="primary" disabled={!connected || !bus || locked} onclick={start}
        ><Icon name="play_arrow" /> Start sending</button
      >
      {#if !connected}<span class="muted">Connect a port first.</span>{:else if locked}<span
          class="err">Transmit is disabled: {app.port.readOnlyBy} is active.</span
        >{/if}
    {/if}
    <span class="spacer"></span>
    <label>
      Slots
      <input class="n" type="number" min="1" max="512" bind:value={dmx.slots} onchange={setup} />
    </label>
    <label>
      Rate
      <input
        class="n"
        type="number"
        min="1"
        max="44"
        step="1"
        bind:value={dmx.hz}
        onchange={setup}
      /> Hz
    </label>
    <Tabs
      label="BREAK method"
      variant="chips"
      value={dmx.breakMethod}
      onchange={(v) => {
        dmx.breakMethod = v;
        setup();
      }}
      items={[
        {
          value: 'signal',
          label: 'BREAK: control signal',
          title: "Hold the line low with the port's BREAK control",
        },
        {
          value: 'baud',
          label: 'BREAK: baud-rate trick',
          title:
            'Send a 0x00 at a lower baud rate, for adapters that cannot do the first. Slower: at most 20 Hz',
        },
      ]}
    />
    <label>
      BREAK
      <input
        class="n"
        type="number"
        min="0.1"
        max="10"
        step="0.1"
        bind:value={dmx.breakMs}
        onchange={setup}
      /> ms
    </label>
    <span class="muted" title="The line can carry this many packets a second for this many slots">
      max {maxHz().toFixed(0)} Hz{dmx.hz > maxHz() ? ` (limited from ${dmx.hz})` : ''}
    </span>
  </div>
  {#if dmx.error}<p class="err" role="alert">Stopped: {dmx.error}</p>{/if}

  <div class="card tools">
    <div class="bigbtns">
      <button type="button" onclick={() => setRange(1, DMX_CHANNELS, 0)}
        ><Icon name="dark_mode" /> Blackout</button
      >
      <button type="button" onclick={() => setRange(1, DMX_CHANNELS, 255)}
        ><Icon name="light_mode" /> All full</button
      >
      <button type="button" onclick={() => setRange(dmx.page * PAGE + 1, (dmx.page + 1) * PAGE, 0)}
        >Page → 0</button
      >
      <button
        type="button"
        onclick={() => setRange(dmx.page * PAGE + 1, (dmx.page + 1) * PAGE, 255)}>Page → 255</button
      >
      <button type="button" onclick={() => ramp(dmx.page * PAGE + 1, (dmx.page + 1) * PAGE)}
        ><Icon name="show_chart" /> Page ramp</button
      >
    </div>
    <div class="range">
      Set channels
      <input
        class="n"
        type="number"
        min="1"
        max="512"
        bind:value={from}
        aria-label="From channel"
      />
      to
      <input class="n" type="number" min="1" max="512" bind:value={to} aria-label="To channel" />
      =
      <input class="n" type="number" min="0" max="255" bind:value={level} aria-label="Value" />
      <button type="button" onclick={() => setRange(from, to, level)}
        ><Icon name="check_circle" /> Apply</button
      >
    </div>
  </div>

  <div class="card">
    <div class="pagebar" role="tablist" aria-label="Channel pages">
      {#each Array.from({ length: PAGES }, (_, i) => i) as p (p)}
        <button
          type="button"
          role="tab"
          aria-selected={dmx.page === p}
          class:active={dmx.page === p}
          class:used={pageHasValue(p, dmx.version)}
          onclick={() => (dmx.page = p)}
          title={`Channels ${p * PAGE + 1}–${(p + 1) * PAGE}`}
          >{p * PAGE + 1}–{(p + 1) * PAGE}</button
        >
      {/each}
    </div>

    <div
      class="grid"
      role="group"
      aria-label={`Channels ${dmx.page * PAGE + 1} to ${(dmx.page + 1) * PAGE}`}
    >
      {#each channels as ch (ch)}
        {@const v = valueOf(ch, dmx.version)}
        <div class="ch" class:beyond={ch > dmx.slots}>
          <span class="val mono">{v}</span>
          <input
            class="slider"
            type="range"
            min="0"
            max="255"
            value={v}
            aria-label={`Channel ${ch}`}
            oninput={(e) => setChannel(ch, Number(e.currentTarget.value))}
          />
          <span class="num mono">{ch}</span>
        </div>
      {/each}
    </div>
    {#if dmx.page * PAGE >= dmx.slots}
      <p class="muted small">These channels are beyond the {dmx.slots} slots being sent.</p>
    {/if}
  </div>

  <div class="card overview">
    <canvas
      bind:this={overview}
      width="320"
      height="160"
      onclick={onOverviewClick}
      aria-label="Overview of all 512 channels (click a row to jump to its page)"
    ></canvas>
    <p class="muted small">
      All 512 channels, 32 per row: brighter = higher value. Click a row to open its page.
    </p>
  </div>

  <DmxShow />
  <DmxMonitor />
</section>

<style>
  .dmx {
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
  }
  h2 {
    margin: 0;
  }
  .exp {
    background: var(--warn-bg);
    color: var(--warn);
    border-radius: 999px;
    padding: 0.05rem 0.7rem;
    font-size: 0.85em;
    font-weight: 600;
  }
  .note {
    margin: 0;
    color: var(--muted);
  }
  .note strong {
    color: var(--text);
  }
  .warn {
    display: flex;
    gap: 0.8rem;
    align-items: center;
    flex-wrap: wrap;
    background: var(--warn-bg);
    color: var(--warn);
    padding: 0.5rem 0.8rem;
    border-radius: var(--radius);
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.6rem 0.9rem;
  }
  .controls,
  .tools,
  .bigbtns,
  .range {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .tools {
    justify-content: space-between;
  }
  .spacer {
    flex: 1;
  }
  .controls label {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .n {
    width: 4.6rem;
  }
  .live {
    color: var(--ok);
  }
  .muted {
    color: var(--muted);
  }
  .small {
    font-size: 0.85em;
    margin: 0.4rem 0 0;
  }
  .err {
    color: var(--err);
    margin: 0;
  }
  .pagebar {
    display: flex;
    gap: 0.25rem;
    flex-wrap: wrap;
    margin-bottom: 0.6rem;
  }
  .pagebar button {
    padding: 0.15rem 0.5rem;
    font-size: 0.85em;
  }
  .pagebar button.used {
    border-color: color-mix(in srgb, var(--accent) 60%, var(--border));
  }
  .pagebar button.active {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(32, minmax(1.6rem, 1fr));
    gap: 2px;
    overflow-x: auto;
  }
  .ch {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.2rem;
    min-width: 1.6rem;
  }
  .ch.beyond {
    opacity: 0.4;
  }
  .slider {
    writing-mode: vertical-lr;
    direction: rtl;
    height: 9rem;
    width: 1.2rem;
    padding: 0;
    accent-color: var(--accent);
  }
  .val {
    font-size: 0.72em;
    color: var(--text);
  }
  .num {
    font-size: 0.7em;
    color: var(--muted);
  }
  .overview canvas {
    width: 320px;
    height: 160px;
    cursor: pointer;
    border: 1px solid var(--border);
    border-radius: 3px;
  }
</style>
