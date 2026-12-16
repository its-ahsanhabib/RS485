<script lang="ts">
  import { app } from '../../app/state.svelte';
  import { onBusEvent, send } from '../../app/connection';
  import Icon from '../../ui/Icon.svelte';
  import { builder } from './state.svelte';
  import { discoverDevices, type DiscoveredDevice } from './bacnetDiscovery';
  import { readObjectList, type DeviceObject } from './bacnetObjects';

  let devices = $state<DiscoveredDevice[]>([]);
  let busy = $state(false);
  let searched = $state(false);
  let error = $state<string | null>(null);
  let viaBbmd = $state(false);
  let registered = $state<number | null>(null);

  /** The device whose objects are listed (or being listed) below the table. */
  let listing = $state<{
    device: DiscoveredDevice;
    objects: DeviceObject[];
    done: number;
    total: number;
    running: boolean;
    error: string | null;
  } | null>(null);
  let stop: AbortController | null = null;

  const connected = $derived(app.port.status === 'connected');

  async function find() {
    busy = true;
    error = null;
    devices = [];
    registered = null;
    try {
      devices = await discoverDevices(
        { send, onRx: (cb) => onBusEvent((e) => e.dir === 'rx' && cb(e)) },
        {
          bbmd: viaBbmd ? {} : undefined,
          onRegistered: (ttl) => (registered = ttl),
          onDevice: (d) => (devices = [...devices, d].sort((a, b) => a.instance - b.instance)),
        },
      );
      searched = true;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function listObjects(d: DiscoveredDevice) {
    stop?.abort();
    const ctl = (stop = new AbortController());
    const state = { device: d, objects: [], done: 0, total: 1, running: true, error: null };
    listing = state;
    try {
      const objects = await readObjectList(
        { send, onRx: (cb) => onBusEvent((e) => e.dir === 'rx' && cb(e)) },
        {
          address: d.address,
          deviceInstance: d.instance,
          signal: ctl.signal,
          onProgress: (done, total, objs) => {
            if (listing?.device === d) listing = { ...state, objects: [...objs], done, total };
          },
        },
      );
      if (listing?.device === d) listing = { ...state, objects, done: 1, total: 1, running: false };
    } catch (e) {
      if (listing?.device === d)
        listing = {
          ...state,
          objects: listing.objects,
          running: false,
          error: ctl.signal.aborted ? null : e instanceof Error ? e.message : String(e),
        };
    }
  }

  /** Fill the form with a ReadProperty for an object's present value. */
  function useObject(d: DiscoveredDevice, o: DeviceObject) {
    builder.raw.address = d.address;
    builder.raw.message = '7';
    builder.raw.objectType = String(o.typeNumber);
    builder.raw.objectInstance = String(o.instance);
    builder.raw.property = '85';
    builder.raw.arrayIndex = '-1';
  }

  /** Fill the form with a ReadProperty for the device's name. */
  function use(d: DiscoveredDevice) {
    builder.raw.address = d.address;
    builder.raw.message = '7';
    builder.raw.objectType = '8';
    builder.raw.objectInstance = String(d.instance);
    builder.raw.property = '77';
    builder.raw.arrayIndex = '-1';
  }
</script>

<div class="card disc">
  <div class="row">
    <button type="button" class="primary" disabled={!connected || busy} onclick={() => void find()}>
      <Icon name="search" />
      {busy ? 'Listening for I-Am…' : 'Find devices (Who-Is)'}
    </button>
    <label class="check">
      <input type="checkbox" bind:checked={viaBbmd} />
      Through a BBMD (devices on other subnets)
    </label>
  </div>
  <p class="muted">
    {#if viaBbmd}
      Registers with the BBMD at the bridge's address as a foreign device, then asks it to pass the
      Who-Is on to its networks.{#if registered !== null}
        Registered for {registered} s.{/if}
    {:else}
      Sends a Who-Is to the bridge's default address and lists the devices that answer.
    {/if}
  </p>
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
              <button
                type="button"
                disabled={!connected || (listing?.running ?? false)}
                onclick={() => void listObjects(d)}
                title="Read the device's object-list, one object at a time"
              >
                List objects
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else if searched && !busy}
    <p class="muted">No device answered. Check the bridge's --udp-send address.</p>
  {/if}
  {#if listing}
    <div class="objects" aria-label="Objects of device {listing.device.instance}">
      <h4>
        Objects of device {listing.device.instance}
        <span class="muted"
          >{listing.running
            ? `reading… ${listing.done} of ${listing.total}`
            : `${listing.objects.length} objects`}</span
        >
        {#if listing.running}
          <button type="button" onclick={() => stop?.abort()}>Stop</button>
        {/if}
      </h4>
      {#if listing.error}<p class="bad" role="alert">{listing.error}</p>{/if}
      {#if listing.objects.length}
        <table aria-label="Objects found">
          <thead><tr><th>Type</th><th>Instance</th><th>Name</th><th></th></tr></thead>
          <tbody>
            {#each listing.objects as o (o.typeNumber + '#' + o.instance)}
              <tr>
                <td class="mono">{o.type}</td>
                <td class="mono">{o.instance}</td>
                <td>{o.name ?? ''}</td>
                <td>
                  <button
                    type="button"
                    onclick={() => useObject(listing!.device, o)}
                    title="Fill the form with a ReadProperty of the present value"
                  >
                    Read value
                  </button>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>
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
  .objects h4 {
    margin: 0.4rem 0;
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
  }
  .bad {
    color: var(--err);
    margin: 0;
  }
  .muted {
    color: var(--muted);
  }
</style>
