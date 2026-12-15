<script lang="ts">
  import Icon from '../../ui/Icon.svelte';
  import { onMount } from 'svelte';
  import { ensurePersistence, refreshStorage, storageState } from '../../store/state.svelte';
  import { formatBytes, requestPersistence } from '../../store/storage';
  import { toast } from '../../ui/toasts.svelte';

  const info = $derived(storageState.info);
  const pct = $derived(
    info.usage !== null && info.quota ? Math.min(100, (info.usage / info.quota) * 100) : null,
  );

  onMount(() => void ensurePersistence());

  async function persist() {
    const ok = await requestPersistence();
    await refreshStorage();
    toast(
      ok ? 'success' : 'info',
      ok
        ? 'Persistent storage granted: the browser will not clear your data automatically.'
        : 'The browser did not grant persistent storage. Export a backup now and then.',
    );
  }
</script>

<div class="storage" aria-label="Storage usage">
  {#if !info.supported}
    <span class="muted">Storage estimate not available in this browser.</span>
  {:else}
    <span>
      Storage: <strong>{info.usage !== null ? formatBytes(info.usage) : '?'}</strong>
      {#if info.quota !== null}of {formatBytes(info.quota)}{/if}
      {#if pct !== null}
        <meter min="0" max="100" value={pct} aria-label="Storage used"></meter>
      {/if}
    </span>
    {#if info.persisted === true}
      <span class="ok">● Persistent</span>
    {:else}
      <span class="warn" title="Without it the browser may clear data under storage pressure"
        >○ Not persistent</span
      >
      <button type="button" onclick={persist}><Icon name="lock" /> Request persistence</button>
    {/if}
  {/if}
</div>

<style>
  .storage {
    display: flex;
    gap: 0.9rem;
    align-items: center;
    flex-wrap: wrap;
    color: var(--muted);
    font-size: 0.9em;
  }
  strong {
    color: var(--text);
  }
  meter {
    width: 5rem;
    vertical-align: middle;
  }
  .ok {
    color: var(--ok);
  }
  .warn {
    color: var(--warn);
  }
  .muted {
    color: var(--muted);
  }
</style>
