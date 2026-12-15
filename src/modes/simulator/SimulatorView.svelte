<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '../../app/state.svelte';
  import { setShortcuts } from '../../app/shortcuts';
  import { fmtClock } from '../../util/time';
  import { parseInteger } from '../../protocols/schemaForm';
  import { formatModicon } from '../../decode/registerMap';
  import { toast } from '../../ui/toasts.svelte';
  import type { GeneratorKind, GeneratorSpec } from './engine';
  import {
    addGenerator,
    clearAll,
    engine,
    fillRange,
    generatorAt,
    loadDemo,
    removeGenerator,
    setProtocol,
    setUnit,
    setValue,
    simUi,
    startSimulator,
    stopSimulator,
    valueAt,
    type SimTable,
  } from './simulator.svelte';

  const ROWS = 50;
  const TABLES: Array<[SimTable, string]> = [
    ['holding', 'Holding registers'],
    ['input', 'Input registers'],
    ['coils', 'Coils'],
    ['discrete', 'Discrete inputs'],
  ];

  const connected = $derived(app.port.status === 'connected');
  const locked = $derived(app.port.readOnlyBy !== null);
  const bits = $derived(simUi.table === 'coils' || simUi.table === 'discrete');
  const addrs = $derived(
    Array.from({ length: ROWS }, (_, i) => simUi.from + i).filter((a) => a <= 65535),
  );
  const st = $derived(simUi.stats);
  const log = $derived.by(() => {
    void simUi.version;
    return engine.log.toArray().slice(-25).reverse();
  });

  let fillFrom = $state(0);
  let fillTo = $state(9);
  let fillValue = $state(0);
  let gen = $state<{
    table: 'holding' | 'input';
    addr: number;
    kind: GeneratorKind;
    min: number;
    max: number;
    periodS: number;
  }>({
    table: 'holding',
    addr: 0,
    kind: 'sine',
    min: 0,
    max: 1000,
    periodS: 10,
  });

  function start() {
    const err = startSimulator();
    if (err) toast('error', err);
  }

  function editRegister(addr: number, ev: Event) {
    const el = ev.currentTarget as HTMLInputElement;
    const n = parseInteger(el.value);
    if (n === null || n < 0 || n > 65535) {
      toast('error', 'Enter a whole number from 0 to 65535 (decimal or 0x hex).');
      el.value = String(valueAt(simUi.table, addr));
      return;
    }
    setValue(simUi.table, addr, n);
  }

  function gotoAddress(ev: Event) {
    const n = parseInteger((ev.currentTarget as HTMLInputElement).value);
    if (n !== null && n >= 0 && n <= 65535) simUi.from = Math.floor(n / ROWS) * ROWS;
  }

  function page(delta: number) {
    simUi.from = Math.max(0, Math.min(65535 - ((65535 - 0) % ROWS), simUi.from + delta * ROWS));
  }

  function addGen() {
    if (
      !(gen.max >= gen.min) ||
      !(gen.periodS > 0) ||
      !Number.isInteger(gen.addr) ||
      gen.addr < 0 ||
      gen.addr > 65535
    ) {
      toast('error', 'Check the generator: address 0–65535, max ≥ min and a period above 0.');
      return;
    }
    addGenerator({ ...gen } as GeneratorSpec);
  }

  const hex = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(4, '0');
  const kindText = (g: GeneratorSpec) => `${g.kind} ${g.min}…${g.max}, ${g.periodS} s`;

  onMount(() =>
    setShortcuts({
      run: () => {
        if (!simUi.running) start();
      },
      pause: () => stopSimulator(),
    }),
  );
</script>

