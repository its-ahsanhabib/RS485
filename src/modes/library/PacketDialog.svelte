<script lang="ts">
  import Icon from '../../ui/Icon.svelte';
  import { getDb } from '../../store/db';
  import { updatePacket } from '../../store/repo';
  import { parseTags } from '../../store/packetFilter';
  import type { Packet } from '../../store/types';
  import { toast } from '../../ui/toasts.svelte';

  let { packet, onclose }: { packet: Packet | null; onclose: () => void } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  let name = $state('');
  let folder = $state('');
  let tagsText = $state('');
  let notes = $state('');
  let status = $state<'idle' | 'saving' | 'saved'>('idle');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let loadedId: string | null = null;

  // Load the form whenever a (different) packet is opened.
  $effect(() => {
    if (!dialog) return;
    if (packet && packet.id !== loadedId) {
      loadedId = packet.id;
      name = packet.name;
      folder = packet.folder ?? '';
      tagsText = (packet.tags ?? []).join(', ');
      notes = packet.notes ?? '';
      status = 'idle';
      if (!dialog.open) dialog.showModal();
    }
    if (!packet && dialog.open) dialog.close();
  });

  async function save() {
    clearTimeout(timer);
    timer = undefined;
    if (!packet) return;
    status = 'saving';
    try {
      await updatePacket(getDb(), packet.id, {
        name: name.trim() || 'Untitled',
        folder: folder.trim(),
        tags: parseTags(tagsText),
        notes,
      });
      status = 'saved';
    } catch (e) {
      status = 'idle';
      toast('error', `Could not save: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Auto-save shortly after the last keystroke. */
  function changed() {
    status = 'idle';
    clearTimeout(timer);
    timer = setTimeout(() => void save(), 400);
  }

  async function close() {
    if (timer) await save(); // flush a pending auto-save
    loadedId = null;
    onclose();
  }
</script>

<dialog bind:this={dialog} onclose={() => packet && void close()} aria-label="Packet details">
  {#if packet}
    <h3>Packet details</h3>
    <div class="form">
      <label>Name <input type="text" bind:value={name} oninput={changed} /></label>
      <label>
        Folder
        <input type="text" bind:value={folder} oninput={changed} placeholder="(none)" />
      </label>
      <label>
        Tags
        <input type="text" bind:value={tagsText} oninput={changed} placeholder="comma, separated" />
      </label>
      <label>Notes <textarea rows="4" bind:value={notes} oninput={changed}></textarea></label>
      <div class="ro">
        <span class="muted">{packet.protocol}</span>
        <code class="mono">{packet.hex || '(empty)'}</code>
      </div>
    </div>
    <div class="actions">
      <span class="muted" aria-live="polite">
        {status === 'saving'
          ? 'Saving…'
          : status === 'saved'
            ? 'Saved'
            : 'Changes save automatically'}
      </span>
      <button type="button" class="primary" onclick={() => dialog?.close()}
        ><Icon name="check_circle" /> Done</button
      >
    </div>
  {/if}
</dialog>

<style>
  dialog {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    color: var(--text);
    width: min(32rem, calc(100vw - 2rem));
    padding: 1rem 1.25rem;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }
  h3 {
    margin: 0 0 0.6rem;
  }
  .form {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.85em;
    color: var(--muted);
  }
  input,
  textarea {
    font-size: 14px;
    color: var(--text);
  }
  textarea {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.3rem 0.45rem;
    font: inherit;
  }
  .ro {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-top: 0.8rem;
  }
  .muted {
    color: var(--muted);
    font-size: 0.85em;
  }
</style>
