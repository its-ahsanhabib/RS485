<script lang="ts">
  let {
    title,
    phase,
    children,
  }: { title: string; phase: number; children?: import('svelte').Snippet } = $props();
</script>

<section class="placeholder">
  <h2>{title}</h2>
  <p class="muted">Coming in phase {phase}.</p>
  {@render children?.()}
</section>

<style>
  .placeholder {
    padding: 1.5rem;
  }
  h2 {
    margin-top: 0;
  }
  .muted {
    color: var(--muted);
  }
</style>
