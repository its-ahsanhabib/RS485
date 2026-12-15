<script lang="ts">
  import Icon from './Icon.svelte';
  import { SHORTCUT_LIST } from '../app/shortcuts';
  import { shortcutsUi } from '../app/shortcutsUi.svelte';

  let dialog: HTMLDialogElement | undefined = $state();

  $effect(() => {
    if (!dialog) return;
    if (shortcutsUi.open && !dialog.open) dialog.showModal();
    if (!shortcutsUi.open && dialog.open) dialog.close();
  });
</script>

<dialog
  bind:this={dialog}
  onclose={() => (shortcutsUi.open = false)}
  aria-label="Keyboard shortcuts"
>
  <h3>Keyboard shortcuts</h3>
  <table>
    <tbody>
      {#each SHORTCUT_LIST as s (s.keys)}
        <tr><th scope="row"><kbd>{s.keys}</kbd></th><td>{s.does}</td></tr>
      {/each}
    </tbody>
  </table>
  <div class="actions">
    <button type="button" class="primary" onclick={() => dialog?.close()}
      ><Icon name="close" /> Close</button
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
    max-width: min(34rem, calc(100vw - 2rem));
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }
  h3 {
    margin: 0 0 0.6rem;
  }
  table {
    border-collapse: collapse;
  }
  th,
  td {
    text-align: left;
    padding: 0.3rem 0.8rem 0.3rem 0;
    vertical-align: top;
  }
  th {
    white-space: nowrap;
    font-weight: 400;
  }
  kbd {
    font-family: var(--mono);
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 0.1rem 0.4rem;
  }
  .actions {
    margin-top: 0.8rem;
    text-align: right;
  }
</style>
