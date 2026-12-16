<script lang="ts">
  import { app } from '../app/state.svelte';
  import { connectNetwork } from '../app/connection';
  import { DEFAULT_BRIDGE_URL, bridgeUrlProblem } from '../transport/webSocket';
  import Icon from './Icon.svelte';

  const KEY = 'rs485kit.bridge.v1';
  function loadUrl(): string {
    try {
      return (
        (typeof localStorage !== 'undefined' && localStorage.getItem(KEY)) || DEFAULT_BRIDGE_URL
      );
    } catch {
      return DEFAULT_BRIDGE_URL;
    }
  }

  const MODE_KEY = 'rs485kit.bridge.mode.v1';
  type Speaks = 'modbus-tcp' | 'bacnet-ip' | 'raw';
  function loadSpeaks(): Speaks {
    try {
      const v = typeof localStorage === 'undefined' ? null : localStorage.getItem(MODE_KEY);
      return v === 'raw' || v === 'bacnet-ip' ? v : 'modbus-tcp';
    } catch {
      return 'modbus-tcp';
    }
  }

  let open = $state(false);
  let speaks = $state<Speaks>(loadSpeaks());
  let url = $state(loadUrl());
  const problem = $derived(bridgeUrlProblem(url));
  const busy = $derived(app.port.status === 'connecting');

  async function go() {
    if (problem) return;
    try {
      localStorage.setItem(KEY, url.trim());
      localStorage.setItem(MODE_KEY, speaks);
    } catch {
      /* storage may be blocked; the link still works */
    }
    if (
      await connectNetwork(url, {
        modbusTcp: speaks === 'modbus-tcp',
        bacnetIp: speaks === 'bacnet-ip',
      })
    )
      open = false;
  }
</script>

<span class="net">
  <button
    type="button"
    aria-expanded={open}
    disabled={busy}
    onclick={() => (open = !open)}
    title="Connect over the network through the local bridge (Modbus TCP, serial servers)"
  >
    <Icon name="lan" /> Network
  </button>
  {#if open}
    <form
      class="panel"
      onsubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <label>
        <span>Bridge address</span>
        <input
          bind:value={url}
          aria-label="Bridge address"
          spellcheck="false"
          autocomplete="off"
          class="mono"
        />
      </label>
      <label>
        <span>The device speaks</span>
        <select bind:value={speaks} aria-label="The device speaks">
          <option value="modbus-tcp">Modbus TCP (MBAP header, no CRC)</option>
          <option value="bacnet-ip">BACnet/IP (UDP, bridge in --udp mode)</option>
          <option value="raw">Raw serial frames (RTU with CRC, DNP3, …)</option>
        </select>
      </label>
      {#if problem}<p class="bad" role="alert">{problem}</p>{/if}
      <p class="hint">
        Browsers cannot open TCP sockets, so a small program on this PC relays for the page:
        <code>node tools/bridge/rs485-bridge.mjs --target tcp://HOST:PORT</code>
      </p>
      <div class="row">
        <button type="submit" class="primary" disabled={!!problem || busy}>
          <Icon name="link" /> Connect
        </button>
        <button type="button" onclick={() => (open = false)}>Cancel</button>
      </div>
    </form>
  {/if}
</span>

<style>
  .net {
    position: relative;
    display: inline-flex;
  }
  .panel {
    position: absolute;
    top: calc(100% + 0.4rem);
    left: 0;
    z-index: 20;
    width: min(26rem, 90vw);
    display: grid;
    gap: 0.5rem;
    padding: 0.8rem;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.25);
  }
  label {
    display: grid;
    gap: 0.2rem;
  }
  .hint,
  .bad {
    margin: 0;
    font-size: 0.85em;
  }
  .hint {
    color: var(--muted);
  }
  .bad {
    color: var(--err);
  }
  code {
    font-family: var(--mono);
    word-break: break-all;
  }
  .row {
    display: flex;
    gap: 0.4rem;
  }
</style>
