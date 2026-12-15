<script lang="ts">
  import { ICONS, type IconName } from './icons';

  let { name, size = 18 }: { name: IconName; size?: number } = $props();
  // The SVG is a bundled constant (never user input), drawn in the current text colour.
</script>

<!-- eslint-disable-next-line svelte/no-at-html-tags -- ICONS are bundled constants, never user input -->
<span class="icon" style:--s={`${size}px`} aria-hidden="true">{@html ICONS[name]}</span>

<style>
  .icon {
    display: inline-flex;
    flex: none;
    width: var(--s);
    height: var(--s);
    line-height: 0;
  }
  .icon :global(svg) {
    width: 100%;
    height: 100%;
    fill: currentColor;
  }
</style>
