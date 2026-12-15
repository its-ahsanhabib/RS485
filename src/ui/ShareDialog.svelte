<script lang="ts">
  import Icon from './Icon.svelte';
  import { shareUi } from '../app/share.svelte';

  let dialog: HTMLDialogElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();

  $effect(() => {
    if (!dialog) return;
    if (shareUi.link && !dialog.open) {
      dialog.showModal();
      input?.select();
    }
    if (!shareUi.link && dialog.open) dialog.close();
  });
</script>

<dialog bind:this={dialog} onclose={() => (shareUi.link = null)} aria-label="Share link">
  <h3>Share link</h3>
  <p class="muted">
    The browser didn't allow copying automatically. Select the link and copy it ({shareUi.chars.toLocaleString()}
    characters). Everything is inside the link; nothing is uploaded.
  </p>
  <input
    bind:this={input}
    class="mono"
    readonly
    value={shareUi.link ?? ''}
    onfocus={(e) => e.currentTarget.select()}
    aria-label="Link"
  />
  <div class="actions">
    <button type="button" class="primary" onclick={() => dialog?.close()}
      ><Icon name="check_circle" /> Done</button
    >
  </div>
</dialog>

<style>
  dialog {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    color: var(--text);
    padding: 1rem 1.25rem;
    width: min(36rem, calc(100vw - 2rem));
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }
  h3 {
    margin: 0 0 0.4rem;
  }
  .muted {
    color: var(--muted);
  }
  input {
    width: 100%;
  }
  .actions {
    margin-top: 0.8rem;
    text-align: right;
  }
</style>
