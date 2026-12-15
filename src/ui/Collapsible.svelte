<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import { isCollapsed, setCollapsed } from '../app/state.svelte';

  let {
    id,
    title,
    children,
    actions,
    summary,
    live = false,
  }: {
    /** Stable id: the collapsed state is remembered under it (e.g. `builder.response`). */
    id: string;
    title: string;
    children: Snippet;
    /** Buttons shown at the right of the header (still reachable while collapsed). */
    actions?: Snippet;
    /** A short line shown next to the title while the card is collapsed. */
    summary?: Snippet;
    /** The body announces changes to screen readers. */
    live?: boolean;
  } = $props();

  const collapsed = $derived(isCollapsed(id));
  const bodyId = $derived(`card-${id.replace(/[^a-z0-9]+/gi, '-')}`);
</script>

<section class="card" class:collapsed>
  <header>
    <h3>
      <button
        type="button"
        class="toggle"
        aria-expanded={!collapsed}
        aria-controls={bodyId}
        title={collapsed ? 'Expand' : 'Collapse'}
        onclick={() => setCollapsed(id, !collapsed)}
      >
        <span class="chev" class:open={!collapsed}><Icon name="chevron_right" size={20} /></span>
        <span>{title}</span>
      </button>
    </h3>
    {#if collapsed && summary}<span class="summary muted">{@render summary()}</span>{/if}
    {#if actions}<div class="actions">{@render actions()}</div>{/if}
  </header>
  <div id={bodyId} class="body" hidden={collapsed} aria-live={live ? 'polite' : undefined}>
    {@render children()}
  </div>
</section>

<style>
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.5rem 0.9rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .card.collapsed {
    padding-bottom: 0.5rem;
  }
  header {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-width: 0;
  }
  h3 {
    margin: 0;
    font-size: 1.05rem;
  }
  .toggle {
    background: transparent;
    border-color: transparent;
    padding: 0.2rem 0.4rem 0.2rem 0.1rem;
    font: inherit;
    font-weight: 600;
    color: var(--text);
  }
  .toggle:hover:not(:disabled) {
    background: var(--panel-2);
  }
  .chev {
    display: inline-flex;
    transition: transform 0.15s;
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .summary {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.9em;
  }
  .actions {
    margin-left: auto;
    display: flex;
    gap: 0.4rem;
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .body[hidden] {
    display: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .chev {
      transition: none;
    }
  }
</style>
