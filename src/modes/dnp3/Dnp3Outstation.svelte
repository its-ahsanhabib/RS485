<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '../../app/state.svelte';
  import { setShortcuts } from '../../app/shortcuts';
  import Collapsible from '../../ui/Collapsible.svelte';
  import Icon from '../../ui/Icon.svelte';
  import Tabs from '../../ui/Tabs.svelte';
  import { toast } from '../../ui/toasts.svelte';
  import type { GeneratorKind } from '../simulator/engine';
  import {
    applyOutstationSettings,
    clearEvents,
    dnp3Ui,
    generatorOf,
    limits,
    setAnalog,
    setBinary,
    setCounter,
    setGenerator,
    sim,
    simRun,
    simulateRestart,
    startSim,
    stopSim,
  } from './dnp3.svelte';

  const s = $derived(dnp3Ui.outstation);
  const connected = $derived(app.port.status === 'connected');
  const num = (e: Event, d = 0) => {
    const v = Number((e.currentTarget as HTMLInputElement).value);
    return Number.isFinite(v) ? Math.round(v) : d;
  };
  const addressBad = $derived(!Number.isInteger(s.address) || s.address < 0 || s.address > 65519);

  function start() {
    const err = startSim();
    if (err) toast('error', err);
  }
  onMount(() =>
    setShortcuts({
      run: () => {
        if (!simRun.running) start();
      },
      pause: () => stopSim(),
    }),
  );

  // the database arrays are plain; `simRun.version` says when to re-read them
  const rows = $derived.by(() => {
    void simRun.version;
    const o = sim.outstation;
    return {
      binary: [...o.binary],
      analog: [...o.analog],
      counters: [...o.counters],
      log: sim.log.toArray().slice(-50).reverse(),
    };
  });

  const CLASS_ITEMS = [
    { value: 0, label: 'none' },
    { value: 1, label: 'class 1' },
    { value: 2, label: 'class 2' },
    { value: 3, label: 'class 3' },
  ] as const;
  const SHAPES: Array<[GeneratorKind | '', string]> = [
    ['', 'fixed'],
    ['sine', 'sine'],
    ['ramp', 'ramp'],
    ['counter', 'counting'],
    ['random', 'random'],
  ];

  function shapeChanged(kind: 'analog' | 'counter', i: number, shape: string) {
    if (!shape) return setGenerator(null, kind, i);
    const old = generatorOf(kind, i);
    setGenerator(
      {
        kind,
        index: i,
        shape: shape as GeneratorKind,
        min: old?.min ?? 0,
        max: old?.max ?? (kind === 'analog' ? 1000 : 100),
        periodS: old?.periodS ?? 10,
      },
      kind,
      i,
    );
  }
  function genField(
    kind: 'analog' | 'counter',
    i: number,
    field: 'min' | 'max' | 'periodS',
    v: number,
  ) {
    const g = generatorOf(kind, i);
    if (g) setGenerator({ ...g, [field]: field === 'periodS' ? Math.max(0.1, v) : v }, kind, i);
  }
  const pending = $derived(simRun.pending);
  const st = $derived(simRun.stats);
</script>

