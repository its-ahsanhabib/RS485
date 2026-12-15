<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '../../app/state.svelte';
  import { setShortcuts } from '../../app/shortcuts';
  import Collapsible from '../../ui/Collapsible.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { toast } from '../../ui/toasts.svelte';
  import { validateMasterConfig, type PointState } from './master';
  import { dnp3Ui, getMaster, masterRun, pollNow, startMaster, stopMaster } from './dnp3.svelte';
  import { flagText } from './format';

  const cfg = $derived(dnp3Ui.master);
  const problems = $derived(validateMasterConfig(cfg));
  const connected = $derived(app.port.status === 'connected');
  const num = (e: Event, d = 0) => {
    const v = Number((e.currentTarget as HTMLInputElement).value);
    return Number.isFinite(v) ? Math.round(v) : d;
  };

  function start() {
    const err = startMaster();
    if (err) toast('error', err);
  }

  onMount(() =>
    setShortcuts({
      run: () => {
        if (!masterRun.running) start();
      },
      pause: () => void stopMaster(),
    }),
  );

  // Redraw on `version`; read the engine's tables inside.
  const view = $derived.by(() => {
    void masterRun.version;
    const m = getMaster();
    const now = performance.now();
    return {
      now,
      binary: m?.pointsOf('binary') ?? [],
      analog: m?.pointsOf('analog') ?? [],
      counter: m?.pointsOf('counter') ?? [],
      events: m ? m.events.toArray().slice(-100).reverse() : [],
      t0: 0,
    };
  });
  const fresh = (p: PointState) => p.changedAt !== null && view.now - p.changedAt < 700;
  const show = (v: number | boolean) => (typeof v === 'boolean' ? (v ? 'ON' : 'OFF') : String(v));
  const st = $derived(masterRun.stats);
  const ms = (v: number | null) => (v === null ? '–' : `${v.toFixed(1)} ms`);
</script>

