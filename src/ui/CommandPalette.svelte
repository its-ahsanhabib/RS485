<script lang="ts">
  import Icon from './Icon.svelte';
  import { paletteUi } from '../app/palette.svelte';
  import { buildCommands, type Command } from '../app/commands';
  import { filterEntries } from '../app/palette';

  let dialog: HTMLDialogElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  let list: HTMLUListElement | undefined = $state();
  let query = $state('');
  let active = $state(0);
  let commands = $state.raw<Command[]>([]);

  const shown = $derived(filterEntries(commands, query));
  // keep the highlighted row inside the list when the list shrinks
  const at = $derived(Math.min(active, Math.max(0, shown.length - 1)));

  $effect(() => {
    if (!dialog) return;
    if (paletteUi.open && !dialog.open) {
      commands = buildCommands(); // reflects what is possible right now
      query = '';
      active = 0;
      dialog.showModal();
      input?.focus();
    }
    if (!paletteUi.open && dialog.open) dialog.close();
  });

  function choose(c: Command | undefined) {
    if (!c) return;
    paletteUi.open = false;
    dialog?.close();
    // let the dialog hand focus back first, so a command that focuses something wins
    setTimeout(() => void c.run(), 0);
  }

  function onkey(e: KeyboardEvent) {
    const n = shown.length;
    if (e.key === 'ArrowDown') active = n ? (at + 1) % n : 0;
    else if (e.key === 'ArrowUp') active = n ? (at - 1 + n) % n : 0;
    else if (e.key === 'Home') active = 0;
    else if (e.key === 'End') active = Math.max(0, n - 1);
    else if (e.key === 'Enter') choose(shown[at]);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') paletteUi.open = false;
    else return;
    e.preventDefault();
  }

  $effect(() => {
    void at;
    list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  });
</script>

<dialog
  bind:this={dialog}
  onclose={() => (paletteUi.open = false)}
  onclick={(e) => e.target === dialog && (paletteUi.open = false)}
  aria-label="Command palette"
>
  <div class="box">
    <div class="search">
      <Icon name="search" size={20} />
      <input
        bind:this={input}
        bind:value={query}
        oninput={() => (active = 0)}
        onkeydown={onkey}
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-activedescendant={shown[at] ? `cmd-${shown[at].id}` : undefined}
        aria-label="Type a command"
        placeholder="Type a command: page, connect, demo, protocol, theme…"
        spellcheck="false"
        autocomplete="off"
      />
      <kbd>Esc</kbd>
    </div>
    <ul bind:this={list} id="palette-list" role="listbox" aria-label="Commands">
      {#each shown as c, i (c.id)}
        <li
          id={`cmd-${c.id}`}
          role="option"
          aria-selected={i === at}
          class:active={i === at}
          onmousemove={() => (active = i)}
          onclick={() => choose(c)}
          onkeydown={() => {}}
        >
          <Icon name={c.icon} size={20} />
          <span class="title">{c.title}</span>
          <span class="group">{c.group}</span>
          {#if c.hint}<kbd>{c.hint}</kbd>{/if}
        </li>
      {:else}
        <li class="none" role="option" aria-selected="false">No command matches “{query}”.</li>
      {/each}
    </ul>
    <p class="foot">
      <kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>Enter</kbd> to run · <kbd>Ctrl</kbd>+<kbd>K</kbd> toggles
    </p>
  </div>
</dialog>

<style>
  dialog {
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--panel);
    color: var(--text);
    padding: 0;
    width: min(40rem, calc(100vw - 2rem));
    margin: 12vh auto auto;
    box-shadow: 0 18px 50px rgb(0 0 0 / 0.35);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }
  .box {
    display: flex;
    flex-direction: column;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.7rem 0.9rem;
    border-bottom: 1px solid var(--border);
    color: var(--muted);
  }
  .search input {
    flex: 1;
    border: 0;
    background: transparent;
    padding: 0.2rem 0;
    font-size: 1.05em;
    color: var(--text);
  }
  .search input:focus-visible {
    outline: none;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0.3rem;
    max-height: min(24rem, 50vh);
    overflow-y: auto;
  }
  li {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    padding: 0.5rem 0.65rem;
    border-radius: var(--radius);
    cursor: pointer;
  }
  li.active {
    background: var(--accent);
    color: var(--accent-text);
  }
  li.active .group,
  li.active kbd {
    color: inherit;
    opacity: 0.85;
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .group {
    color: var(--muted);
    font-size: 0.8em;
  }
  .none {
    color: var(--muted);
    cursor: default;
  }
  kbd {
    font-family: var(--mono);
    font-size: 0.78em;
    background: color-mix(in srgb, var(--text) 10%, transparent);
    border-radius: 4px;
    padding: 0.05rem 0.4rem;
    color: var(--muted);
  }
  .foot {
    margin: 0;
    padding: 0.45rem 0.9rem;
    border-top: 1px solid var(--border);
    color: var(--muted);
    font-size: 0.8em;
  }
</style>