<Collapsible id="dnp3.sim.setup" title="Outstation settings">
  {#snippet summary()}address {s.address} · {s.binaryCount}/{s.analogCount}/{s.counterCount} points{/snippet}
  <div class="form">
    <label
      >Link address
      <input
        class="n"
        type="number"
        min="0"
        max="65519"
        value={s.address}
        onchange={(e) => {
          dnp3Ui.outstation.address = num(e, 10);
          applyOutstationSettings();
        }}
      />
      <small class="err">{addressBad ? 'Must be 0–65519' : ''}</small></label
    >
    <label
      >Binary inputs
      <input
        class="n"
        type="number"
        min="0"
        max={limits.max}
        value={s.binaryCount}
        onchange={(e) => {
          dnp3Ui.outstation.binaryCount = Math.max(0, Math.min(limits.max, num(e)));
          applyOutstationSettings();
        }}
      />
    </label>
    <label
      >Analog inputs
      <input
        class="n"
        type="number"
        min="0"
        max={limits.max}
        value={s.analogCount}
        onchange={(e) => {
          dnp3Ui.outstation.analogCount = Math.max(0, Math.min(limits.max, num(e)));
          applyOutstationSettings();
        }}
      />
    </label>
    <label
      >Counters
      <input
        class="n"
        type="number"
        min="0"
        max={limits.max}
        value={s.counterCount}
        onchange={(e) => {
          dnp3Ui.outstation.counterCount = Math.max(0, Math.min(limits.max, num(e)));
          applyOutstationSettings();
        }}
      />
    </label>
    <label
      >Analog deadband
      <input
        class="n"
        type="number"
        min="0"
        value={s.deadband}
        onchange={(e) => {
          dnp3Ui.outstation.deadband = Math.max(0, num(e));
          applyOutstationSettings();
        }}
      />
      <small class="hint">smaller changes make no event</small>
    </label>
    <label
      >Event buffer (events)
      <input
        class="n"
        type="number"
        min="1"
        max={limits.max}
        value={s.maxEvents}
        onchange={(e) => {
          dnp3Ui.outstation.maxEvents = Math.max(1, Math.min(limits.max, num(e, 100)));
          applyOutstationSettings();
        }}
      />
      <small class="hint">full: IIN “event overflow”</small>
    </label>
  </div>
  <div class="classes">
    {#each [['binary', 'Binary events'], ['analog', 'Analog events'], ['counter', 'Counter events']] as const as [kind, label] (kind)}
      <div class="cls">
        <span class="muted">{label}</span>
        <Tabs
          {label}
          variant="chips"
          value={s.classes[kind]}
          onchange={(v) => {
            dnp3Ui.outstation.classes[kind] = v as 0 | 1 | 2 | 3;
            applyOutstationSettings();
          }}
          items={CLASS_ITEMS}
        />
      </div>
    {/each}
  </div>
  <div class="row">
    {#if simRun.running}
      <button type="button" onclick={stopSim}><Icon name="stop" /> Stop</button>
      <span class="live" aria-live="polite">● Answering as outstation {s.address}</span>
    {:else}
      <button type="button" class="primary" disabled={!connected || addressBad} onclick={start}
        ><Icon name="play_arrow" /> Start outstation</button
      >
      {#if !connected}<span class="muted">Connect a port, or open a Demo port.</span>{/if}
    {/if}
  </div>
</Collapsible>

<Collapsible id="dnp3.sim.status" title="Status">
  {#snippet summary()}{st.answered} answered · events {pending[1]}/{pending[2]}/{pending[3]}{/snippet}
  <dl class="stats">
    <div>
      <dt>Frames heard</dt>
      <dd>{st.frames}</dd>
    </div>
    <div>
      <dt>Answered</dt>
      <dd>{st.answered}</dd>
    </div>
    <div>
      <dt>Ignored</dt>
      <dd>{st.ignored}</dd>
    </div>
    <div>
      <dt>Bad CRC</dt>
      <dd class:bad={st.badCrc > 0}>{st.badCrc}</dd>
    </div>
    <div>
      <dt>Events waiting</dt>
      <dd>class 1: {pending[1]} · class 2: {pending[2]} · class 3: {pending[3]}</dd>
    </div>
    <div>
      <dt>Restart bit</dt>
      <dd>{simRun.restart ? 'set' : 'cleared'}</dd>
    </div>
  </dl>
  <div class="row">
    <button
      type="button"
      onclick={simulateRestart}
      title="Set the “device restart” IIN bit, as after a reboot"
      ><Icon name="restart_alt" /> Simulate restart</button
    >
    <button type="button" onclick={clearEvents}
      ><Icon name="delete_sweep" /> Drop pending events</button
    >
  </div>
</Collapsible>

<Collapsible id="dnp3.sim.points" title="Points">
  {#snippet summary()}edit values; changes become events{/snippet}
  {#if rows.binary.length}
    <h4>Binary inputs <span class="muted">(group 1, events group 2)</span></h4>
    <div class="cells">
      {#each rows.binary as v, i (i)}
        <button
          type="button"
          class="bin"
          class:on={v}
          aria-pressed={v}
          onclick={() => setBinary(i, !v)}
        >
          <span class="idx">{i}</span>
          <span>{v ? 'ON' : 'OFF'}</span>
        </button>
      {/each}
    </div>
  {/if}
  {#each [['analog', 'Analog inputs', '(group 30, events group 32)', rows.analog], ['counter', 'Counters', '(group 20, events group 22)', rows.counters]] as const as [kind, title, note, list] (kind)}
    {#if list.length}
      <h4>{title} <span class="muted">{note}</span></h4>
      <table>
        <thead><tr><th>#</th><th>Value</th><th>Source</th><th></th></tr></thead>
        <tbody>
          {#each list as v, i (i)}
            {@const g = generatorOf(kind, i, simRun.version)}
            <tr>
              <td class="mono">{i}</td>
              <td>
                <input
                  class="val mono"
                  type="number"
                  value={v}
                  disabled={!!g}
                  aria-label={`${title} ${i}`}
                  onchange={(e) =>
                    kind === 'analog' ? setAnalog(i, num(e)) : setCounter(i, num(e))}
                />
              </td>
              <td>
                <select
                  value={g?.shape ?? ''}
                  aria-label={`Source of ${title} ${i}`}
                  onchange={(e) => shapeChanged(kind, i, e.currentTarget.value)}
                >
                  {#each SHAPES as [value, label] (value)}<option {value}>{label}</option>{/each}
                </select>
              </td>
              <td class="gen">
                {#if g}
                  <label
                    >min <input
                      class="g mono"
                      type="number"
                      value={g.min}
                      onchange={(e) => genField(kind, i, 'min', num(e))}
                    /></label
                  >
                  <label
                    >max <input
                      class="g mono"
                      type="number"
                      value={g.max}
                      onchange={(e) => genField(kind, i, 'max', num(e))}
                    /></label
                  >
                  <label
                    >period <input
                      class="g mono"
                      type="number"
                      min="0.1"
                      step="0.5"
                      value={g.periodS}
                      onchange={(e) =>
                        genField(kind, i, 'periodS', Number(e.currentTarget.value) || 10)}
                    /> s</label
                  >
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  {/each}
  {#if !rows.binary.length && !rows.analog.length && !rows.counters.length}
    <p class="muted">The database is empty: raise a point count above.</p>
  {/if}
</Collapsible>

<Collapsible id="dnp3.sim.log" title="Activity">
  {#snippet summary()}{rows.log.length} exchanges{/snippet}
  {#if rows.log.length === 0}
    <p class="muted">Nothing answered yet.</p>
  {:else}
    <table>
      <thead><tr><th>Request</th><th>Response</th></tr></thead>
      <tbody>
        {#each rows.log as l, i (l.at + ':' + i)}
          <tr><td class="mono small">{l.request}</td><td class="mono small">{l.response}</td></tr>
        {/each}
      </tbody>
    </table>
  {/if}
</Collapsible>

<style>
  .form {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
    gap: 0.5rem 1rem;
  }
  .form label {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    font-size: 0.9em;
    color: var(--muted);
  }
  .n {
    width: 100%;
    color: var(--text);
  }
  small {
    min-height: 1em;
    font-size: 0.8em;
  }
  .hint {
    color: var(--muted);
  }
  .err {
    color: var(--err);
  }
  .classes {
    display: flex;
    gap: 1.4rem;
    flex-wrap: wrap;
  }
  .cls {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.9em;
  }
  .row {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .live {
    color: var(--ok);
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1.6rem;
    margin: 0;
  }
  .stats div {
    display: flex;
    flex-direction: column;
  }
  dt {
    color: var(--muted);
    font-size: 0.8em;
  }
  dd {
    margin: 0;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  dd.bad {
    color: var(--err);
  }
  h4 {
    margin: 0.4rem 0 0.2rem;
    font-size: 0.95em;
  }
  .cells {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr));
    gap: 0.35rem;
  }
  .bin {
    justify-content: space-between;
  }
  .bin.on {
    background: color-mix(in srgb, var(--ok) 25%, var(--panel-2));
    border-color: var(--ok);
    font-weight: 600;
  }
  .idx {
    color: var(--muted);
  }
  table {
    border-collapse: collapse;
  }
  th,
  td {
    text-align: left;
    padding: 0.15rem 0.8rem 0.15rem 0;
    vertical-align: middle;
  }
  th {
    color: var(--muted);
    font-weight: 500;
    font-size: 0.85em;
  }
  .val {
    width: 9rem;
  }
  .g {
    width: 5.5rem;
  }
  .gen {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
    font-size: 0.85em;
    color: var(--muted);
  }
  .small {
    font-size: 0.82em;
  }
</style>
