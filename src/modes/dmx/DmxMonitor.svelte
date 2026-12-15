<script lang="ts">
  import Icon from '../../ui/Icon.svelte';
  import { app } from '../../app/state.svelte';
  import { DMX_CHANNELS } from '../../protocols/dmx';
  import { toast } from '../../ui/toasts.svelte';
  import {
    busOk,
    dmx,
    lastPacket,
    monitor,
    saveScene,
    startMonitor,
    stopMonitor,
    useReceivedAsOutput,
  } from './dmx.svelte';

  const connected = $derived(app.port.status === 'connected');
  const ok = $derived(busOk());
  let canvas: HTMLCanvasElement | undefined = $state();

  function start() {
    const err = startMonitor();
    if (err) toast('error', err);
  }

  // The last packet as 512 thin bars
  $effect(() => {
    void monitor.version;
    const c = canvas;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const cs = getComputedStyle(c);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = cs.getPropertyValue('--accent').trim() || '#257de0';
    // as many bars as the packet had slots (a 24-slot packet is not squeezed into 512 columns)
    const n = Math.max(1, Math.min(DMX_CHANNELS, monitor.stats?.lastSlots || DMX_CHANNELS));
    const w = c.width / n;
    for (let i = 0; i < n; i++) {
      const h = (lastPacket[i]! / 255) * (c.height - 2);
      if (h > 0) ctx.fillRect(i * w, c.height - h, Math.max(1, w - 0.4), h);
    }
  });

  const stats = $derived(monitor.stats);
  const noBreaks = $derived(
    monitor.running && !!stats && stats.breaks === 0 && stats.orphanBytes > 0,
  );
</script>

<div class="card monitor">
  <div class="head">
    <h3>Receive monitor</h3>
    <span class="exp">Adapter-dependent</span>
  </div>
  <p class="muted small">
    Listens to a DMX line and shows the last packet. Packets are cut at the BREAK that Web Serial
    reports; an adapter or driver that does not report it shows bytes but no packets.
  </p>
  <div class="row">
    {#if monitor.running}
      <button type="button" onclick={stopMonitor}><Icon name="stop" /> Stop monitor</button>
      <span class="live" aria-live="polite">● Listening</span>
    {:else}
      <button
        type="button"
        class="primary"
        disabled={!connected || !ok || dmx.running}
        onclick={start}><Icon name="play_arrow" /> Start monitor</button
      >
      {#if !connected}<span class="muted">Connect a port first.</span>
      {:else if !ok}<span class="muted">Needs the DMX settings (250000 8N2).</span>
      {:else if dmx.running}<span class="muted">Stop sending first.</span>{/if}
    {/if}
  </div>

  {#if stats}
    <dl class="stats">
      <div>
        <dt>Packets</dt>
        <dd>{stats.packets.toLocaleString()}</dd>
      </div>
      <div>
        <dt>Rate</dt>
        <dd>{stats.rateHz === null ? '–' : stats.rateHz.toFixed(1) + ' Hz'}</dd>
      </div>
      <div>
        <dt>Slots</dt>
        <dd>{stats.lastSlots}</dd>
      </div>
      <div>
        <dt>Start code</dt>
        <dd>
          {stats.lastStartCode === null
            ? '–'
            : '0x' + stats.lastStartCode.toString(16).toUpperCase().padStart(2, '0')}
        </dd>
      </div>
      <div>
        <dt>BREAKs seen</dt>
        <dd>{stats.breaks.toLocaleString()}</dd>
      </div>
    </dl>
    {#if noBreaks}
      <p class="warn" role="status">
        Bytes are arriving but no BREAK was reported, so packets cannot be told apart. This adapter
        or driver does not report BREAKs; use a different adapter or watch the Terminal.
      </p>
    {/if}
    {#if stats.nonZeroStart > 0}
      <p class="muted small">
        {stats.nonZeroStart} packet{stats.nonZeroStart === 1 ? '' : 's'} had a start code other than 0x00
        (not level data: RDM, text, or a manufacturer code).
      </p>
    {/if}
  {/if}

  <canvas
    bind:this={canvas}
    width="512"
    height="80"
    aria-label="Levels of the last received packet, one bar per slot"
  ></canvas>
  <div class="row">
    <button type="button" disabled={!stats?.packets} onclick={useReceivedAsOutput}
      ><Icon name="content_copy" /> Copy to output</button
    >
    <button
      type="button"
      disabled={!stats?.packets}
      onclick={() => {
        useReceivedAsOutput();
        saveScene('Received');
        toast('info', 'Saved as the scene “Received”');
      }}><Icon name="bookmark_add" /> Save as scene</button
    >
  </div>
</div>

<style>
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.6rem 0.9rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .head {
    display: flex;
    gap: 0.8rem;
    align-items: baseline;
  }
  h3 {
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
  .row {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .live {
    color: var(--ok);
  }
  .stats {
    display: flex;
    gap: 1.4rem;
    flex-wrap: wrap;
    margin: 0;
  }
  .stats div {
    display: flex;
    flex-direction: column;
  }
  dt {
    color: var(--muted);
    font-size: 0.8em;
  }
  dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }
  .warn {
    margin: 0;
    background: var(--warn-bg);
    color: var(--warn);
    padding: 0.4rem 0.7rem;
    border-radius: var(--radius);
  }
  canvas {
    width: 100%;
    max-width: 512px;
    height: 80px;
    background: var(--panel-2);
    border-radius: 4px;
  }
  .small {
    font-size: 0.85em;
    margin: 0;
  }
</style>
