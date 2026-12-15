<script lang="ts">
  import Icon from '../../ui/Icon.svelte';
  import { pollMap, pollUi } from './poller.svelte';
  import { getDb } from '../../store/db';
  import { createRegisterMap } from '../../store/repo';
  import { parseRegisterMapCsv, registerMapToCsv } from '../../store/registerMapCsv';
  import { parseImport } from '../../store/exportImport';
  import { saveTextFile, timestampedName } from '../../store/fileIO';
  import { exportToFile } from '../../app/libraryActions';
  import {
    ENTRY_TYPES,
    TABLES,
    TABLE_FOR_READ_FC,
    entryWords,
    validateEntry,
  } from '../../decode/registerMap';
  import { WORD_ORDERS } from '../../decode/dataTypes';
  import type { RegisterMapEntry } from '../../store/types';
  import { askConfirm } from '../../ui/confirm.svelte';
  import { toast } from '../../ui/toasts.svelte';
  import { shareRecord } from '../../app/share.svelte';

  let fileInput: HTMLInputElement | undefined = $state();

  /** The selected map is gone (deleted elsewhere). */
  const missing = $derived(
    pollMap.id !== null && pollMap.name === '' && pollMap.entries.length === 0,
  );
  const WIDE = new Set(['u32', 'i32', 'f32', 'f64']);

  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

  async function modifyEntries(fn: (entries: RegisterMapEntry[]) => void): Promise<void> {
    const id = pollMap.id;
    if (!id) return;
    await getDb()
      .registerMaps.where('id')
      .equals(id)
      .modify((m) => fn(m.entries));
  }

  /** Remove optional fields that carry no information, so exports stay tidy. */
  function tidy(e: RegisterMapEntry): RegisterMapEntry {
    const out: RegisterMapEntry = { ...e };
    for (const k of ['wordOrder', 'scale', 'offset', 'unit', 'plot', 'length'] as const) {
      if (out[k] === undefined || (k === 'unit' && out[k] === '')) delete out[k];
    }
    if (out.type !== 'ascii') delete out.length;
    if (!WIDE.has(out.type)) delete out.wordOrder;
    return out;
  }

  /** Validate, then save one changed entry. On a bad value, put the old one back into the input. */
  async function patch(
    i: number,
    change: Partial<RegisterMapEntry>,
    input?: HTMLInputElement | HTMLSelectElement,
  ) {
    const cur = pollMap.entries[i];
    if (!cur) return;
    const next = tidy({ ...cur, ...change });
    const problems = validateEntry(next);
    if (problems.length) {
      toast('error', `Row ${i + 1}: ${problems[0]}`);
      if (input) {
        const k = Object.keys(change)[0] as keyof RegisterMapEntry;
        input.value = String(cur[k] ?? '');
      }
      return;
    }
    await modifyEntries((en) => {
      en[i] = next;
    });
  }

  function numInput(
    i: number,
    key: 'slave' | 'reg' | 'scale' | 'offset' | 'length',
    optional: boolean,
    ev: Event,
  ) {
    const el = ev.currentTarget as HTMLInputElement;
    const text = el.value.trim();
    if (text === '') {
      if (optional) return void patch(i, { [key]: undefined }, el);
      toast('error', `Row ${i + 1}: ${key} is required`);
      el.value = String(pollMap.entries[i]?.[key] ?? '');
      return;
    }
    const n = Number(text);
    if (!Number.isFinite(n)) {
      toast('error', `Row ${i + 1}: ${key} must be a number`);
      el.value = String(pollMap.entries[i]?.[key] ?? '');
      return;
    }
    void patch(i, { [key]: n }, el);
  }

  async function addEntry() {
    if (!pollMap.id) return;
    const last = pollMap.entries[pollMap.entries.length - 1];
    const table = TABLE_FOR_READ_FC[pollUi.draft.fc] ?? 'holding';
    const reg = last ? Math.min(65535, last.reg + entryWords(last)) : pollUi.draft.start;
    await modifyEntries((en) =>
      en.push({
        slave: last?.slave ?? pollUi.draft.slave,
        table: last?.table ?? table,
        reg,
        name: `Register ${reg}`,
        type: 'u16',
      }),
    );
  }

  async function removeEntry(i: number) {
    await modifyEntries((en) => void en.splice(i, 1));
  }

  async function renameMap(name: string) {
    if (pollMap.id)
      await getDb().registerMaps.update(pollMap.id, { name: name.trim() || 'Untitled map' });
  }

  async function newMap() {
    const m = await createRegisterMap(getDb(), 'New register map');
    pollUi.draft.registerMapId = m.id;
  }

  async function deleteMap() {
    const id = pollMap.id;
    if (!id) return;
    if (
      !(await askConfirm(
        `Delete the register map "${pollMap.name}" and its ${pollMap.entries.length} entries?`,
        { confirmLabel: 'Delete', danger: true },
      ))
    )
      return;
    await getDb().registerMaps.delete(id);
    pollUi.draft.registerMapId = null;
    toast('success', 'Register map deleted.');
  }

  async function exportCsv() {
    if (!pollMap.id) return;
    const name = pollMap.name.replace(/[^\w.-]+/g, '_') || 'register-map';
    const r = await saveTextFile(
      timestampedName(name, 'csv'),
      registerMapToCsv({
        id: pollMap.id,
        name: pollMap.name,
        entries: $state.snapshot(pollMap.entries),
      }),
      'text/csv',
    );
    if (r === 'saved') toast('success', 'Register map exported as CSV.');
  }

  async function importFile(file: File | undefined | null) {
    if (!file) return;
    try {
      const text = await file.text();
      const base = file.name.replace(/\.[^.]+$/, '') || 'Imported map';
      if (/\.csv$/i.test(file.name)) {
        const r = parseRegisterMapCsv(text);
        if (r.errors.length) {
          toast(
            'error',
            `Could not import ${file.name}:\n${r.errors.slice(0, 6).join('\n')}${r.errors.length > 6 ? `\n…and ${r.errors.length - 6} more` : ''}`,
          );
          return;
        }
        const m = await createRegisterMap(getDb(), base, r.entries);
        pollUi.draft.registerMapId = m.id;
        toast('success', `Imported ${r.entries.length} entries as "${base}".`);
        return;
      }
      const parsed = parseImport(text);
      if (!parsed.ok) {
        toast('error', `Could not import ${file.name}:\n${parsed.errors.slice(0, 6).join('\n')}`);
        return;
      }
      const maps = parsed.doc.registerMaps ?? [];
      if (!maps.length) {
        toast('error', `${file.name} contains no register maps.`);
        return;
      }
      let first: string | null = null;
      for (const m of maps) {
        // always a new id: this button adds maps; the Library page does id-aware merging
        const copy = await createRegisterMap(getDb(), m.name, structuredClone(m.entries));
        first ??= copy.id;
      }
      pollUi.draft.registerMapId = first;
      toast('success', `Imported ${maps.length} register map${maps.length === 1 ? '' : 's'}.`);
    } catch (e) {
      toast('error', `Import failed: ${msg(e)}`);
    }
  }

  const problemsFor = (e: RegisterMapEntry) => validateEntry(e);
