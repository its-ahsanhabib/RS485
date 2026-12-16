<script lang="ts">
  import { app } from '../../app/state.svelte';
  import { onBusEvent, send } from '../../app/connection';
  import Icon from '../../ui/Icon.svelte';
  import { builder } from './state.svelte';
  import { discoverDevices, type DiscoveredDevice } from './bacnetDiscovery';

  let devices = $state<DiscoveredDevice[]>([]);
  let busy = $state(false);
  let searched = $state(false);
  let error = $state<string | null>(null);

  const connected = $derived(app.port.status === 'connected');

  async function find() {
    busy = true;
    error = null;
    devices = [];
    try {
      devices = await discoverDevices(
        { send, onRx: (cb) => onBusEvent((e) => e.dir === 'rx' && cb(e)) },
        { onDevice: (d) => (devices = [...devices, d].sort((a, b) => a.instance - b.instance)) },
      );
      searched = true;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  /** Fill the form with a ReadProperty for the device's name. */
  function use(d: DiscoveredDevice) {
    builder.raw.address = d.address;
    builder.raw.message = '7';
    builder.raw.objectType = '8';
    builder.raw.objectInstance = String(d.instance);
    builder.raw.property = '77';
  }
</script>

<div class="card disc">
  <div class="row">
    <button type="button" class="primary" disabled={!connected || busy} onclick={() => void find()}>
      <Icon name="search" />
      {busy ? 'Listening for I-Am…' : 'Find devices (Who-Is)'}
    </button>
    <span class="muted"
      >Sends a Who-Is to the bridge's default address and lists the devices that answer.</span
    >
  </div>
  {#if error}<p class="bad" role="alert">{error}</p>{/if}
  {#if devices.length}
    <table aria-label="Devices found">
      <thead>
        <tr><th>Address</th><th>Device</th><th>Vendor</th><th>Max APDU</th><th></th></tr>
      </thead>
      <tbody>
        {#each devices as d (d.address + '#' + d.instance)}
          <tr>
            <td class="mono">{d.address}</td>
            <td class="mono">{d.instance}</td>
            <td>{d.vendorId}</td>
            <td>{d.maxApdu}</td>
            <td>
              <button
                type="button"
                onclick={() => use(d)}
                title="Fill the form with a ReadProperty"
              >
                Read name
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else if searched && !busy}
    <p class="muted">No device answered. Check the bridge's --udp-send address.</p>
  {/if}
</div>

<style>
  .disc {
    display: grid;
    gap: 0.6rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  th,
  td {
    text-align: left;
    padding: 0.25rem 0.5rem;
    border-bottom: 1px solid var(--border);
  }
  .bad {
    color: var(--err);
    margin: 0;
  }
  .muted {
    color: var(--muted);
  }
</style>
