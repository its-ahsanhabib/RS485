<script lang="ts">
  import Icon from './Icon.svelte';
  import { answerConfirm, confirmState } from './confirm.svelte';

  let dialog: HTMLDialogElement | undefined = $state();

  $effect(() => {
    if (!dialog) return;
    if (confirmState.open && !dialog.open) dialog.showModal();
    if (!confirmState.open && dialog.open) dialog.close();
  });
</script>

<dialog
  bind:this={dialog}
  onclose={() => confirmState.open && answerConfirm(false)}
  aria-label="Confirm"
>
  <p>{confirmState.message}</p>
  <div class="actions">
    <button type="button" onclick={() => answerConfirm(false)}><Icon name="close" /> Cancel</button>
    <button
      type="button"
      class={confirmState.danger ? 'danger' : 'primary'}
      onclick={() => answerConfirm(true)}
    >
      {confirmState.confirmLabel}
    </button>
  </div>
</dialog>

<style>
  dialog {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    color: var(--text);
    max-width: 26rem;
    padding: 1rem 1.25rem;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }
  p {
    margin-top: 0;
    white-space: pre-line;
  }
  .actions {
    display: flex;
    gap: 0.5rem;
    justify-content: flex-end;
  }
  .danger {
    background: var(--err);
    border-color: var(--err);
    color: white;
  }
</style>
