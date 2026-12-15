<script lang="ts">
  import type { SniffFrame } from './pipeline';
  import { getStore, inspectFrame, sniff } from './sniffer.svelte';
  import HexView from '../../ui/HexView.svelte';
  import RegisterTable from '../builder/RegisterTable.svelte';
  import BitTable from '../builder/BitTable.svelte';
  import {
    DATA_TYPES,
    WORD_ORDERS,
    TYPE_WORDS,
    type DataType,
    type WordOrder,
  } from '../../decode/dataTypes';
  import type { RegisterTableName } from '../../decode/registerMap';

  let { frame }: { frame: SniffFrame } = $props();

  let dataType = $state<DataType>('u16');
  let wordOrder = $state<WordOrder>('ABCD');

  // Re-read when the frame changes (the table may also evict the paired request).
  const info = $derived.by(() => {
    void sniff.version;
    return inspectFrame(frame);
  });
  const fields = $derived(info.parsed?.fields ?? {});
  const registers = $derived(
    Array.isArray(fields.registers) ? (fields.registers as number[]) : null,
  );
  const bits = $derived(Array.isArray(fields.bits) ? (fields.bits as boolean[]) : null);
  const startAddress = $derived(
    typeof fields.startAddress === 'number' ? fields.startAddress : null,
  );
  const table = $derived((fields.table as RegisterTableName | undefined) ?? 'holding');
  const scalar = $derived(
    Object.entries(fields).filter(([, v]) => !Array.isArray(v) && typeof v !== 'object'),
  );
  const lists = $derived(
    Object.entries(fields).filter(
      ([k, v]) => Array.isArray(v) && k !== 'registers' && k !== 'bits',
    ),
  );

  function jump(n: number) {
    if (getStore().getBySeq(n)) {
      sniff.selectedN = n;
      sniff.autoscroll = false;
    }
  }
</script>

<div class="inspector" aria-label="Frame inspector">
  <h3>
    Frame #{frame.n}
    <span class="kind {frame.kind}">{frame.kind}</span>
    {#if !frame.crcOk}<span class="bad">CRC bad</span>{/if}
    {#if frame.split}<span class="muted">cut from a merged chunk</span>{/if}
    {#if frame.joined}<span class="muted">re-joined from fragments</span>{/if}
  </h3>
  <p class="muted">
    {(frame.t / 1000).toFixed(3)} s{frame.dt !== null
      ? ` · +${frame.dt.toFixed(1)} ms since previous frame`
      : ''} ·
    {frame.len} bytes
  </p>

  <HexView bytes={info.bytes} spans={info.parsed?.spans ?? []} label="Sniffed frame" />
  <p class="summary">{frame.summary}</p>

  {#if info.parsed && !info.parsed.valid && info.parsed.reason}
    <p class="bad">{info.parsed.reason}</p>
  {/if}

  {#if frame.pairN !== null}
    <p>
      Answers request
      {#if info.reqFrame}
        <button type="button" class="link" onclick={() => jump(frame.pairN!)}>#{frame.pairN}</button
        >
        <span class="muted">({info.reqFrame.summary})</span>
      {:else}
        <span class="muted">#{frame.pairN} (no longer in the table)</span>
      {/if}
    </p>
  {:else if frame.orphan}
    <p class="muted">
      No request was seen for this response, so register addresses are unknown (shown as offsets).
    </p>
  {/if}

  {#if scalar.length}
    <dl class="fields">
      {#each scalar as [k, v] (k)}
        <div>
          <dt>{k}</dt>
          <dd class="mono">{String(v)}</dd>
        </div>
      {/each}
      {#each lists as [k, v] (k)}
        <div>
          <dt>{k}</dt>
          <dd class="mono">[{(v as unknown[]).length} values]</dd>
        </div>
      {/each}
    </dl>
  {/if}

  {#if registers}
    <div class="decode-opts">
      <label>
        Type
        <select bind:value={dataType}
          >{#each DATA_TYPES as t (t)}<option value={t}>{t}</option>{/each}</select
        >
      </label>
      {#if TYPE_WORDS[dataType] > 1}
        <label>
          Word order
          <select bind:value={wordOrder}
            >{#each WORD_ORDERS as o (o)}<option value={o}>{o}</option>{/each}</select
          >
        </label>
      {/if}
    </div>
    <RegisterTable {registers} {startAddress} {table} type={dataType} order={wordOrder} />
  {:else if bits}
    <BitTable {bits} {startAddress} {table} />
  {/if}
</div>

<style>
  .inspector {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.7rem 1rem;
  }
  h3 {
    margin: 0;
    display: flex;
    gap: 0.6rem;
    align-items: baseline;
    flex-wrap: wrap;
  }
  .kind {
    font-size: 0.8em;
    font-weight: 600;
    text-transform: uppercase;
  }
  .kind.request {
    color: var(--tx);
  }
  .kind.response {
    color: var(--rx);
  }
  .kind.exception,
  .bad {
    color: var(--err);
  }
  .muted {
    color: var(--muted);
    font-weight: 400;
    font-size: 0.85em;
  }
  p {
    margin: 0.3rem 0;
  }
  .summary {
    font-weight: 600;
  }
  .link {
    border: 0;
    background: transparent;
    color: var(--accent);
    text-decoration: underline;
    padding: 0;
  }
  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
    gap: 0.3rem 1rem;
    margin: 0.5rem 0;
  }
  .fields dt {
    color: var(--muted);
    font-size: 0.8em;
  }
  .fields dd {
    margin: 0;
  }
  .decode-opts {
    display: flex;
    gap: 1rem;
    margin: 0.5rem 0;
  }
  .decode-opts label {
    display: inline-flex;
    gap: 0.35rem;
    align-items: center;
  }
</style>
