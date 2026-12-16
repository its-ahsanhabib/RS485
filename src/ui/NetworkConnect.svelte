<script lang="ts">
  import { app } from '../app/state.svelte';
  import { connectNetwork } from '../app/connection';
  import { DEFAULT_BRIDGE_URL, bridgeUrlProblem } from '../transport/webSocket';
  import {
    BRIDGE_FILE,
    OS_LABELS,
    SHELL_NAMES,
    bridgeArgs,
    bridgeCommand,
    bridgeScriptUrl,
    detectOs,
    type Os,
    type Speaks,
  } from '../transport/bridgeHelp';
  import { toast } from './toasts.svelte';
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
  function loadSpeaks(): Speaks {
    try {
      const v = typeof localStorage === 'undefined' ? null : localStorage.getItem(MODE_KEY);
      return v === 'raw' || v === 'bacnet-ip' ? v : 'modbus-tcp';
    } catch {
      return 'modbus-tcp';
    }
  }

  const TARGET_KEY = 'rs485kit.bridge.target.v1';
  const DEFAULT_TARGETS: Record<Speaks, string> = {
    'modbus-tcp': '192.168.1.50:502',
    'bacnet-ip': '192.168.1.255',
    raw: '192.168.1.60:4001',
  };
  function loadTargets(): Record<Speaks, string> {
    try {
      const v = JSON.parse(localStorage.getItem(TARGET_KEY) ?? '{}') as Record<string, unknown>;
      const pick = (k: Speaks) =>
        typeof v[k] === 'string' ? (v[k] as string) : DEFAULT_TARGETS[k];
      return { 'modbus-tcp': pick('modbus-tcp'), 'bacnet-ip': pick('bacnet-ip'), raw: pick('raw') };
    } catch {
      return { ...DEFAULT_TARGETS };
    }
  }

  let open = $state(false);
  let targets = $state(loadTargets());
  let simulate = $state(false);
  let os = $state<Os>(detectOs());
  let helpOpen = $state(false);
  let speaks = $state<Speaks>(loadSpeaks());
  let url = $state(loadUrl());
  const problem = $derived(bridgeUrlProblem(url));
  const busy = $derived(app.port.status === 'connecting');

  const plan = $derived(
    bridgeArgs({
      speaks,
      address: targets[speaks],
      simulate: speaks === 'modbus-tcp' && simulate,
      bridgeUrl: url,
    }),
  );
  const scriptUrl = bridgeScriptUrl();
  const command = $derived(plan.args ? bridgeCommand(os, plan.args, scriptUrl) : null);

  // A failed connection is most often "the bridge is not running": show how to start it.
  $effect(() => {
    if (app.port.status === 'error') helpOpen = true;
  });

  async function copy() {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      toast('success', 'Command copied. Paste it into ' + SHELL_NAMES[os] + '.');
    } catch {
      toast('error', 'Could not copy: select the command and copy it by hand.');
    }
  }

  async function go() {
    if (problem) return;
    try {
      localStorage.setItem(KEY, url.trim());
      localStorage.setItem(MODE_KEY, speaks);
      localStorage.setItem(TARGET_KEY, JSON.stringify($state.snapshot(targets)));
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
      <details class="help" bind:open={helpOpen}>
        <summary>Start the bridge on this PC</summary>
        <p class="hint">
          Browsers cannot open network sockets, so a small program on your PC relays for the page.
          It needs <a href="https://nodejs.org" target="_blank" rel="noreferrer">Node.js</a> 18 or newer.
        </p>
        {#if !(speaks === 'modbus-tcp' && simulate)}
          <label>
            <span
              >{speaks === 'bacnet-ip'
                ? 'Broadcast address of your network'
                : 'Device address (host:port)'}</span
            >
            <input
              bind:value={targets[speaks]}
              aria-label={speaks === 'bacnet-ip' ? 'Broadcast address' : 'Device address'}
              spellcheck="false"
              autocomplete="off"
              class="mono"
            />
          </label>
        {/if}
        {#if speaks === 'bacnet-ip'}
          <p class="hint">
            Devices on other subnets? Type the address of your BBMD here instead (for example
            192.168.1.1) and tick “Through a BBMD” under Find devices in the Builder.
          </p>
        {/if}
        {#if speaks === 'modbus-tcp'}
          <label class="check">
            <input type="checkbox" bind:checked={simulate} />
            <span>I want to be the device (the Simulator answers a Modbus TCP client)</span>
          </label>
        {/if}
        <div class="oses" role="group" aria-label="Operating system">
          {#each Object.entries(OS_LABELS) as [id, label] (id)}
            <button
              type="button"
              aria-pressed={os === id}
              class:on={os === id}
              onclick={() => (os = id as Os)}>{label}</button
            >
          {/each}
        </div>
        {#if command}
          <p class="hint">Paste this into {SHELL_NAMES[os]}, and leave it running:</p>
          <pre class="cmd mono" aria-label="Command to run">{command}</pre>
          <div class="row">
            <button type="button" onclick={() => void copy()}
              ><Icon name="content_copy" /> Copy command</button
            >
            <a class="dl" href={scriptUrl} download={BRIDGE_FILE}
              ><Icon name="download" /> Download {BRIDGE_FILE}</a
            >
          </div>
        {:else if plan.problem}
          <p class="bad" role="alert">{plan.problem}</p>
        {/if}
      </details>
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
    width: min(31rem, 92vw);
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
  .help {
    border-top: 1px solid var(--border);
    padding-top: 0.5rem;
    display: grid;
    gap: 0.5rem;
  }
  .help > summary {
    cursor: pointer;
    font-weight: 600;
  }
  .check {
    display: flex;
    align-items: flex-start;
    gap: 0.4rem;
  }
  .oses {
    display: flex;
    gap: 0.3rem;
  }
  .oses .on {
    background: var(--accent);
    color: var(--accent-text);
  }
  .cmd {
    margin: 0;
    padding: 0.5rem;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    white-space: pre-wrap;
    word-break: break-all;
    font-size: 0.82em;
  }
  .dl {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }
  .row {
    display: flex;
    gap: 0.4rem;
  }
</style>
