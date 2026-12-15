<script lang="ts">
  import { onDestroy } from 'svelte';
  import { getDb } from '../../store/db';
  import { liveQueryState } from '../../store/live.svelte';
  import { dbState } from '../../store/state.svelte';
  import { applyImport, parseImport, type ImportMode } from '../../store/exportImport';
  import { exportToFile, afterDataChange } from '../../app/libraryActions';
  import { toast } from '../../ui/toasts.svelte';
  import ImportDialog, { type PendingImport } from './ImportDialog.svelte';
  import PacketsPanel from './PacketsPanel.svelte';
  import EntityPanel from './EntityPanel.svelte';
  import CustomProtocolsPanel from './CustomProtocolsPanel.svelte';
  import StoragePanel from './StoragePanel.svelte';

  type Tab = 'packets' | 'registerMaps' | 'pollJobs' | 'captures' | 'customProtocols';
  const TABS: Array<[Tab, string]> = [
    ['packets', 'Packets'],
    ['registerMaps', 'Register maps'],
    ['pollJobs', 'Poll jobs'],
    ['captures', 'Captures'],
    ['customProtocols', 'Protocols'],
  ];

  let tab = $state<Tab>('packets');
  // $state.raw: the parsed file must stay a plain object (IndexedDB can't store a Proxy, and
  // proxying a capture with 100k frames would be slow).
  let pending = $state.raw<PendingImport | null>(null);
  let dragging = $state(false);
  let fileInput: HTMLInputElement | undefined = $state();

  const counts = liveQueryState(
    async () => {
      const db = getDb();
      return {
        packets: await db.packets.count(),
        registerMaps: await db.registerMaps.count(),
        pollJobs: await db.pollJobs.count(),
        captures: await db.captures.count(),
        customProtocols: await db.customProtocols.count(),
      };
    },
    { packets: 0, registerMaps: 0, pollJobs: 0, captures: 0, customProtocols: 0 },
  );
  onDestroy(counts.destroy);

  async function openFile(file: File | undefined | null) {
    if (!file) return;
    try {
      pending = { fileName: file.name, result: parseImport(await file.text()) };
    } catch (e) {
      toast('error', `Could not read ${file.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function onPick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    void openFile(input.files?.[0]);
    input.value = ''; // allow picking the same file again
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    void openFile(e.dataTransfer?.files?.[0]);
  }

  async function doImport(mode: ImportMode) {
    const p = pending;
    pending = null;
    if (!p || !p.result.ok) return;
    try {
      const s = await applyImport(getDb(), p.result.doc, mode);
      const sum = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);
      const parts = [`Imported ${sum(s.added)} record${sum(s.added) === 1 ? '' : 's'} (${mode}).`];
      if (sum(s.unchanged))
        parts.push(
          `${sum(s.unchanged)} identical record${sum(s.unchanged) === 1 ? '' : 's'} skipped.`,
        );
      if (sum(s.renamed)) parts.push(`${sum(s.renamed)} added as copies with new ids.`);
      if (sum(s.removed))
        parts.push(`${sum(s.removed)} existing record${sum(s.removed) === 1 ? '' : 's'} replaced.`);
      toast('success', parts.join('\n'));
      afterDataChange();
    } catch (e) {
      toast(
        'error',
        `Import failed, nothing was changed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section
  class="library"
  class:dragging
  ondragover={(e) => {
    e.preventDefault();
    dragging = true;
  }}
  ondragleave={(e) => {
    if (e.currentTarget === e.target) dragging = false;
  }}
  ondrop={onDrop}
>
  <header class="head">
    <h2>Library</h2>
    <span class="spacer"></span>
    <input
      bind:this={fileInput}
      type="file"
      accept=".json,application/json"
      hidden
      onchange={onPick}
    />
    <button type="button" onclick={() => fileInput?.click()} disabled={dbState.status !== 'ok'}
      >Import…</button
    >
    <button type="button" onclick={() => void exportToFile()} disabled={dbState.status !== 'ok'}
      >Export all</button
    >
  </header>

  {#if dbState.status === 'error'}
    <p class="banner" role="alert">
      Browser storage is unavailable ({dbState.error}). The library can't be used in this window;
      private browsing and blocked site data are common causes. The rest of the app still works.
    </p>
  {/if}

  <StoragePanel />
  <p class="hint">Drop a <code>.json</code> export anywhere on this page to import it.</p>

  <div class="tabs" role="tablist">
    {#each TABS as [id, label] (id)}
      <button
        type="button"
        role="tab"
        aria-selected={tab === id}
        class:active={tab === id}
        onclick={() => (tab = id)}
      >
        {label} <span class="count">{counts.value[id]}</span>
      </button>
    {/each}
  </div>

  <div role="tabpanel">
    {#if tab === 'packets'}
      <PacketsPanel />
    {:else if tab === 'registerMaps'}
      <EntityPanel kind="registerMaps" />
    {:else if tab === 'pollJobs'}
      <EntityPanel kind="pollJobs" />
    {:else if tab === 'captures'}
      <EntityPanel kind="captures" />
    {:else}
      <CustomProtocolsPanel />
    {/if}
  </div>

  {#if dragging}<div class="drop" aria-hidden="true">Drop to import</div>{/if}
</section>

<ImportDialog {pending} onimport={(m) => void doImport(m)} oncancel={() => (pending = null)} />

<style>
  .library {
    padding: 0.75rem 1rem 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.7rem;
    max-width: 66rem;
    position: relative;
    min-height: 100%;
  }
  .library.dragging {
    outline: 2px dashed var(--accent);
    outline-offset: -6px;
  }
  .head {
    display: flex;
    gap: 0.6rem;
    align-items: center;
  }
  h2 {
    margin: 0;
  }
  .spacer {
    flex: 1;
  }
  .banner {
    background: var(--warn-bg);
    color: var(--warn);
    padding: 0.5rem 0.75rem;
    border-radius: var(--radius);
    margin: 0;
  }
  .hint {
    margin: 0;
    color: var(--muted);
    font-size: 0.85em;
  }
  .tabs {
    display: flex;
    gap: 0.25rem;
    border-bottom: 1px solid var(--border);
  }
  .tabs button {
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
    border-bottom-color: transparent;
    background: transparent;
  }
  .tabs button.active {
    background: var(--panel);
    border-color: var(--border);
    border-bottom-color: var(--panel);
    color: var(--accent);
    font-weight: 600;
    margin-bottom: -1px;
  }
  .count {
    color: var(--muted);
    font-weight: 400;
  }
  .drop {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: 1.4rem;
    background: color-mix(in srgb, var(--bg) 80%, transparent);
    pointer-events: none;
  }
</style>
