<script lang="ts">
  import Icon from './Icon.svelte';
  import { app, persistUi } from '../app/state.svelte';

  function dismiss() {
    app.bannerDismissed = true;
    persistUi();
  }
</script>

{#if !app.support.supported && !app.bannerDismissed}
  <div class="banner" role="alert">
    <strong>Offline mode.</strong>
    {app.support.reason} You can still build packets, manage the JSON library and view imported captures.
    <button onclick={dismiss} aria-label="Dismiss"><Icon name="close" /> Dismiss</button>
  </div>
{/if}

<style>
  .banner {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    padding: 0.5rem 1rem;
    background: var(--warn-bg);
    color: var(--warn);
    border-bottom: 1px solid var(--border);
  }
  button {
    margin-left: auto;
  }
</style>
