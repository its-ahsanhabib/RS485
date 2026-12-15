<script lang="ts">
  import { dismissToast, toasts } from './toasts.svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  const ICON: Record<string, IconName> = {
    success: 'check_circle',
    error: 'error',
    warning: 'warning',
    info: 'info',
  };
</script>

<div class="toasts" role="status" aria-live="polite">
  {#each toasts.items as t (t.id)}
    <div class="toast {t.kind}">
      <Icon name={ICON[t.kind] ?? 'info'} size={20} />
      <span class="text">{t.text}</span>
      <button type="button" aria-label="Dismiss" onclick={() => dismissToast(t.id)}
        ><Icon name="close" size={16} /></button
      >
    </div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    right: 1rem;
    bottom: 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    z-index: 100;
    max-width: min(28rem, calc(100vw - 2rem));
  }
  .toast {
    display: flex;
    gap: 0.75rem;
    align-items: flex-start;
    padding: 0.55rem 0.75rem;
    border-radius: var(--radius);
    border: 1px solid var(--border);
    border-left-width: 4px;
    background: var(--panel);
    box-shadow: 0 4px 14px rgb(0 0 0 / 0.2);
    white-space: pre-line;
  }
  .toast span {
    flex: 1;
  }
  .toast.success {
    border-left-color: var(--ok);
  }
  .toast.success :global(.icon) {
    color: var(--ok);
  }
  .toast.error :global(.icon) {
    color: var(--err);
  }
  .toast.info :global(.icon) {
    color: var(--accent);
  }
  .toast.error {
    border-left-color: var(--err);
  }
  .toast.info {
    border-left-color: var(--accent);
  }
  button {
    border: 0;
    background: transparent;
    padding: 0 0.25rem;
    font-size: 1.2em;
    line-height: 1;
  }
</style>