</script>

<details class="editor" open>
  <summary>Register map{pollMap.name ? `: ${pollMap.name}` : ''}</summary>

  <div class="bar">
    <button type="button" onclick={() => void newMap()}><Icon name="add" /> New map</button>
    <button type="button" onclick={() => fileInput?.click()}
      ><Icon name="upload" /> Import JSON / CSV…</button
    >
    <input
      bind:this={fileInput}
      type="file"
      accept=".json,.csv,application/json,text/csv"
      hidden
      onchange={(e) => {
        void importFile(e.currentTarget.files?.[0]);
        e.currentTarget.value = '';
      }}
    />
    {#if pollMap.id}
      <label>
        Name
        <input
          type="text"
          value={pollMap.name}
          onchange={(e) => void renameMap(e.currentTarget.value)}
        />
      </label>
      <button
        type="button"
        onclick={() =>
          void exportToFile({ registerMaps: [pollMap.id!] }, `register map "${pollMap.name}"`)}
        ><Icon name="download" /> Export JSON</button
      >
      <button type="button" onclick={() => void exportCsv()}
        ><Icon name="download" /> Export CSV</button
      >
      <button
        type="button"
        onclick={() => void shareRecord('registerMap', pollMap.id!, pollMap.name)}
        title="Copy a link that contains this map"><Icon name="share" /> Share link</button
      >
      <button type="button" onclick={() => void deleteMap()}
        ><Icon name="delete" /> Delete map</button
      >
    {/if}
  </div>

  {#if !pollMap.id}
    <p class="muted">
      No register map selected. Choose one in the job form above, create a new one, or import a JSON
      or CSV file (columns: <code
        >slave,table,reg,name,type,wordOrder,scale,offset,unit,plot,length</code
      >).
    </p>
  {:else if missing}
    <p class="muted">
      This register map no longer exists.
      <button type="button" onclick={() => (pollUi.draft.registerMapId = null)}
        ><Icon name="close" /> Clear selection</button
      >
    </p>
  {:else}
    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th>Slave</th><th>Table</th><th>Register</th><th>Name</th><th>Type</th><th
              >Word order</th
            >
            <th>Scale</th><th>Offset</th><th>Unit</th><th>Plot</th><th>Chars</th><th></th>
          </tr>
        </thead>
        <tbody>
          {#each pollMap.entries as e, i (i)}
            {@const bad = problemsFor(e)}
            <tr class:bad={bad.length > 0} title={bad.join('; ')}>
              <td
                ><input
                  class="n3"
                  type="number"
                  min="0"
                  max="255"
                  value={e.slave}
                  aria-label="Slave"
                  onchange={(ev) => numInput(i, 'slave', false, ev)}
                /></td
              >
              <td>
                <select
                  value={e.table}
                  aria-label="Table"
                  onchange={(ev) =>
                    void patch(
                      i,
                      { table: ev.currentTarget.value as RegisterMapEntry['table'] },
                      ev.currentTarget,
                    )}
                >
                  {#each TABLES as t (t)}<option value={t}>{t}</option>{/each}
                </select>
              </td>
              <td
                ><input
                  class="n5"
                  type="number"
                  min="0"
                  max="65535"
                  value={e.reg}
                  aria-label="Register"
                  onchange={(ev) => numInput(i, 'reg', false, ev)}
                /></td
              >
              <td
                ><input
                  class="name"
                  type="text"
                  value={e.name}
                  aria-label="Name"
                  onchange={(ev) =>
                    void patch(i, { name: ev.currentTarget.value }, ev.currentTarget)}
                /></td
              >
              <td>
                <select
                  value={e.type}
                  aria-label="Type"
                  onchange={(ev) =>
                    void patch(
                      i,
                      { type: ev.currentTarget.value as RegisterMapEntry['type'] },
                      ev.currentTarget,
                    )}
                >
                  {#each ENTRY_TYPES as t (t)}<option value={t}>{t}</option>{/each}
                </select>
              </td>
              <td>
                <select
                  value={e.wordOrder ?? 'ABCD'}
                  disabled={!WIDE.has(e.type)}
                  aria-label="Word order"
                  onchange={(ev) =>
                    void patch(
                      i,
                      { wordOrder: ev.currentTarget.value as RegisterMapEntry['wordOrder'] },
                      ev.currentTarget,
                    )}
                >
                  {#each WORD_ORDERS as o (o)}<option value={o}>{o}</option>{/each}
                </select>
              </td>
              <td
                ><input
                  class="n5"
                  type="number"
                  step="any"
                  value={e.scale ?? ''}
                  placeholder="1"
                  aria-label="Scale"
                  onchange={(ev) => numInput(i, 'scale', true, ev)}
                /></td
              >
              <td
                ><input
                  class="n5"
                  type="number"
                  step="any"
                  value={e.offset ?? ''}
                  placeholder="0"
                  aria-label="Offset"
                  onchange={(ev) => numInput(i, 'offset', true, ev)}
                /></td
              >
              <td
                ><input
                  class="n4"
                  type="text"
                  value={e.unit ?? ''}
                  aria-label="Unit"
                  onchange={(ev) =>
                    void patch(i, { unit: ev.currentTarget.value }, ev.currentTarget)}
                /></td
              >
              <td class="c"
                ><input
                  type="checkbox"
                  checked={e.plot === true}
                  aria-label="Plot"
                  onchange={(ev) => void patch(i, { plot: ev.currentTarget.checked })}
                /></td
              >
              <td
                ><input
                  class="n3"
                  type="number"
                  min="1"
                  max="125"
                  value={e.length ?? ''}
                  disabled={e.type !== 'ascii'}
                  aria-label="Characters (registers)"
                  onchange={(ev) => numInput(i, 'length', true, ev)}
                /></td
              >
              <td
                ><button
                  type="button"
                  aria-label={`Remove row ${i + 1}`}
                  onclick={() => void removeEntry(i)}>✕</button
                ></td
              >
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <div class="bar">
      <button type="button" onclick={() => void addEntry()}><Icon name="add" /> Add entry</button>
      <span class="muted"
        >{pollMap.entries.length} entr{pollMap.entries.length === 1 ? 'y' : 'ies'} · changes save automatically
        · "Chars" is the number of registers of a text value (2 characters each)</span
      >
    </div>
  {/if}
</details>

<style>
  .editor {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.6rem 1rem;
  }
  summary {
    font-weight: 600;
    cursor: pointer;
  }
  .bar {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    flex-wrap: wrap;
    margin: 0.5rem 0;
  }
  .bar label {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .muted {
    color: var(--muted);
    font-size: 0.9em;
  }
  .scroll {
    overflow: auto;
    max-height: 26rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  th,
  td {
    padding: 0.15rem 0.3rem;
    text-align: left;
    white-space: nowrap;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--panel-2);
    font-size: 0.8em;
    z-index: 1;
  }
  tr {
    content-visibility: auto;
    contain-intrinsic-size: auto 2rem;
  }
  tr.bad {
    background: color-mix(in srgb, var(--err) 12%, transparent);
  }
  td input,
  td select {
    padding: 0.15rem 0.3rem;
    max-width: 100%;
  }
  .n3 {
    width: 4rem;
  }
  .n4 {
    width: 4.5rem;
  }
  .n5 {
    width: 4.6rem;
  }
  .name {
    width: 9rem;
  }
  .c {
    text-align: center;
  }
</style>
