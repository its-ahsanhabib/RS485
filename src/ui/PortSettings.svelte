<script lang="ts">
  import { app, persistUi } from '../app/state.svelte';
  import {
    BAUD_PRESETS,
    MAX_BAUD,
    MIN_BAUD,
    type DataBits,
    type Parity,
    type StopBits,
  } from '../transport/types';

  let { disabled = false }: { disabled?: boolean } = $props();

  /** The user picked "Custom…" (also true whenever the baud rate isn't a preset, e.g. set by another page). */
  let pickedCustom = $state(false);
  const custom = $derived(pickedCustom || !BAUD_PRESETS.includes(app.bus.baudRate));

  function onBaudSelect(e: Event) {
    const v = (e.currentTarget as HTMLSelectElement).value;
    if (v === 'custom') {
      pickedCustom = true;
      return;
    }
    pickedCustom = false;
    app.bus.baudRate = Number(v);
    persistUi();
  }

  function onCustomBaud(e: Event) {
    const n = Number((e.currentTarget as HTMLInputElement).value);
    if (Number.isInteger(n) && n >= MIN_BAUD && n <= MAX_BAUD) {
      app.bus.baudRate = n;
      persistUi();
    }
  }
</script>

<fieldset class="port-settings" {disabled}>
  <label>
    <span>Baud</span>
    <select value={custom ? 'custom' : String(app.bus.baudRate)} onchange={onBaudSelect}>
      {#each BAUD_PRESETS as b (b)}
        <option value={String(b)}>{b}</option>
      {/each}
      <option value="custom">Custom…</option>
    </select>
  </label>
  {#if custom}
    <input
      class="custom"
      type="number"
      min={MIN_BAUD}
      max={MAX_BAUD}
      value={app.bus.baudRate}
      onchange={onCustomBaud}
      aria-label="Custom baud rate"
    />
  {/if}
  <label>
    <span>Data</span>
    <select
      value={String(app.bus.dataBits)}
      onchange={(e) => {
        app.bus.dataBits = Number(e.currentTarget.value) as DataBits;
        persistUi();
      }}
    >
      <option value="8">8</option>
      <option value="7">7</option>
    </select>
  </label>
  <label>
    <span>Parity</span>
    <select
      value={app.bus.parity}
      onchange={(e) => {
        app.bus.parity = e.currentTarget.value as Parity;
        persistUi();
      }}
    >
      <option value="none">None</option>
      <option value="even">Even</option>
      <option value="odd">Odd</option>
    </select>
  </label>
  <label>
    <span>Stop</span>
    <select
      value={String(app.bus.stopBits)}
      onchange={(e) => {
        app.bus.stopBits = Number(e.currentTarget.value) as StopBits;
        persistUi();
      }}
    >
      <option value="1">1</option>
      <option value="2">2</option>
    </select>
  </label>
</fieldset>

<style>
  .port-settings {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    border: 0;
    padding: 0;
    margin: 0;
  }
  label {
    display: flex;
    gap: 0.3rem;
    align-items: center;
  }
  label span {
    color: var(--muted);
    font-size: 0.85em;
  }
  .custom {
    width: 7rem;
  }
</style>
