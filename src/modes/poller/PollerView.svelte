<script lang="ts">
  import Tabs from '../../ui/Tabs.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { setShortcuts } from '../../app/shortcuts';
  import { onDestroy, onMount } from 'svelte';
  import { app } from '../../app/state.svelte';
  import { getDb } from '../../store/db';
  import { liveQueryState } from '../../store/live.svelte';
  import { newId } from '../../util/id';
  import type { PollJob, RegisterMap } from '../../store/types';
  import { layoutRows, formatModicon } from '../../decode/registerMap';
  import {
    DEFAULT_MAX_COILS,
    DEFAULT_MAX_REGISTERS,
    defaultJob,
    maxPerRequestLimit,
    planChunks,
    validatePollJob,
  } from './pollEngine';
  import { buildRow } from './pollRows';
  import { getPoller, pollRun, pollUi, startPolling, stopPolling, pollMap } from './poller.svelte';
  import VirtualList from '../../ui/VirtualList.svelte';
  import RegisterMapEditor from './RegisterMapEditor.svelte';
  import { askConfirm } from '../../ui/confirm.svelte';
  import { toast } from '../../ui/toasts.svelte';
  import { afterDataChange } from '../../app/libraryActions';

  const jobs = liveQueryState(() => getDb().pollJobs.toArray(), [] as PollJob[]);
  const maps = liveQueryState(() => getDb().registerMaps.toArray(), [] as RegisterMap[]);
  onDestroy(() => {
    jobs.destroy();
    maps.destroy();
  });

  const draft = $derived(pollUi.draft);
  const errors = $derived(validatePollJob(draft));
  const valid = $derived(Object.keys(errors).length === 0);
  const connected = $derived(app.port.status === 'connected');
  const saved = $derived(jobs.value.find((j) => j.id === draft.id) ?? null);
  const dirty = $derived(
    !saved ||
      JSON.stringify({ ...defaultJob(), ...saved }) !==
        JSON.stringify({ ...defaultJob(), ...$state.snapshot(draft) }),
  );
  const plan = $derived(
    valid
      ? planChunks(draft.start, draft.count, draft.maxPerRequest ?? maxPerRequestLimit(draft.fc))
      : [],
  );

  function selectJob(id: string) {
    const j = jobs.value.find((x) => x.id === id);
    pollUi.draft = j
      ? { ...defaultJob(), ...structuredClone($state.snapshot(j)) }
      : { ...defaultJob() };
  }

  function onFcChange(fc: number) {
    const wasDefault = draft.maxPerRequest === maxPerRequestLimit(draft.fc);
    draft.fc = fc as 1 | 2 | 3 | 4;
    if (wasDefault) draft.maxPerRequest = maxPerRequestLimit(fc as 1 | 2 | 3 | 4);
  }

  async function saveJob(asNew = false) {
    if (!valid) return;
    const data: PollJob = { ...$state.snapshot(draft), registerMapId: draft.registerMapId ?? null };
    if (asNew || !data.id) data.id = newId();
    data.name = data.name.trim() || 'Poll job';
    await getDb().pollJobs.put(data);
    pollUi.draft.id = data.id;
    pollUi.draft.name = data.name;
    toast('success', `Saved poll job "${data.name}".`);
    afterDataChange();
  }

  async function deleteJob() {
    if (!saved) return;
    if (
      !(await askConfirm(`Delete the poll job "${saved.name}"?`, {
        confirmLabel: 'Delete',
        danger: true,
      }))
    )
      return;
    await getDb().pollJobs.delete(saved.id);
    pollUi.draft.id = '';
    toast('success', 'Poll job deleted.');
    afterDataChange();
  }

  function start() {
    const err = startPolling($state.snapshot(draft));
    if (err) toast('error', err);
  }

  // ---- results grid ----
  const layout = $derived(
    pollRun.job
      ? layoutRows(
          pollRun.job.start,
          pollRun.job.count,
          pollMap.entries,
          pollRun.job.slave,
          pollRun.job.table,
        )
      : [],
  );
  function rowAt(i: number, _version: number) {
    const p = getPoller();
    const l = layout[i];
    if (!p || !l || !pollRun.job) return null;
    return buildRow(l, p.store, pollRun.job.table, pollRun.now, performance.timeOrigin);
  }
  const st = $derived(pollRun.stats);
  const ms = (v: number | null) => (v === null ? '–' : `${v.toFixed(1)} ms`);
  const ADDR_HEAD = $derived(
    pollRun.job ? formatModicon(pollRun.job.table, 0).charAt(0) + 'xxxx' : '',
  );

  // Keyboard shortcuts for this page (Ctrl+Enter, Alt+P, Alt+C); removed when the page closes.
  onMount(() =>
    setShortcuts({
      run: () => {
        if (!pollRun.running && valid) start();
      },
      pause: () => void stopPolling(),
    }),
  );