<Collapsible id="dnp3.master.setup" title="Connection and schedule">
  {#snippet summary()}outstation {cfg.outstation} · integrity {cfg.integrityMs / 1000}s · events {cfg.eventMs /
      1000}s{/snippet}
  <div class="form">
    <label
      >Outstation address
      <input
        class="n"
        type="number"
        min="0"
        max="65519"
        value={cfg.outstation}
        onchange={(e) => (dnp3Ui.master.outstation = num(e, 10))}
      />
      <small class="err">{problems.outstation ?? ''}</small></label
    >
    <label
      >Master address
      <input
        class="n"
        type="number"
        min="0"
        max="65519"
        value={cfg.master}
        onchange={(e) => (dnp3Ui.master.master = num(e, 1))}
      />
      <small class="err">{problems.master ?? ''}</small></label
    >
    <label
      >Integrity poll every (ms)
      <input
        class="n"
        type="number"
        min="0"
        step="1000"
        value={cfg.integrityMs}
        onchange={(e) => (dnp3Ui.master.integrityMs = num(e))}
      />
      <small class={problems.integrityMs ? 'err' : 'hint'}
        >{problems.integrityMs ?? '0 = once, at the start'}</small
      ></label
    >
    <label
      >Event poll every (ms)
      <input
        class="n"
        type="number"
        min="0"
        step="100"
        value={cfg.eventMs}
        onchange={(e) => (dnp3Ui.master.eventMs = num(e))}
      />
      <small class={problems.eventMs ? 'err' : 'hint'}
        >{problems.eventMs ?? '0 = only when the IIN asks'}</small
      ></label
    >
    <label
      >Timeout (ms)
      <input
        class="n"
        type="number"
        min="50"
        step="50"
        value={cfg.timeoutMs}
        onchange={(e) => (dnp3Ui.master.timeoutMs = num(e, 1000))}
      />
      <small class="err">{problems.timeoutMs ?? ''}</small></label
    >
    <label
      >Retries
      <input
        class="n"
        type="number"
        min="0"
        max="10"
        value={cfg.retries}
        onchange={(e) => (dnp3Ui.master.retries = num(e, 1))}
      />
      <small class="err">{problems.retries ?? ''}</small></label
    >
  </div>
  <div class="checks">
    <span class="muted">Event classes:</span>
    {#each [1, 2, 3] as const as n (n)}
      <label class="check"
        ><input type="checkbox" bind:checked={dnp3Ui.master.classes[n]} /> Class {n}</label
      >
    {/each}
    <label class="check" title="Poll for events at once when the IIN says a class has some"
      ><input type="checkbox" bind:checked={dnp3Ui.master.eventOnIin} /> Poll when the IIN asks</label
    >
    <label
      class="check"
      title="Write 'restart cleared' when the outstation reports a restart, then do an integrity poll"
      ><input type="checkbox" bind:checked={dnp3Ui.master.clearRestart} /> Clear the restart bit</label
    >
  </div>
  <div class="row">
    {#if masterRun.running}
      <button type="button" onclick={() => void stopMaster()}><Icon name="stop" /> Stop</button>
      <button type="button" onclick={pollNow}><Icon name="refresh" /> Integrity poll now</button>
      <span class="live" aria-live="polite">● Polling outstation {cfg.outstation}</span>
    {:else}
      <button
        type="button"
        class="primary"
        disabled={!connected || Object.keys(problems).length > 0}
        onclick={start}><Icon name="play_arrow" /> Start polling</button
      >
      {#if !connected}<span class="muted"
          >Connect a port, or open the “Demo: DNP3 outstation” port.</span
        >
      {:else if masterRun.finished}<span class="muted"
          >Done: nothing else was scheduled (both intervals are 0).</span
        >{/if}
    {/if}
  </div>
  {#if masterRun.error}<p class="err" role="alert">Stopped: {masterRun.error}</p>{/if}
</Collapsible>

<Collapsible id="dnp3.master.stats" title="Statistics">
  {#snippet summary()}{st.ok} ok · {st.timeouts} timeouts · {st.eventsReceived} events{/snippet}
  <dl class="stats">
    <div>
      <dt>Requests</dt>
      <dd>{st.requests}</dd>
    </div>
    <div>
      <dt>Answered</dt>
      <dd>{st.ok}</dd>
    </div>
    <div>
      <dt>Timeouts</dt>
      <dd class:bad={st.timeouts > 0}>{st.timeouts}</dd>
    </div>
    <div>
      <dt>IIN errors</dt>
      <dd class:bad={st.iinErrors > 0}>{st.iinErrors}</dd>
    </div>
    <div>
      <dt>Integrity polls</dt>
      <dd>{st.integrityPolls}</dd>
    </div>
    <div>
      <dt>Event polls</dt>
      <dd>{st.eventPolls}</dd>
    </div>
    <div>
      <dt>Events received</dt>
      <dd>{st.eventsReceived}</dd>
    </div>
    <div>
      <dt>CONFIRMs sent</dt>
      <dd>{st.confirmsSent}</dd>
    </div>
    <div>
      <dt>Restarts seen</dt>
      <dd>{st.restartsSeen}</dd>
    </div>
    <div>
      <dt>Last / avg answer</dt>
      <dd>{ms(st.lastRoundTripMs)} / {ms(st.avgRoundTripMs)}</dd>
    </div>
  </dl>
  <p class="iin">
    <span class="muted">IIN of the last answer:</span>
    {#if st.iin.length}{#each st.iin as n (n)}<span class="chip">{n}</span>{/each}{:else}none{/if}
  </p>
</Collapsible>

<Collapsible id="dnp3.master.points" title="Points">
  {#snippet summary()}{view.binary.length} binary · {view.analog.length} analog · {view.counter
      .length} counters{/snippet}
  {#if view.binary.length + view.analog.length + view.counter.length === 0}
    <p class="muted">Nothing yet. Values appear after the first integrity poll.</p>
  {/if}
  {#each [['Binary inputs', view.binary], ['Analog inputs', view.analog], ['Counters', view.counter]] as const as [label, pts] (label)}
    {#if pts.length}
      <h4>{label}</h4>
      <div class="cells">
        {#each pts as p (p.index)}
          <div class="cell" class:changed={fresh(p)} class:on={p.value === true}>
            <span class="idx">{p.index}</span>
            <span class="val mono">{show(p.value)}</span>
            <span class="fl" title={flagText(p.kind, p.flags, true)}
              >{flagText(p.kind, p.flags)}</span
            >
          </div>
        {/each}
      </div>
    {/if}
  {/each}
</Collapsible>

<Collapsible id="dnp3.master.events" title="Events">
  {#snippet summary()}{view.events.length} in the log{/snippet}
  {#if view.events.length === 0}
    <p class="muted">
      No events received yet. They arrive in event polls and in the integrity poll.
    </p>
  {:else}
    <table>
      <thead><tr><th>#</th><th>Type</th><th>Point</th><th>Value</th><th>Flags</th></tr></thead>
      <tbody>
        {#each view.events as e, i (e.t + ':' + e.kind + e.index + ':' + i)}
          <tr>
            <td class="mono">{view.events.length - i}</td>
            <td>{e.kind}</td>
            <td class="mono">{e.index}</td>
            <td class="mono">{show(e.value)}</td>
            <td>{flagText(e.kind, e.flags)}</td>
          </tr>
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
    margin: 0;
  }
  .checks,
  .row {
    display: flex;
    gap: 1rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .row {
    gap: 0.6rem;
  }
  .check {
    display: inline-flex;
    gap: 0.35rem;
    align-items: center;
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
  .iin {
    margin: 0;
    display: flex;
    gap: 0.4rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .chip {
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0 0.6rem;
    font-size: 0.85em;
  }
  h4 {
    margin: 0.4rem 0 0.2rem;
    font-size: 0.95em;
  }
  .cells {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
    gap: 0.35rem;
  }
  .cell {
    display: grid;
    grid-template-columns: 1.8rem 1fr;
    grid-template-rows: auto auto;
    column-gap: 0.4rem;
    padding: 0.25rem 0.5rem;
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    transition: background-color 0.7s;
  }
  .cell.changed {
    background: color-mix(in srgb, var(--accent) 30%, var(--panel-2));
    transition: none;
  }
  .cell.on .val {
    color: var(--ok);
  }
  .idx {
    grid-row: span 2;
    color: var(--muted);
    align-self: center;
  }
  .val {
    font-weight: 600;
  }
  .fl {
    font-size: 0.75em;
    color: var(--muted);
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  th,
  td {
    text-align: left;
    padding: 0.2rem 0.8rem 0.2rem 0;
  }
  th {
    color: var(--muted);
    font-weight: 500;
    font-size: 0.85em;
  }
</style>
