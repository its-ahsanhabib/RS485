<script lang="ts">
  import Icon from '../../ui/Icon.svelte';
  import { onDestroy } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { getDb } from '../../store/db';
  import { liveQueryState } from '../../store/live.svelte';
  import { validateCustomProtocolJson } from '../../store/exportImport';
  import { customState } from '../../store/customProtocols.svelte';
  import {
    compileCustomProtocol,
    customTemplate,
    type CustomProtocolDef,
  } from '../../protocols/custom';
  import { coerceFields, defaultRaw } from '../../protocols/schemaForm';
  import { formatHex, parseHex } from '../../util/hex';
  import { exportToFile, afterDataChange } from '../../app/libraryActions';
  import { askConfirm } from '../../ui/confirm.svelte';
  import { toast } from '../../ui/toasts.svelte';
  import HexView from '../../ui/HexView.svelte';

  const defs = liveQueryState(() => getDb().customProtocols.toArray(), [] as CustomProtocolDef[]);
  onDestroy(defs.destroy);

  const selected = new SvelteSet<string>();
  let text = $state(JSON.stringify(customTemplate(), null, 2));
  let editingId = $state<string | null>(null);
  let tryHex = $state('');

  const check = $derived(validateCustomProtocolJson(text));
  const plugin = $derived(check.def ? compileCustomProtocol(check.def) : null);
  const sample = $derived.by(() => {
    if (!plugin) return null;
    const { fields, errors } = coerceFields(plugin.fieldsSchema, defaultRaw(plugin.fieldsSchema));
    if (Object.keys(errors).length) return null;
    try {
      return plugin.build(fields);
    } catch {
      return null;
    }
  });
  const decoded = $derived.by(() => {
    if (!plugin || tryHex.trim() === '') return null;
    const r = parseHex(tryHex);
    if (r.error) return { error: r.error };
    return { bytes: r.bytes, parsed: plugin.parse(r.bytes) };
  });
  const frameBytes = $derived(sample?.length ?? null);

  function load(def: CustomProtocolDef) {
    text = JSON.stringify(def, null, 2);
    editingId = def.id;
    tryHex = '';
  }
  function fresh() {
    text = JSON.stringify(customTemplate(), null, 2);
    editingId = null;
    tryHex = '';
  }
  function format() {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      toast('error', 'Fix the JSON first: it can only be formatted when it parses.');
    }
  }

  async function save() {
    const def = check.def;
    if (!def) return;
    const exists = defs.value.some((d) => d.id === def.id);
    if (exists && editingId !== def.id) {
      if (
        !(await askConfirm(`A protocol with the id "${def.id}" already exists. Replace it?`, {
          confirmLabel: 'Replace',
          danger: true,
        }))
      )
        return;
    }
    await getDb().customProtocols.put($state.snapshot(def));
    editingId = def.id;
    toast('success', `Saved "${def.name}". It now appears in the Builder's protocol list.`);
    afterDataChange();
  }

  async function remove(def: CustomProtocolDef) {
    const used = await getDb().packets.where('protocol').equals(def.id).count();
    const msg = used
      ? `Delete "${def.name}"? ${used} saved packet${used === 1 ? ' uses' : 's use'} it; ${used === 1 ? 'it' : 'they'} will stay in the library but can't be edited or decoded until the protocol is back.`
      : `Delete the protocol "${def.name}"?`;
    if (!(await askConfirm(msg, { confirmLabel: 'Delete', danger: true }))) return;
    await getDb().customProtocols.delete(def.id);
    selected.delete(def.id);
    if (editingId === def.id) editingId = null;
    toast('success', `Deleted "${def.name}".`);
    afterDataChange();
  }

  const framingText = (d: CustomProtocolDef) =>
    d.framing.type === 'fixed'
      ? `fixed ${d.framing.length} bytes`
      : d.framing.type === 'delimiter'
        ? 'delimited'
        : `gap${d.framing.gapMs ? ` ${d.framing.gapMs} ms` : ''}`;
  const picked = $derived(defs.value.filter((d) => selected.has(d.id)).map((d) => d.id));
</script>