</script>

<section class="poller">
  <h2>Bulk poller</h2>
  {#if app.port.modbusTcp}
    <p class="muted">
      Framing: <strong>Modbus TCP</strong> (set when connecting). The slave address is the unit id.
    </p>
  {/if}

  <div class="card">
    <div class="jobbar">
      <label>
        Saved jobs
        <select
          value={draft.id}
          onchange={(e) => selectJob(e.currentTarget.value)}
          aria-label="Saved poll jobs"
        >
          <option value="">(new job)</option>
          {#each jobs.value as j (j.id)}<option value={j.id}>{j.name}</option>{/each}
        </select>
      </label>
      <button type="button" disabled={!valid} onclick={() => void saveJob(false)}>
        {saved ? 'Save' : 'Save job'}
      </button>
      {#if saved}<button type="button" disabled={!valid} onclick={() => void saveJob(true)}
          ><Icon name="save_as" /> Save as new</button
        >{/if}
      {#if saved}<button type="button" onclick={() => void deleteJob()}
          ><Icon name="delete" /> Delete</button
        >{/if}
      {#if dirty}<span class="muted">{saved ? 'unsaved changes' : 'not saved to the library'}</span
        >{/if}
    </div>

    <div class="form">
      <label class="wide">Name <input type="text" bind:value={draft.name} /></label>
      <label
        >Slave <input
          type="number"
          min="1"
          max="255"
          bind:value={draft.slave}
          aria-invalid={errors.slave ? 'true' : undefined}
        /><small class="err">{errors.slave ?? ''}</small></label
      >
      <div class="fc">
        <span class="lbl">Function</span>
        <Tabs
          label="Function"
          variant="chips"
          value={draft.fc}
          onchange={onFcChange}
          items={[
            { value: 1, label: '01 Coils' },
            { value: 2, label: '02 Discrete inputs' },
            { value: 3, label: '03 Holding registers' },
            { value: 4, label: '04 Input registers' },
          ]}
        />
        <small class="err">{errors.fc ?? ''}</small>
      </div>
      <label
        >Start address <input
          type="number"
          min="0"
          max="65535"
          bind:value={draft.start}
          aria-invalid={errors.start ? 'true' : undefined}
        /><small class="err">{errors.start ?? ''}</small></label
      >
      <label
        >Count <input
          type="number"
          min="1"
          max="65536"
          bind:value={draft.count}
          aria-invalid={errors.count ? 'true' : undefined}
        /><small class="err">{errors.count ?? ''}</small></label
      >
      <label>
        Max per request
        <input
          type="number"
          min="1"
          max={maxPerRequestLimit(draft.fc)}
          bind:value={draft.maxPerRequest}
          aria-invalid={errors.maxPerRequest ? 'true' : undefined}
        />
        <small class={errors.maxPerRequest ? 'err' : 'muted'}
          >{errors.maxPerRequest ??
            `default ${draft.fc <= 2 ? DEFAULT_MAX_COILS : DEFAULT_MAX_REGISTERS}`}</small
        >
      </label>
      <label
        >Interval (ms) <input
          type="number"
          min="0"
          step="100"
          bind:value={draft.intervalMs}
          aria-invalid={errors.intervalMs ? 'true' : undefined}
        /><small class="err">{errors.intervalMs ?? ''}</small></label
      >
      <label
        >Timeout (ms) <input
          type="number"
          min="10"
          step="10"
          bind:value={draft.timeoutMs}
          aria-invalid={errors.timeoutMs ? 'true' : undefined}
        /><small class="err">{errors.timeoutMs ?? ''}</small></label
      >
      <label
        >Retries <input
          type="number"
          min="0"
          max="10"
          bind:value={draft.retries}
          aria-invalid={errors.retries ? 'true' : undefined}
        /><small class="err">{errors.retries ?? ''}</small></label
      >
      <label>
        Register map
        <select
          value={draft.registerMapId ?? ''}
          onchange={(e) => (pollUi.draft.registerMapId = e.currentTarget.value || null)}
          aria-label="Register map"
        >
          <option value="">(none)</option>
          {#each maps.value as m (m.id)}<option value={m.id}>{m.name} ({m.entries.length})</option
            >{/each}
        </select>
      </label>
    </div>

    <div class="runbar">
      {#if pollRun.running}
        <button type="button" onclick={() => void stopPolling()}><Icon name="stop" /> Stop</button>
        <span class="running" aria-live="polite">● Polling · cycle {st.cycles + 1}</span>
      {:else}
        <button
          type="button"
          class="primary"
          disabled={!valid || !connected || !!app.port.readOnlyBy}
          onclick={start}><Icon name="play_arrow" /> Start polling</button
        >
        {#if !connected}<span class="muted"
            >Connect a port or open the Demo Modbus slave first.</span
          >{/if}
      {/if}
      {#if valid}
        <span class="muted">
          {draft.count}
          {draft.fc <= 2 ? 'bits' : 'registers'} → {plan.length} request{plan.length === 1
            ? ''
            : 's'} per cycle
          {#if plan.length > 1}({plan[0]?.count}{plan.length > 2
              ? ` × ${plan.length - 1}`
              : ''}{plan.length > 1 && plan[plan.length - 1]!.count !== plan[0]!.count
              ? `, last ${plan[plan.length - 1]!.count}`
              : ''}){/if}
        </span>
      {/if}
      {#if pollRun.error}<span class="err" role="alert">Stopped: {pollRun.error}</span>{/if}
    </div>
  </div>

  <div class="card stats" aria-label="Statistics">
    <div>
      <dt>Requests</dt>
      <dd>{st.requests}</dd>
    </div>
    <div>
      <dt>Responses</dt>
      <dd>{st.responses}</dd>
    </div>
    <div>
      <dt>Timeouts</dt>
      <dd class:bad={st.timeouts > 0}>{st.timeouts}</dd>
    </div>
    <div>
      <dt>CRC errors</dt>
      <dd class:bad={st.crcErrors > 0}>{st.crcErrors}</dd>
    </div>
    <div>
      <dt>Exceptions</dt>
      <dd class:bad={st.exceptions > 0}>{st.exceptions}</dd>
    </div>
    <div>
      <dt>Avg response</dt>
      <dd>{ms(st.avgResponseMs)}</dd>
    </div>
    <div>
      <dt>Min / max</dt>
      <dd>
        {st.minResponseMs === null
          ? '–'
          : `${st.minResponseMs.toFixed(0)} / ${st.maxResponseMs?.toFixed(0)} ms`}
      </dd>
    </div>
    <div>
      <dt>Cycles</dt>
      <dd>{st.cycles}</dd>
    </div>
    <div>
      <dt>Last cycle</dt>
      <dd>{ms(st.lastCycleMs)}</dd>
    </div>
  </div>

  <div class="card grid-card">
    {#if !pollRun.job}
      <p class="muted">Results appear here once polling starts.</p>
    {:else}
      <div class="ghead" role="row">
        <span>Address</span><span>{ADDR_HEAD}</span><span>Name</span><span>Raw</span><span
          >Value</span
        ><span>Unit</span><span>Updated</span><span></span>
      </div>
      <div class="gbody mono">
        <VirtualList count={layout.length} rowHeight={24} follow={false} label="Poll results">
          {#snippet row(i)}
            {@const r = rowAt(i, pollRun.version)}
            {#if r}
              <div class="grow" class:errrow={r.error}>
                <span class="num">{r.addr}{r.words > 1 ? `–${r.addr + r.words - 1}` : ''}</span>
                <span class="num">{r.modicon}</span>
                <span class="nm" title={r.name}>{r.name}</span>
                <span class="raw" title={r.raw}>{r.raw}</span>
                <span class="val" class:flash={r.flash}>{r.text}</span>
                <span class="unit">{r.unit}</span>
                <span class="upd">{r.updated}</span>
                <span class="flag" title={r.error ?? ''}>{r.error ? '⚠' : ''}</span>
              </div>
            {/if}
          {/snippet}
        </VirtualList>
      </div>
    {/if}
  </div>

  <RegisterMapEditor />
</section>

<style>
  .poller {
    padding: 0.75rem 1rem 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    max-width: 70rem;
  }
  h2 {
    margin: 0;
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.7rem 1rem;
  }
  .jobbar,
  .fc {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  .fc .lbl {
    font-size: 0.85em;
    color: var(--muted);
  }
  .runbar {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .jobbar label {
    display: inline-flex;
    gap: 0.35rem;
    align-items: center;
  }
  .form {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
    gap: 0.5rem 0.9rem;
    margin: 0.7rem 0;
  }
  .form label {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    font-size: 0.85em;
    color: var(--muted);
  }
  .form .wide {
    grid-column: span 2;
  }
  .form input,
  .form select {
    color: var(--text);
    font-size: 14px;
  }
  input[aria-invalid='true'] {
    border-color: var(--err);
  }
  small {
    min-height: 1em;
    font-size: 0.8em;
  }
  .err {
    color: var(--err);
  }
  .muted {
    color: var(--muted);
  }
  .running {
    color: var(--ok);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
    gap: 0.5rem 1rem;
  }
  .stats dt {
    color: var(--muted);
    font-size: 0.8em;
  }
  .stats dd {
    margin: 0;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .stats dd.bad {
    color: var(--err);
  }
  .grid-card {
    padding: 0;
    overflow: hidden;
  }
  .grid-card > .muted {
    padding: 0.7rem 1rem;
    margin: 0;
  }
  .ghead,
  .grow {
    display: grid;
    grid-template-columns:
      5.5rem 5rem minmax(7rem, 1.2fr) minmax(7rem, 11rem) minmax(8rem, 1fr)
      4rem 7rem 1.5rem;
    gap: 0.6rem;
    padding: 0 0.7rem;
    align-items: center;
  }
  .ghead {
    background: var(--panel-2);
    font-weight: 600;
    font-size: 0.85em;
    height: 1.9rem;
    border-bottom: 1px solid var(--border);
  }
  .gbody {
    height: min(26rem, 55vh);
    font-size: 13px;
  }
  .grow {
    height: 24px;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  }
  .grow > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .num {
    text-align: right;
  }
  .val {
    font-weight: 600;
    padding: 0 0.3rem;
    border-radius: 3px;
    transition: background-color 0.7s ease-out;
  }
  .val.flash {
    background: color-mix(in srgb, var(--accent) 45%, transparent);
    transition: none;
  }
  .errrow {
    background: color-mix(in srgb, var(--err) 10%, transparent);
  }
  .flag {
    color: var(--err);
  }
  .upd {
    color: var(--muted);
  }
</style>
