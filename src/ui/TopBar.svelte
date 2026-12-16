<script lang="ts">
  import { app, cycleTheme } from '../app/state.svelte';
  import { shortcutsUi } from '../app/shortcutsUi.svelte';
  import { busLabel } from '../transport/types';
  import { connectDemo, connectSerial, disconnect, reconnectLast } from '../app/connection';
  import type { MockMode } from '../transport/mock';
  import PortSettings from './PortSettings.svelte';
  import NetworkConnect from './NetworkConnect.svelte';
  import Icon from './Icon.svelte';
  import { paletteUi } from '../app/palette.svelte';

  let demoMode = $state<MockMode>('modbus');

  const statusText = $derived(
    {
      disconnected: 'Disconnected',
      connecting: 'Connecting…',
      connected: `Connected${app.port.label ? ' · ' + app.port.label : ''}`,
      error: `Error${app.port.error ? ': ' + app.port.error : ''}`,
    }[app.port.status],
  );
  const connected = $derived(app.port.status === 'connected');
  const busy = $derived(app.port.status === 'connecting');
</script>

<header class="topbar">
  <div class="brand">
    <img src="./favicon.svg" alt="" width="22" height="22" />
    <span>RS485 Toolkit</span>
  </div>

  <div class="port">
    {#if connected}
      <button onclick={() => void disconnect()}><Icon name="link_off" /> Disconnect</button>
    {:else}
      <button
        class="primary"
        disabled={!app.support.supported || busy}
        title={app.support.supported ? 'Select a serial port' : (app.support.reason ?? '')}
        onclick={() => void connectSerial()}
      >
        <Icon name="usb" /> Connect
      </button>
      <NetworkConnect />
      {#if app.port.remembered}
        <button
          disabled={busy}
          onclick={() => void reconnectLast()}
          title="Reopen the last used port"
        >
          <Icon name="refresh" /> Reconnect {app.port.remembered}
        </button>
      {/if}
      <span class="demo">
        <select bind:value={demoMode} aria-label="Demo port type" disabled={busy}>
          <option value="modbus">Demo: Modbus slave</option>
          <option value="modbus-ascii">Demo: Modbus ASCII slave</option>
          <option value="modbus-tcp">Demo: Modbus TCP slave (network)</option>
          <option value="dnp3">Demo: DNP3 outstation</option>
          <option value="dnp3-master">Demo: a DNP3 master polling you (Outstation)</option>
          <option value="bacnet">Demo: BACnet MS/TP node</option>
          <option value="bacnet-ip">Demo: BACnet/IP devices (network)</option>
          <option value="profibus">Demo: PROFIBUS DP slave</option>
          <option value="dmx">Demo: DMX512 source (Monitor)</option>
          <option value="master">Demo: a master polling you (Simulator)</option>
          <option value="loopback">Demo: loopback</option>
          <option value="bus">Demo: bus traffic (Sniffer)</option>
        </select>
        <button disabled={busy} onclick={() => void connectDemo(demoMode)}
          ><Icon name="science" /> Open demo</button
        >
      </span>
    {/if}
    <span class="status {app.port.status}" aria-live="polite">
      <span class="dot"></span>{statusText}
    </span>
  </div>

  {#if app.port.kind !== 'ws'}
    <PortSettings disabled={connected} />
  {/if}
  <span class="tools">
    <button
      type="button"
      class="palette"
      onclick={() => (paletteUi.open = true)}
      title="Command palette (Ctrl/⌘ + K)"
      aria-label="Open the command palette"
    >
      <Icon name="search" /> <kbd>Ctrl K</kbd>
    </button>
    <button
      type="button"
      class="icon"
      onclick={cycleTheme}
      title="Theme: {app.theme === 'system' ? 'follow the system' : app.theme}. Click to change."
      aria-label="Theme: {app.theme === 'system' ? 'automatic' : app.theme}. Click to change."
    >
      <Icon
        name={app.theme === 'system'
          ? 'contrast'
          : app.theme === 'light'
            ? 'light_mode'
            : 'dark_mode'}
      />
      {app.theme === 'system' ? 'Auto' : app.theme === 'light' ? 'Light' : 'Dark'}
    </button>
    <button
      type="button"
      class="icon"
      onclick={() => (shortcutsUi.open = true)}
      title="Keyboard shortcuts (?)"
      aria-label="Keyboard shortcuts"><Icon name="keyboard" /></button
    >
    {#if app.port.kind !== 'ws'}
      <span class="bus-label mono" title="Current bus settings">{busLabel(app.bus)}</span>
    {/if}
  </span>
</header>

<style>
  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 1rem;
    padding: 0.5rem 1rem;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-weight: 600;
  }
  .port {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    flex-wrap: wrap;
  }
  .demo {
    display: inline-flex;
    gap: 0.3rem;
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    color: var(--muted);
  }
  .dot {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 50%;
    background: var(--muted);
  }
  .connected .dot {
    background: var(--ok);
  }
  .connecting .dot {
    background: var(--warn);
  }
  .error .dot {
    background: var(--err);
  }
  .error {
    color: var(--err);
  }
  .tools {
    margin-left: auto;
    display: inline-flex;
    gap: 0.5rem;
    align-items: center;
  }
  .icon {
    padding: 0.2rem 0.5rem;
    line-height: 1;
  }
  .bus-label {
    color: var(--muted);
  }
  .palette kbd {
    font-family: var(--mono);
    font-size: 0.75em;
    color: var(--muted);
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 0 0.3rem;
  }
  @media (max-width: 900px) {
    .palette kbd {
      display: none;
    }
  }
</style>
