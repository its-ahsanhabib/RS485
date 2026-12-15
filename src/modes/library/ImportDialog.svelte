<script lang="ts">
  import Icon from '../../ui/Icon.svelte';
  import { countRecords, type ImportMode, type ParseResult } from '../../store/exportImport';
  import { SECTIONS } from '../../store/types';

  export interface PendingImport {
    fileName: string;
    result: ParseResult;
  }

  let {
    pending,
    onimport,
    oncancel,
    allowReplace = true,
  }: {
    pending: PendingImport | null;
    onimport: (mode: ImportMode) => void;
    oncancel: () => void;
    /** Shared links can only be added, never replace what you have. */
    allowReplace?: boolean;
  } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  let mode = $state<ImportMode>('merge');

  const LABEL: Record<string, string> = {
    packets: 'packets',
    registerMaps: 'register maps',
    pollJobs: 'poll jobs',
    captures: 'captures',
    customProtocols: 'custom protocols',
  };

  $effect(() => {
    if (!dialog) return;
    if (pending && !dialog.open) {
      mode = 'merge';
      dialog.showModal();
    }
    if (!pending && dialog.open) dialog.close();
  });

  const ok = $derived(pending?.result.ok ? pending.result : null);
  const counts = $derived(ok ? countRecords(ok.doc) : null);
  const present = $derived(ok ? SECTIONS.filter((s) => ok.doc[s] !== undefined) : []);
  const total = $derived(counts ? SECTIONS.reduce((n, s) => n + counts[s], 0) : 0);
</script>

<dialog bind:this={dialog} onclose={() => pending && oncancel()} aria-label="Import">
  {#if pending}
    <h3>{allowReplace ? 'Import' : 'Add from'} {pending.fileName}</h3>
    {#if !pending.result.ok}
      <p class="err">This file can't be imported:</p>
      <ul class="errors">
        {#each pending.result.errors as e, i (i)}<li>{e}</li>{/each}
      </ul>
      <div class="actions">
        <button type="button" class="primary" onclick={oncancel}><Icon name="close" /> Close</button
        >
      </div>
    {:else if counts}
      <p>
        Contains:
        {#each present as s, i (s)}{i ? ', ' : ''}<strong>{counts[s]}</strong>
          {LABEL[s]}{/each}{#if !present.length}
          nothing{/if}.
      </p>
      {#if pending.result.migratedFrom !== null}
        <p class="muted">Converted from format rs485kit/{pending.result.migratedFrom}.</p>
      {/if}
      <fieldset>
        <legend>How should it be added?</legend>
        <label>
          <input type="radio" bind:group={mode} value="merge" />
          <span
            ><strong>Merge</strong>: keep what you have and add these. Identical records are
            skipped; a record with the same id but different content is added as a copy.</span
          >
        </label>
        {#if allowReplace}
          <label>
            <input type="radio" bind:group={mode} value="replace" />
            <span
              ><strong>Replace</strong>: delete your current
              {present.map((s) => LABEL[s]).join(', ') || 'data'} first, then import. Other sections are
              left alone.</span
            >
          </label>
        {/if}
      </fieldset>
      <div class="actions">
        <button type="button" onclick={oncancel}><Icon name="close" /> Cancel</button>
        <button
          type="button"
          class={mode === 'replace' ? 'danger' : 'primary'}
          disabled={total === 0 && mode === 'merge'}
          onclick={() => onimport(mode)}
        >
          {mode === 'replace' ? 'Replace and import' : allowReplace ? 'Merge' : 'Add to my library'}
        </button>
      </div>
    {/if}
  {/if}
</dialog>

<style>
  dialog {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    color: var(--text);
    width: min(34rem, calc(100vw - 2rem));
    padding: 1rem 1.25rem;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }
  h3 {
    margin: 0 0 0.5rem;
    overflow-wrap: anywhere;
  }
  .errors {
    max-height: 14rem;
    overflow: auto;
    padding-left: 1.2rem;
    font-size: 0.9em;
  }
  .err {
    color: var(--err);
  }
  .muted {
    color: var(--muted);
  }
  fieldset {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  fieldset label {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
  }
  .actions {
    display: flex;
    gap: 0.5rem;
    justify-content: flex-end;
    margin-top: 0.8rem;
  }
  .danger {
    background: var(--err);
    border-color: var(--err);
    color: white;
  }
</style>