<div class="panel">
  <p class="muted intro">
    Describe a protocol in JSON (framing, header, fields, checksum) and the Builder form, frame
    builder and decoder are generated from it. Saved protocols appear in the Builder's protocol list
    and travel with exports.
  </p>

  <div class="bulk">
    <span class="muted"
      >{defs.value.length} protocol{defs.value.length === 1 ? '' : 's'} · {picked.length} selected</span
    >
    <span class="spacer"></span>
    <button
      type="button"
      disabled={!picked.length}
      onclick={() =>
        void exportToFile(
          { customProtocols: picked },
          `${picked.length} protocol${picked.length === 1 ? '' : 's'}`,
        )}>Export selected</button
    >
  </div>

  {#if defs.value.length}
    <ul class="list">
      {#each defs.value as d (d.id)}
        <li class="item" class:sel={editingId === d.id}>
          <input
            type="checkbox"
            aria-label={`Select ${d.name}`}
            checked={selected.has(d.id)}
            onchange={(e) => (e.currentTarget.checked ? selected.add(d.id) : selected.delete(d.id))}
          />
          <div class="main">
            <strong>{d.name}</strong> <code class="mono">{d.id}</code>
            <div class="muted">
              {framingText(d)} · {d.fields.length} field{d.fields.length === 1
                ? ''
                : 's'}{d.checksum && d.checksum.type !== 'none' ? ` · ${d.checksum.type}` : ''}
            </div>
            {#if customState.problems[d.id]}<div class="err">
                Not loaded: {customState.problems[d.id]![0]}
              </div>{/if}
          </div>
          <button type="button" onclick={() => load(d)}><Icon name="edit" /> Edit</button>
          <button type="button" onclick={() => void remove(d)}><Icon name="delete" /> Delete</button
          >
        </li>
      {/each}
    </ul>
  {:else}
    <p class="empty">No custom protocols yet. The editor below starts from a working example.</p>
  {/if}

  <div class="editor">
    <div class="edhead">
      <h3>{editingId ? `Editing “${editingId}”` : 'New protocol'}</h3>
      <span class="spacer"></span>
      <button type="button" onclick={fresh}><Icon name="add" /> New from template</button>
      <button type="button" onclick={format}><Icon name="data_object" /> Format</button>
      <button type="button" class="primary" disabled={!check.def} onclick={() => void save()}
        ><Icon name="save" /> Save protocol</button
      >
    </div>
    <textarea
      class="mono"
      rows="22"
      bind:value={text}
      spellcheck="false"
      aria-label="Protocol definition (JSON)"
      aria-invalid={check.def ? undefined : 'true'}
    ></textarea>

    {#if check.def}
      <p class="ok" role="status">
        ✓ Valid{frameBytes ? ` · a frame is ${frameBytes} bytes` : ''}. Fields: {check.def.fields
          .map((f) => f.name)
          .join(', ') || '(none)'}.
      </p>
    {:else}
      <ul class="errors" role="alert">
        {#each check.errors as e, i (i)}<li>{e}</li>{/each}
      </ul>
    {/if}

    {#if plugin}
      <details class="try" open>
        <summary>Try it: build and decode a frame with this definition</summary>
        <div class="tryrow">
          <button
            type="button"
            disabled={!sample}
            onclick={() => (tryHex = sample ? formatHex(sample) : '')}
            ><Icon name="add" /> Insert a sample frame</button
          >
          <input
            class="mono grow"
            type="text"
            bind:value={tryHex}
            placeholder="Paste hex bytes, e.g. AA 55 01 01 00 00 00 00 …"
            aria-label="Frame bytes to decode"
            spellcheck="false"
          />
        </div>
        {#if decoded}
          {#if 'error' in decoded}
            <p class="err">{decoded.error}</p>
          {:else}
            <HexView bytes={decoded.bytes} spans={decoded.parsed.spans} label="Decoded frame" />
            <p class:ok={decoded.parsed.valid} class:err={!decoded.parsed.valid}>
              {decoded.parsed.valid ? '✓ ' : '✗ '}{decoded.parsed.summary}
            </p>
          {/if}
        {/if}
      </details>
    {/if}
  </div>
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  .intro {
    margin: 0;
  }
  .muted {
    color: var(--muted);
  }
  .bulk,
  .edhead,
  .tryrow {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .spacer {
    flex: 1;
  }
  .empty {
    color: var(--muted);
    padding: 0.8rem;
    border: 1px dashed var(--border);
    border-radius: var(--radius);
    margin: 0;
  }
  .list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .item {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    padding: 0.5rem 0.75rem;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .item.sel {
    border-color: var(--accent);
  }
  .main {
    flex: 1;
    min-width: 0;
  }
  .editor {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.7rem 0.9rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  h3 {
    margin: 0;
  }
  textarea {
    width: 100%;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.5rem;
    font-size: 13px;
    resize: vertical;
    tab-size: 2;
  }
  textarea[aria-invalid='true'] {
    border-color: var(--err);
  }
  .ok {
    color: var(--ok);
    margin: 0;
  }
  .err {
    color: var(--err);
    margin: 0;
  }
  .errors {
    margin: 0;
    padding-left: 1.2rem;
    color: var(--err);
    font-size: 0.9em;
  }
  .try summary {
    cursor: pointer;
    font-weight: 600;
  }
  .grow {
    flex: 1;
    min-width: 14rem;
  }
</style>
