<script lang="ts">
  import { app, persistUi } from '../app/state.svelte';
  import { MODES, MODE_LABELS, type ModeId } from '../app/uiSettings';

  function select(m: ModeId) {
    app.mode = m;
    persistUi();
  }
</script>

<nav class="nav" aria-label="Modes">
  {#each MODES as m (m)}
    <button
      class:active={app.mode === m}
      aria-current={app.mode === m ? 'page' : undefined}
      onclick={() => select(m)}
    >
      {MODE_LABELS[m]}
    </button>
  {/each}
</nav>

<style>
  .nav {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding: 0.75rem 0.5rem;
    background: var(--panel);
    border-right: 1px solid var(--border);
    min-width: 9rem;
  }
  button {
    text-align: left;
    background: transparent;
    border-color: transparent;
  }
  button.active {
    background: var(--panel-2);
    border-color: var(--border);
    color: var(--accent);
    font-weight: 600;
  }
  @media (max-width: 760px) {
    .nav {
      flex-direction: row;
      overflow-x: auto;
      min-width: 0;
      border-right: 0;
      border-bottom: 1px solid var(--border);
    }
  }
</style>
