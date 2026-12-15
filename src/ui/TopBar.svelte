<script lang="ts">
  import { app } from '../app/state.svelte';
  import { busLabel } from '../transport/types';
  import PortSettings from './PortSettings.svelte';

  const statusText = $derived(
    {
      disconnected: 'Disconnected',
      connecting: 'Connecting…',
      connected: `Connected${app.port.label ? ' · ' + app.port.label : ''}`,
      error: `Error${app.port.error ? ': ' + app.port.error : ''}`,
    }[app.port.status],
  );
  const connected = $derived(app.port.status === 'connected');
</script>

<header class="topbar">
  <div class="brand">
    <img src="./favicon.svg" alt="" width="22" height="22" />
    <span>RS485 Toolkit</span>
  </div>

  <div class="port">
    <!-- Transport is wired up in phase 1 (src/transport/serial.ts). -->
    <button
      class:primary={!connected}
      disabled={!app.support.supported || app.port.status === 'connecting'}
      title={app.support.supported ? 'Select a serial port' : (app.support.reason ?? '')}
    >
      {connected ? 'Disconnect' : 'Connect'}
    </button>
    <span class="status {app.port.status}" aria-live="polite">
      <span class="dot"></span>{statusText}
    </span>
  </div>

  <PortSettings disabled={connected} />
  <span class="bus-label mono" title="Current bus settings">{busLabel(app.bus)}</span>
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
  .bus-label {
    margin-left: auto;
    color: var(--muted);
  }
</style>
