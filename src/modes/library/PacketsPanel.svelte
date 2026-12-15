<script lang="ts">
  import Icon from '../../ui/Icon.svelte';
  import { onDestroy } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { app } from '../../app/state.svelte';
  import { getDb } from '../../store/db';
  import { liveQueryState } from '../../store/live.svelte';
  import { deletePackets, duplicatePacket } from '../../store/repo';
  import {
    ALL_FOLDERS,
    NO_FOLDER,
    allFolders,
    allTags,
    filterPackets,
    type PacketFilter,
  } from '../../store/packetFilter';
  import type { Packet } from '../../store/types';
  import { exportToFile, sendPacketNow, afterDataChange } from '../../app/libraryActions';
  import { canEditInBuilder, loadPacketIntoBuilder } from '../builder/actions';
  import { askConfirm } from '../../ui/confirm.svelte';
  import { shareRecord } from '../../app/share.svelte';
  import { toast } from '../../ui/toasts.svelte';
  import PacketDialog from './PacketDialog.svelte';

  const live = liveQueryState(() => getDb().packets.toArray(), [] as Packet[]);
  onDestroy(live.destroy);

  let filter = $state<PacketFilter>({ query: '', folder: ALL_FOLDERS, tags: [], sort: 'updated' });
  const selected = new SvelteSet<string>();
  let details = $state<Packet | null>(null);
  let sending = $state<string | null>(null);

  const packets = $derived(live.value);
  const shown = $derived(filterPackets(packets, filter));
  const tags = $derived(allTags(packets));
  const folders = $derived(allFolders(packets));
  const selectedCount = $derived(packets.filter((p) => selected.has(p.id)).length);
  const allShownSelected = $derived(shown.length > 0 && shown.every((p) => selected.has(p.id)));
  const connected = $derived(app.port.status === 'connected');

  function toggleTag(tag: string) {
    filter.tags = filter.tags.includes(tag)
      ? filter.tags.filter((t) => t !== tag)
      : [...filter.tags, tag];
  }
  function toggleAll() {
    if (allShownSelected) for (const p of shown) selected.delete(p.id);
    else for (const p of shown) selected.add(p.id);
  }

  async function send(p: Packet) {
    sending = p.id;
    try {
      await sendPacketNow(p);
    } finally {
      sending = null;
    }
  }

  async function remove(ids: string[], label: string) {
    const ok = await askConfirm(
      `Delete ${label}? This cannot be undone (export a backup first if unsure).`,
      {
        confirmLabel: 'Delete',
        danger: true,
      },
    );
    if (!ok) return;
    await deletePackets(getDb(), ids);
    for (const id of ids) selected.delete(id);
    toast('success', `Deleted ${label}.`);
    afterDataChange();
  }

  async function duplicate(p: Packet) {
    try {
      const c = await duplicatePacket(getDb(), p.id);
      toast('success', `Created "${c.name}".`);
      afterDataChange();
    } catch (e) {
      toast('error', e instanceof Error ? e.message : String(e));
    }
  }

  function edit(p: Packet) {
    if (!loadPacketIntoBuilder(p))
      toast('error', `There is no builder for protocol "${p.protocol}" yet.`);
  }

  const shortHex = (h: string) => (h.length > 47 ? h.slice(0, 47) + '…' : h || '(empty)');
</script>