<section class="sim">
  <h2>Modbus slave simulator</h2>
  <p class="note">
    The app answers a Modbus master on the connected port from the registers below. Useful for
    testing a master or SCADA without the real device. It can't run while the sniffer is active, and
    a poller can't run on the same bus. No hardware? Open the <strong
      >Demo: a master polling you</strong
    > port.
  </p>

  <div class="card controls">
    {#if simUi.running}
      <button type="button" onclick={() => stopSimulator()}>Stop</button>
      <span class="live" aria-live="polite"
        >● Answering as unit {engine.unit} ({simUi.protocol === 'rtu' ? 'RTU' : 'ASCII'})</span
      >
    {:else}
      <button type="button" class="primary" disabled={!connected || locked} onclick={start}
        >Start simulator</button
      >
      {#if !connected}<span class="muted">Connect a port first.</span>{:else if locked}<span
          class="err">Transmit is disabled: {app.port.readOnlyBy} is active.</span
        >{/if}
    {/if}
    <span class="spacer"></span>
    <label>
      Unit address
      <input
        class="n"
        type="number"
        min="1"
        max="247"
        value={simUi.unit}
        onchange={(e) => setUnit(Number(e.currentTarget.value))}
      />
    </label>
    <label>
      Protocol
      <select
        value={simUi.protocol}
        onchange={(e) => setProtocol(e.currentTarget.value as 'rtu' | 'ascii')}
      >
        <option value="rtu">Modbus RTU</option>
        <option value="ascii">Modbus ASCII</option>
      </select>
    </label>
  </div>

  <div class="card counters" aria-label="Statistics">
    <div>
      <dt>Requests</dt>
      <dd>{st.received}</dd>
    </div>
    <div>
      <dt>Answered</dt>
      <dd>{st.answered}</dd>
    </div>
    <div>
      <dt>Exceptions</dt>
      <dd class:warn={st.exceptions > 0}>{st.exceptions}</dd>
    </div>
    <div>
      <dt>Broadcasts</dt>
      <dd>{st.broadcasts}</dd>
    </div>
    <div>
      <dt>Other units</dt>
      <dd>{st.otherUnit}</dd>
    </div>
    <div>
      <dt>Bad checksum</dt>
      <dd class:bad={st.badChecksum > 0}>{st.badChecksum}</dd>
    </div>
    <div>
      <dt>Echoes ignored</dt>
      <dd>{st.echoes}</dd>
    </div>
    <div><button type="button" onclick={() => engine.resetStats()}>Reset</button></div>
  </div>

  <div class="card">
    <div class="tabs" role="tablist" aria-label="Register table">
      {#each TABLES as [id, label] (id)}
        <button
          type="button"
          role="tab"
          aria-selected={simUi.table === id}
          class:active={simUi.table === id}
          onclick={() => (simUi.table = id)}>{label}</button
        >
      {/each}
    </div>

    <div class="toolbar">
      <label
        >Go to address <input
          class="n"
          type="text"
          value={simUi.from}
          onchange={gotoAddress}
          aria-label="Go to address"
        /></label
      >
      <button
        type="button"
        onclick={() => page(-1)}
        disabled={simUi.from === 0}
        aria-label="Previous page">◀</button
      >
      <button type="button" onclick={() => page(1)} aria-label="Next page">▶</button>
      <span class="muted">{simUi.from}–{Math.min(65535, simUi.from + ROWS - 1)}</span>
      <span class="spacer"></span>
      <button
        type="button"
        onclick={loadDemo}
        title="holding[i] = i, input[i] = 1000 + i, alternating bits (first 200)"
        >Load demo data</button
      >
      <button type="button" onclick={clearAll}>Clear all</button>
    </div>

    <table>
      <thead>
        <tr
          ><th class="r">Address</th><th class="r"
            >{simUi.table === 'holding'
              ? '4xxxx'
              : simUi.table === 'input'
                ? '3xxxx'
                : simUi.table === 'coils'
                  ? '0xxxx'
                  : '1xxxx'}</th
          ><th>Value</th><th>{bits ? '' : 'Hex'}</th><th>Generator</th></tr
        >
      </thead>
      <tbody>
        {#each addrs as a (a)}
          {@const v = valueAt(simUi.table, a, simUi.version)}
          {@const g = generatorAt(simUi.table, a, simUi.version)}
          <tr>
            <td class="mono r">{a}</td>
            <td class="mono r">{formatModicon(simUi.table, a)}</td>
            <td>
              {#if bits}
                <label class="chk"
                  ><input
                    type="checkbox"
                    checked={v === 1}
                    onchange={(e) => setValue(simUi.table, a, e.currentTarget.checked ? 1 : 0)}
                    aria-label={`Address ${a}`}
                  />
                  {v ? 'ON' : 'OFF'}</label
                >
              {:else}
                <input
                  class="val mono"
                  type="text"
                  value={v}
                  disabled={!!g}
                  onchange={(e) => editRegister(a, e)}
                  aria-label={`Address ${a}`}
                />
              {/if}
            </td>
            <td class="mono muted">{bits ? '' : hex(v)}</td>
            <td class="muted">{g ? kindText(g) : ''}</td>
          </tr>
        {/each}
      </tbody>
    </table>

    <div class="fill">
      Set
      <input
        class="n"
        type="number"
        min="0"
        max="65535"
        bind:value={fillFrom}
        aria-label="From address"
      />
      to
      <input
        class="n"
        type="number"
        min="0"
        max="65535"
        bind:value={fillTo}
        aria-label="To address"
      />
      =
      <input
        class="n"
        type="number"
        min="0"
        max="65535"
        bind:value={fillValue}
        aria-label="Value"
      />
      <button type="button" onclick={() => fillRange(simUi.table, fillFrom, fillTo, fillValue)}
        >Fill range</button
      >
    </div>
  </div>

  <details class="card">
    <summary
      >Generated values ({simUi.generators.length}): registers that change by themselves</summary
    >
    <p class="muted">
      Editing a generated register (or a master writing to it) replaces the generator.
    </p>
    <div class="gen">
      <select bind:value={gen.table} aria-label="Table"
        ><option value="holding">holding</option><option value="input">input</option></select
      >
      <label
        >address <input class="n" type="number" min="0" max="65535" bind:value={gen.addr} /></label
      >
      <select bind:value={gen.kind} aria-label="Kind">
        <option value="sine">sine</option><option value="ramp">ramp</option><option value="counter"
          >counter</option
        ><option value="random">random</option>
      </select>
      <label>min <input class="n" type="number" bind:value={gen.min} /></label>
      <label>max <input class="n" type="number" bind:value={gen.max} /></label>
      <label
        >period (s) <input
          class="n"
          type="number"
          min="0.1"
          step="0.1"
          bind:value={gen.periodS}
        /></label
      >
      <button type="button" onclick={addGen}>Add</button>
    </div>
    {#if simUi.generators.length}
      <ul class="gens">
        {#each simUi.generators as g, i (`${g.table}:${g.addr}`)}
          <li>
            <span class="mono">{g.table}[{g.addr}]</span>
            {kindText(g)}
            <button
              type="button"
              onclick={() => removeGenerator(i)}
              aria-label={`Remove generator ${g.table} ${g.addr}`}>✕</button
            >
          </li>
        {/each}
      </ul>
    {/if}
  </details>

  <div class="card">
    <h3>Activity</h3>
    {#if log.length === 0}
      <p class="muted">
        Nothing yet. Requests for this unit appear here with the answer that was sent.
      </p>
    {:else}
      <ul class="log mono">
        {#each log as e, i (i)}
          <li>
            <span class="muted">{fmtClock(e.at)}</span>
            {e.request} <span class="arrow">→</span>
            {e.response}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</section>

<style>
  .sim {
    padding: 0.75rem 1rem 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.7rem;
    max-width: 66rem;
  }
  h2,
  h3 {
    margin: 0;
  }
  .note {
    margin: 0;
    color: var(--muted);
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.6rem 0.9rem;
  }
  .controls,
  .toolbar,
  .fill,
  .gen {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .controls label,
  .toolbar label {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .spacer {
    flex: 1;
  }
  .n {
    width: 5.2rem;
  }
  .live {
    color: var(--ok);
  }
  .muted {
    color: var(--muted);
  }
  .err {
    color: var(--err);
  }
  .counters {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
    gap: 0.4rem 1rem;
    align-items: end;
  }
  .counters dt {
    color: var(--muted);
    font-size: 0.8em;
  }
  .counters dd {
    margin: 0;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .counters dd.bad {
    color: var(--err);
  }
  .counters dd.warn {
    color: var(--warn);
  }
  .tabs {
    display: flex;
    gap: 0.25rem;
    border-bottom: 1px solid var(--border);
    margin-bottom: 0.5rem;
    flex-wrap: wrap;
  }
  .tabs button {
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
    background: transparent;
    border-bottom-color: transparent;
  }
  .tabs button.active {
    color: var(--accent);
    font-weight: 600;
    border-color: var(--border);
    border-bottom-color: var(--panel);
    background: var(--panel);
    margin-bottom: -1px;
  }
  .toolbar {
    margin-bottom: 0.4rem;
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  th,
  td {
    padding: 0.1rem 0.7rem 0.1rem 0;
    text-align: left;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  }
  .r {
    text-align: right;
  }
  .val {
    width: 7rem;
    padding: 0.1rem 0.4rem;
  }
  .chk {
    display: inline-flex;
    gap: 0.4rem;
    align-items: center;
  }
  .fill {
    margin-top: 0.6rem;
  }
  details summary {
    cursor: pointer;
    font-weight: 600;
  }
  .gens {
    list-style: none;
    padding: 0;
    margin: 0.5rem 0 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .log {
    list-style: none;
    padding: 0;
    margin: 0.4rem 0 0;
    font-size: 12.5px;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }
  .arrow {
    color: var(--accent);
  }
</style>
