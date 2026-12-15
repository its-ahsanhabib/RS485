<script lang="ts">
  import Icon from '../../ui/Icon.svelte';
  import { onDestroy } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { getDb } from '../../store/db';
  import { liveQueryState } from '../../store/live.svelte';
  import { deleteCaptures } from '../../store/repo';
  import { busLabel } from '../../transport/types';
  import { exportCaptureCsv, exportToFile, afterDataChange } from '../../app/libraryActions';
  import { askConfirm } from '../../ui/confirm.svelte';
  import { shareRecord } from '../../app/share.svelte';
  import { toast } from '../../ui/toasts.svelte';

  type Kind = 'registerMaps' | 'pollJobs' | 'captures';
  interface Row {
    id: string;
    name: string;
    detail: string;
  }

  let { kind }: { kind: Kind } = $props();

  const NOUN: Record<Kind, [string, string]> = {
    registerMaps: ['register map', 'register maps'],
    pollJobs: ['poll job', 'poll jobs'],
    captures: ['capture', 'captures'],
  };

  const live = liveQueryState<Row[]>(async () => {
    const db = getDb();
    if (kind === 'registerMaps') {
      return (await db.registerMaps.toArray()).map((m) => ({
        id: m.id,
        name: m.name,
        detail: `${m.entries.length} entr${m.entries.length === 1 ? 'y' : 'ies'}`,
      }));
    }
    if (kind === 'pollJobs') {
      return (await db.pollJobs.toArray()).map((j) => ({
        id: j.id,
        name: j.name,
        detail: `slave ${j.slave} · FC${String(j.fc).padStart(2, '0')} · start ${j.start} · ${j.count} registers`,
      }));
    }
    return (await db.captures.toArray()).map((c) => ({
      id: c.id,
      name: c.name,
      detail: `${c.frameCount.toLocaleString()} frames · ${busLabel(c.bus)} · ${new Date(c.startedAt).toLocaleString()}`,
    }));
  }, []);
  onDestroy(live.destroy);

  const selected = new SvelteSet<string>();
  const rows = $derived(live.value);
  const picked = $derived(rows.filter((r) => selected.has(r.id)).map((r) => r.id));
  const [one, many] = $derived(NOUN[kind]);

  async function rename(id: string, name: string) {
    const db = getDb();
    const table =
      kind === 'registerMaps' ? db.registerMaps : kind === 'pollJobs' ? db.pollJobs : db.captures;
    await table.update(id, { name: name.trim() || 'Untitled' });
  }

  async function remove(ids: string[]) {
    const label = ids.length === 1 ? `this ${one}` : `${ids.length} ${many}`;
    if (
      !(await askConfirm(`Delete ${label}? This cannot be undone.`, {
        confirmLabel: 'Delete',
        danger: true,
      }))
    )
      return;
    const db = getDb();
    if (kind === 'captures') await deleteCaptures(db, ids);
    else if (kind === 'registerMaps') await db.registerMaps.bulkDelete(ids);
    else await db.pollJobs.bulkDelete(ids);
    for (const id of ids) selected.delete(id);
    toast('success', `Deleted ${label}.`);
    afterDataChange();
  }
</script>

<div class="panel">
  <div class="bulk">
    <span class="muted"
      >{rows.length} {rows.length === 1 ? one : many} · {picked.length} selected</span
    >
    <span class="spacer"></span>
    <button
      type="button"
      disabled={!picked.length}
      onclick={() =>
        void exportToFile(
          { [kind]: picked },
          `${picked.length} ${picked.length === 1 ? one : many}`,
        )}
    >
      Export selected
    </button>
    <button type="button" disabled={!picked.length} onclick={() => void remove(picked)}
      ><Icon name="delete" /> Delete selected</button
    >
  </div>

  {#if live.error}
    <p class="err" role="alert">Could not read the library: {live.error}</p>
  {:else if rows.length === 0}
    <p class="empty">
      {#if kind === 'registerMaps'}No register maps yet. They are created in the Poller (phase 4) or
        imported.
      {:else if kind === 'pollJobs'}No poll jobs yet. They are created in the Poller (phase 4) or
        imported.
      {:else}No captures yet. Record one in the Sniffer (phase 5) or import a file.{/if}
    </p>
  {:else}
    <ul class="list">
      {#each rows as r (r.id)}
        <li class="item" class:sel={selected.has(r.id)}>
          <input
            type="checkbox"
            aria-label={`Select ${r.name}`}
            checked={selected.has(r.id)}
            onchange={(e) => (e.currentTarget.checked ? selected.add(r.id) : selected.delete(r.id))}
          />
          <div class="main">
            <input
              class="name"
              type="text"
              value={r.name}
              aria-label="Name"
              onchange={(e) => void rename(r.id, e.currentTarget.value)}
            />
            <div class="muted">{r.detail}</div>
          </div>
          {#if kind === 'registerMaps'}
            <button
              type="button"
              onclick={() => void shareRecord('registerMap', r.id, r.name)}
              title="Copy a link that contains this map"><Icon name="share" /> Share</button
            >
          {/if}
          {#if kind === 'captures'}
            <button type="button" onclick={() => void exportCaptureCsv(r.id)}
              ><Icon name="download" /> CSV</button
            >
          {/if}
          <button type="button" onclick={() => void remove([r.id])}
            ><Icon name="delete" /> Delete</button
          >
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  .bulk {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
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
  .empty {
    color: var(--muted);
    padding: 1rem;
    border: 1px dashed var(--border);
    border-radius: var(--radius);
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
  .name {
    font-weight: 600;
    width: 100%;
    max-width: 24rem;
  }
</style>