<div class="panel">
  <div class="filters">
    <input
      type="search"
      class="search"
      placeholder="Search name, bytes, notes, tags…"
      aria-label="Search packets"
      bind:value={filter.query}
    />
    <label>
      Folder
      <select bind:value={filter.folder}>
        <option value={ALL_FOLDERS}>All</option>
        <option value={NO_FOLDER}>(no folder)</option>
        {#each folders as f (f)}<option value={f}>{f}</option>{/each}
      </select>
    </label>
    <label>
      Sort
      <select bind:value={filter.sort}>
        <option value="updated">Recently updated</option>
        <option value="name">Name</option>
      </select>
    </label>
  </div>

  {#if tags.length}
    <div class="tags" role="group" aria-label="Filter by tag">
      {#each tags as t (t.tag)}
        <button
          type="button"
          class="tag"
          class:on={filter.tags.includes(t.tag)}
          aria-pressed={filter.tags.includes(t.tag)}
          onclick={() => toggleTag(t.tag)}
        >
          {t.tag} <span class="muted">{t.count}</span>
        </button>
      {/each}
      {#if filter.tags.length}
        <button type="button" class="link" onclick={() => (filter.tags = [])}>clear</button>
      {/if}
    </div>
  {/if}

  <div class="bulk">
    <label>
      <input
        type="checkbox"
        checked={allShownSelected}
        onchange={toggleAll}
        disabled={!shown.length}
      />
      Select all shown
    </label>
    <span class="muted">{shown.length} of {packets.length} packets · {selectedCount} selected</span>
    <span class="spacer"></span>
    <button
      type="button"
      disabled={!selectedCount}
      onclick={() =>
        void exportToFile(
          { packets: packets.filter((p) => selected.has(p.id)).map((p) => p.id) },
          `${selectedCount} packet${selectedCount === 1 ? '' : 's'}`,
        )}
    >
      Export selected
    </button>
    <button
      type="button"
      disabled={!selectedCount}
      onclick={() =>
        void remove(
          packets.filter((p) => selected.has(p.id)).map((p) => p.id),
          `${selectedCount} packet${selectedCount === 1 ? '' : 's'}`,
        )}
      ><Icon name="delete" /> Delete selected
    </button>
  </div>

  {#if live.error}
    <p class="err" role="alert">Could not read the library: {live.error}</p>
  {:else if packets.length === 0}
    <p class="empty">
      No saved packets yet. Build one in the <strong>Builder</strong> and press
      <em>Save to library</em>, or import a JSON file.
    </p>
  {:else if shown.length === 0}
    <p class="empty">Nothing matches the current filters.</p>
  {:else}
    <ul class="list">
      {#each shown as p (p.id)}
        <li class="item" class:sel={selected.has(p.id)}>
          <input
            type="checkbox"
            aria-label={`Select ${p.name}`}
            checked={selected.has(p.id)}
            onchange={(e) => (e.currentTarget.checked ? selected.add(p.id) : selected.delete(p.id))}
          />
          <div class="main">
            <div class="title">
              <strong>{p.name || 'Untitled'}</strong>
              <span class="proto">{p.protocol}</span>
              {#if p.folder}<span class="folder">📁 {p.folder}</span>{/if}
              {#each p.tags ?? [] as t (t)}<span class="chip">{t}</span>{/each}
            </div>
            <code class="mono hex" title={p.hex}>{shortHex(p.hex)}</code>
            {#if p.notes}<div class="notes muted">{p.notes}</div>{/if}
          </div>
          <div class="actions">
            <button
              type="button"
              class="primary"
              disabled={!connected || sending !== null || !!app.port.readOnlyBy}
              title={app.port.readOnlyBy
                ? `Disabled: ${app.port.readOnlyBy} is active`
                : connected
                  ? 'Transmit this packet'
                  : 'Connect a port first'}
              onclick={() => void send(p)}
            >
              {sending === p.id ? 'Sending…' : 'Send now'}
            </button>
            <button
              type="button"
              disabled={!canEditInBuilder(p)}
              title={canEditInBuilder(p)
                ? 'Open in the builder'
                : `No builder for ${p.protocol} yet`}
              onclick={() => edit(p)}><Icon name="edit" /> Edit</button
            >
            <button type="button" onclick={() => (details = p)}><Icon name="info" /> Details</button
            >
            <button type="button" onclick={() => void duplicate(p)}
              ><Icon name="content_copy" /> Duplicate</button
            >
            <button
              type="button"
              onclick={() => void shareRecord('packet', p.id, p.name)}
              title="Copy a link that contains this packet"><Icon name="share" /> Share</button
            >
            <button type="button" onclick={() => void remove([p.id], `"${p.name}"`)}
              ><Icon name="delete" /> Delete</button
            >
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<PacketDialog packet={details} onclose={() => (details = null)} />

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  .filters,
  .bulk,
  .tags {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .filters label,
  .bulk label {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .search {
    flex: 1;
    min-width: 14rem;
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
  .tag {
    border-radius: 999px;
    padding: 0.1rem 0.6rem;
  }
  .tag.on {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
  }
  .tag.on .muted {
    color: inherit;
  }
  .link {
    border: 0;
    background: transparent;
    color: var(--accent);
    text-decoration: underline;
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
    align-items: flex-start;
    padding: 0.55rem 0.75rem;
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
  .title {
    display: flex;
    gap: 0.5rem;
    align-items: baseline;
    flex-wrap: wrap;
  }
  .proto,
  .folder {
    color: var(--muted);
    font-size: 0.85em;
  }
  .chip {
    background: var(--panel-2);
    border-radius: 999px;
    padding: 0 0.5rem;
    font-size: 0.8em;
  }
  .hex {
    display: block;
    margin-top: 0.15rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .notes {
    margin-top: 0.15rem;
    font-size: 0.85em;
    white-space: pre-line;
    max-height: 3.2em;
    overflow: hidden;
  }
  .actions {
    display: flex;
    gap: 0.35rem;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  @media (max-width: 900px) {
    .item {
      flex-wrap: wrap;
    }
    .actions {
      width: 100%;
      justify-content: flex-start;
    }
  }
</style>
