<script lang="ts">
  import Collapsible from '../../ui/Collapsible.svelte';
  import { setShortcuts } from '../../app/shortcuts';
  import { app } from '../../app/state.svelte';
  import { request } from '../../app/exchange';
  import { builder, normalizeRaw, switchProtocol } from './state.svelte';
  import { modbusRtu } from '../../protocols/modbusRtu';
  import { getProtocol, listProtocols } from '../../protocols/registry';
  import { customState } from '../../store/customProtocols.svelte';
  import { onMount, untrack } from 'svelte';
  import { coerceFields } from '../../protocols/schemaForm';
  import { FieldError } from '../../protocols/types';
  import { formatHex } from '../../util/hex';
  import { getDb } from '../../store/db';
  import { createPacket, updatePacket } from '../../store/repo';
  import { toast } from '../../ui/toasts.svelte';
  import { afterDataChange } from '../../app/libraryActions';
  import {
    DATA_TYPES,
    WORD_ORDERS,
    TYPE_WORDS,
    type DataType,
    type WordOrder,
  } from '../../decode/dataTypes';
  import type { RegisterTableName } from '../../decode/registerMap';
  import SchemaForm from '../../ui/SchemaForm.svelte';
  import Icon from '../../ui/Icon.svelte';
  import Tabs from '../../ui/Tabs.svelte';
  import HexView from '../../ui/HexView.svelte';
  import RegisterTable from './RegisterTable.svelte';
  import BacnetDiscovery from './BacnetDiscovery.svelte';
  import BitTable from './BitTable.svelte';

  /** Re-read the registry when custom protocols change (added, edited or deleted). */
  const plugin = $derived.by(() => {
    void customState.version;
    return getProtocol(builder.protocolId) ?? modbusRtu;
  });
  const protocols = $derived.by(() => {
    void customState.version;
    return listProtocols();
  });
  const schema = $derived(plugin.fieldsSchema);

  // A custom protocol that was edited may have different fields: keep only what still fits.
  $effect(() => {
    const s = schema;
    untrack(() => {
      builder.raw = normalizeRaw(s, builder.raw);
    });
  });

  const coerced = $derived(coerceFields(schema, builder.raw));

  // Build the frame; a FieldError is shown next to the offending input.
  const built = $derived.by(() => {
    if (Object.keys(coerced.errors).length > 0) {
      return {
        bytes: null as Uint8Array | null,
        fieldError: null as FieldError | null,
        error: null as string | null,
      };
    }
    try {
      return { bytes: plugin.build(coerced.fields), fieldError: null, error: null };
    } catch (e) {
      if (e instanceof FieldError) return { bytes: null, fieldError: e, error: null };
      return { bytes: null, fieldError: null, error: e instanceof Error ? e.message : String(e) };
    }
  });
  const errors = $derived({
    ...coerced.errors,
    ...(built.fieldError ? { [built.fieldError.field]: built.fieldError.message } : {}),
  });
  const requestParsed = $derived(
    built.bytes ? plugin.parse(built.bytes, { direction: 'request' }) : null,
  );

  /** One-way protocols (and broadcasts) send and don't wait: no timeout, retries or echo handling. */
  const oneWay = $derived(
    requestParsed ? plugin.expectsResponse?.(requestParsed) === false : false,
  );
  const scalarFields = (f: Record<string, unknown> | undefined) =>
    Object.entries(f ?? {}).filter(
      ([, v]) => !Array.isArray(v) && (typeof v !== 'object' || v === null),
    );

  const connected = $derived(app.port.status === 'connected');
  const locked = $derived(app.port.readOnlyBy !== null);
  const canSend = $derived(connected && !locked && built.bytes !== null && !builder.busy);

  let abort: AbortController | null = null;

  async function send() {
    if (!built.bytes || builder.busy) return;
    abort = new AbortController();
    builder.busy = true;
    builder.attempt = 0;
    builder.result = null;
    try {
      builder.result = await request(plugin, built.bytes, {
        timeoutMs: builder.timeoutMs,
        retries: builder.retries,
        stripEcho: builder.stripEcho,
        signal: abort.signal,
        onAttempt: (n, total) => {
          builder.attempt = n;
          builder.attempts = total;
        },
      });
    } finally {
      builder.busy = false;
      abort = null;
    }
  }

  function cancel() {
    abort?.abort();
  }

  /** Save the current frame to the library: update the packet being edited, or create a new one. */
  async function savePacket(asNew: boolean) {
    if (!built.bytes || !requestParsed) return;
    const data = {
      name: builder.packetName.trim() || requestParsed.summary,
      protocol: plugin.id,
      fields: structuredClone(coerced.fields),
      hex: formatHex(built.bytes),
    };
    try {
      if (builder.editingId && !asNew) {
        try {
          await updatePacket(getDb(), builder.editingId, data);
          toast('success', `Updated "${data.name}" in the library.`);
        } catch {
          // it was deleted meanwhile: keep the user's work as a new packet
          const p = await createPacket(getDb(), data);
          builder.editingId = p.id;
          toast('info', `The original was deleted, so "${data.name}" was saved as a new packet.`);
        }
      } else {
        const p = await createPacket(getDb(), data);
        builder.editingId = p.id;
        toast('success', `Saved "${data.name}" to the library.`);
      }
      builder.packetName = data.name;
      afterDataChange();
    } catch (e) {
      toast('error', `Could not save: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const res = $derived(builder.result);
  const resParsed = $derived(res?.parsed ?? null);
  const registers = $derived(
    res?.status === 'ok' && Array.isArray(resParsed?.fields.registers)
      ? (resParsed!.fields.registers as number[])
      : null,
  );
  const bits = $derived(
    res?.status === 'ok' && Array.isArray(resParsed?.fields.bits)
      ? (resParsed!.fields.bits as boolean[])
      : null,
  );
  const startAddress = $derived(
    typeof resParsed?.fields.startAddress === 'number' ? resParsed.fields.startAddress : null,
  );
  const table = $derived((resParsed?.fields.table as RegisterTableName | undefined) ?? 'holding');

  const STATUS_LABEL: Record<string, string> = {
    ok: 'OK',
    exception: 'Exception',
    timeout: 'Timeout',
    crc: 'CRC / format error',
    mismatch: 'Unexpected response',
    broadcast: 'Sent',
    aborted: 'Cancelled',
    error: 'Error',
  };
  const good = $derived(res?.status === 'ok' || res?.status === 'broadcast');

  // Keyboard shortcuts for this page (Ctrl+Enter, Alt+P, Alt+C); removed when the page closes.
  onMount(() =>
    setShortcuts({
      run: () => {
        if (canSend) void send();
      },
    }),
  );
</script>

<section class="builder">
  <div class="head">
    <h2>{plugin.label} builder</h2>
  </div>
  <Tabs
    label="Protocol"
    value={builder.protocolId}
    onchange={switchProtocol}
    items={protocols.map((p) => ({ value: p.id, label: p.label }))}
  />

  <div class="card">
    <SchemaForm {schema} bind:raw={builder.raw} visible={coerced.visible} {errors} />
  </div>

  {#if plugin.id === 'bacnet-ip'}<BacnetDiscovery />{/if}

  <Collapsible id="builder.request" title="Request frame">
    {#snippet summary()}{requestParsed?.summary ?? ''}{/snippet}
    {#if built.bytes && requestParsed}
      <HexView bytes={built.bytes} spans={requestParsed.spans} label="Request frame" />
      <p class="summary">
        {requestParsed.summary} <span class="muted">· {built.bytes.length} bytes</span>
      </p>
      {#if !plugin.id.startsWith('modbus') && scalarFields(requestParsed.fields).length}
        <dl class="fieldlist">
          {#each scalarFields(requestParsed.fields) as [k, v] (k)}
            <div>
              <dt>{k}</dt>
              <dd class="mono">{String(v)}</dd>
            </div>
          {/each}
        </dl>
      {/if}
    {:else if built.error}
      <p class="err" role="alert">{built.error}</p>
    {:else}
      <p class="muted">Fix the highlighted fields to see the frame.</p>
    {/if}

    <div class="send-row">
      {#if !oneWay}
        <label>
          Timeout
          <input
            class="ms"
            type="number"
            min="10"
            max="60000"
            step="10"
            bind:value={builder.timeoutMs}
          /> ms
        </label>
        <label>
          Retries
          <input class="ms" type="number" min="0" max="10" bind:value={builder.retries} />
        </label>
        <label
          class="check"
          title="Some RS485 adapters receive their own transmission. Drop it from the response."
        >
          <input type="checkbox" bind:checked={builder.stripEcho} /> Strip TX echo
        </label>
      {:else}
        <span class="muted">One-way protocol: the frame is sent and no answer is awaited.</span>
      {/if}
      <span class="spacer"></span>
      {#if builder.busy}
        <span class="muted" aria-live="polite"
          >Attempt {builder.attempt} of {builder.attempts}…</span
        >
        <button onclick={cancel}><Icon name="cancel" /> Cancel</button>
      {/if}
      <button class="primary" disabled={!canSend} onclick={() => void send()}>
        <Icon name="send" /> Send
      </button>
    </div>
    {#if !connected}
      <p class="muted hint">Connect a port or open a Demo port (top bar) to send.</p>
    {:else if locked}
      <p class="err">Transmit is disabled: {app.port.readOnlyBy} is active.</p>
    {/if}
  </Collapsible>

  <Collapsible id="builder.library" title="Library">
    {#snippet summary()}{builder.editingId
        ? 'Editing a saved packet'
        : 'Save this frame as a packet'}{/snippet}
    <div class="save-row">
      <label>
        Name
        <input
          type="text"
          class="name"
          bind:value={builder.packetName}
          placeholder={requestParsed?.summary ?? 'Packet name'}
        />
      </label>
      {#if builder.editingId}
        <button class="primary" disabled={!built.bytes} onclick={() => void savePacket(false)}>
          <Icon name="save" /> Update packet
        </button>
        <button disabled={!built.bytes} onclick={() => void savePacket(true)}>
          <Icon name="save_as" /> Save as new
        </button>
        <button onclick={() => ((builder.editingId = null), (builder.packetName = ''))}>
          <Icon name="link_off" /> Detach
        </button>
      {:else}
        <button class="primary" disabled={!built.bytes} onclick={() => void savePacket(true)}>
          <Icon name="bookmark_add" /> Save to library
        </button>
      {/if}
    </div>
    {#if builder.editingId}<p class="muted hint">Editing a saved packet.</p>{/if}
  </Collapsible>

  <Collapsible id="builder.response" title="Response" live>
    {#snippet summary()}{res ? STATUS_LABEL[res.status] : 'Nothing received yet'}{/snippet}
    {#if builder.busy}
      <p class="muted">Waiting for a response…</p>
    {:else if !res}
      <p class="muted">Nothing received yet.</p>
    {:else}
      <p class="status" class:good class:bad={!good}>
        <strong>{STATUS_LABEL[res.status]}</strong>
        <span>{res.message}</span>
        <span class="muted">
          · {res.attempts} attempt{res.attempts === 1 ? '' : 's'}{res.elapsedMs !== null
            ? ` · ${res.elapsedMs.toFixed(1)} ms`
            : ''}
        </span>
      </p>

      {#if res.response && resParsed}
        <HexView bytes={res.response} spans={resParsed.spans} label="Response frame" />
      {:else if res.response}
        <p class="mono">{formatHex(res.response)}</p>
      {/if}

      {#if res.status === 'exception' && resParsed}
        <p class="exception">
          Exception code <strong class="mono"
            >{String(resParsed.fields.exceptionCode).padStart(2, '0')}</strong
          >:
          {resParsed.fields.exceptionName}
        </p>
      {/if}

      {#if registers}
        <div class="decode-opts">
          <label>
            Type
            <select bind:value={builder.dataType}>
              {#each DATA_TYPES as t (t)}<option value={t}>{t}</option>{/each}
            </select>
          </label>
          {#if TYPE_WORDS[builder.dataType] > 1}
            <label>
              Word order
              <select bind:value={builder.wordOrder}>
                {#each WORD_ORDERS as o (o)}<option value={o}>{o}</option>{/each}
              </select>
            </label>
          {/if}
        </div>
        <RegisterTable
          {registers}
          {startAddress}
          {table}
          type={builder.dataType as DataType}
          order={builder.wordOrder as WordOrder}
        />
      {:else if bits}
        <BitTable {bits} {startAddress} {table} />
      {:else if resParsed && !plugin.id.startsWith('modbus') && scalarFields(resParsed.fields).length}
        <dl class="fieldlist">
          {#each scalarFields(resParsed.fields) as [k, v] (k)}
            <div>
              <dt>{k}</dt>
              <dd class="mono">{String(v)}</dd>
            </div>
          {/each}
        </dl>
      {/if}
    {/if}
  </Collapsible>
</section>

<style>
  .builder {
    padding: 0.75rem 1rem 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    max-width: 62rem;
  }
  h2 {
    margin: 0;
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.75rem 1rem;
  }
  .head {
    display: flex;
    gap: 1rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .fieldlist {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
    gap: 0.3rem 1rem;
    margin: 0.5rem 0 0;
  }
  .fieldlist dt {
    color: var(--muted);
    font-size: 0.8em;
  }
  .fieldlist dd {
    margin: 0;
  }
  .send-row {
    display: flex;
    gap: 0.9rem;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 0.6rem;
  }
  .send-row label {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .ms {
    width: 5rem;
  }
  .spacer {
    flex: 1;
  }
  .muted {
    color: var(--muted);
  }
  .err {
    color: var(--err);
  }
  .hint {
    margin: 0.4rem 0 0;
  }
  .save-row {
    display: flex;
    gap: 0.6rem;
    align-items: end;
    flex-wrap: wrap;
  }
  .save-row label {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.85em;
    color: var(--muted);
    flex: 1;
    min-width: 14rem;
  }
  .summary {
    margin: 0.3rem 0 0;
  }
  .status {
    display: flex;
    gap: 0.6rem;
    flex-wrap: wrap;
    align-items: baseline;
    margin: 0 0 0.5rem;
  }
  .status.good strong {
    color: var(--ok);
  }
  .status.bad strong {
    color: var(--err);
  }
  .exception {
    margin: 0.4rem 0;
  }
  .decode-opts {
    display: flex;
    gap: 1rem;
    margin: 0.6rem 0 0.4rem;
  }
  .decode-opts label {
    display: inline-flex;
    gap: 0.35rem;
    align-items: center;
  }
</style>
