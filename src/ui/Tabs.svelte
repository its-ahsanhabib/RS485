<script lang="ts" module>
  import type { IconName } from './icons';

  export interface TabItem<V> {
    value: V;
    label: string;
    icon?: IconName;
    title?: string;
    disabled?: boolean;
  }
</script>

<script lang="ts" generics="T extends string | number">
  import Icon from './Icon.svelte';

  let {
    items,
    value,
    onchange,
    label,
    variant = 'tabs',
    disabled = false,
  }: {
    items: readonly TabItem<T>[];
    value: T;
    onchange: (v: T) => void;
    /** Accessible name of the group. */
    label: string;
    /** `tabs`: an underlined tab strip. `chips`: wrapping pill buttons, for many options. */
    variant?: 'tabs' | 'chips';
    disabled?: boolean;
  } = $props();

  let root: HTMLDivElement | undefined = $state();

  /** Arrow keys move between tabs (and select them), Home/End jump to the ends. */
  function onkey(e: KeyboardEvent) {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(e.key) || disabled) return;
    const enabled = items.filter((i) => !i.disabled);
    if (enabled.length === 0) return;
    const at = Math.max(
      0,
      enabled.findIndex((i) => i.value === value),
    );
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? enabled.length - 1
          : (at + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + enabled.length) %
            enabled.length;
    e.preventDefault();
    const target = enabled[next]!;
    onchange(target.value);
    queueMicrotask(() => root?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
  }
</script>

<div
  bind:this={root}
  class="tabs {variant === 'tabs' ? 'strip' : 'chips'}"
  role="tablist"
  aria-label={label}
  tabindex="-1"
  onkeydown={onkey}
>
  {#each items as it (it.value)}
    <button
      type="button"
      role="tab"
      class="tab"
      class:active={it.value === value}
      aria-selected={it.value === value}
      tabindex={it.value === value ? 0 : -1}
      disabled={disabled || it.disabled}
      title={it.title}
      onclick={() => onchange(it.value)}
    >
      {#if it.icon}<Icon name={it.icon} size={16} />{/if}
      <span>{it.label}</span>
    </button>
  {/each}
</div>

<style>
  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  .tab {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    background: transparent;
    border-color: transparent;
    color: var(--muted);
  }
  .tab:hover:not(:disabled) {
    color: var(--text);
    background: var(--panel-2);
  }
  /* underlined strip */
  .tabs.strip {
    border-bottom: 1px solid var(--border);
    margin-bottom: 0.5rem;
  }
  .tabs.strip .tab {
    border-radius: var(--radius) var(--radius) 0 0;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
  }
  .tabs.strip .tab.active {
    color: var(--accent);
    font-weight: 600;
    background: var(--panel);
    border-color: var(--border);
    border-bottom-color: var(--accent);
  }
  /* pills */
  .tabs.chips .tab {
    border-radius: 999px;
    border-color: var(--border);
    padding: 0.2rem 0.75rem;
    background: var(--panel);
  }
  .tabs.chips .tab.active {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-text);
    font-weight: 600;
  }
</style>
