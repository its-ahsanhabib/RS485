<script lang="ts">
  import type { FieldsSchema } from '../protocols/types';
  import type { RawFields } from '../protocols/schemaForm';
  import Tabs from './Tabs.svelte';

  /** Up to this many options are shown as tabs; longer lists become a type-ahead field. */
  const MAX_TABS = 14;

  let {
    schema,
    raw = $bindable(),
    visible,
    errors,
    idPrefix = 'f',
  }: {
    schema: FieldsSchema;
    raw: RawFields;
    /** Field names to render, in order (from coerceFields). */
    visible: string[];
    errors: Record<string, string>;
    idPrefix?: string;
  } = $props();

  const str = (name: string) => (typeof raw[name] === 'string' ? (raw[name] as string) : '');

  function optionValue(name: string): string {
    const opts = schema.properties[name]?.['x-options'] ?? [];
    return opts.some((o) => String(o.value) === str(name).trim()) ? str(name).trim() : 'other';
  }

  function optionLabel(name: string): string | null {
    const opts = schema.properties[name]?.['x-options'] ?? [];
    return opts.find((o) => String(o.value) === str(name).trim())?.label ?? null;
  }

  function onSelect(name: string, v: string) {
    raw[name] = v === 'other' ? '' : v;
  }

  function hint(name: string): string | null {
    const p = schema.properties[name];
    if (!p) return null;
    return p.description ?? null;
  }
</script>

<div class="schema-form">
  {#each visible as name (name)}
    {@const p = schema.properties[name]!}
    {@const id = `${idPrefix}-${name}`}
    {@const err = errors[name]}
    <div
      class="field"
      class:bool={p.type === 'boolean'}
      class:wide={!!p['x-options'] && p['x-options'].length <= MAX_TABS}
    >
      {#if p.type === 'boolean'}
        <label class="check">
          <input
            {id}
            type="checkbox"
            checked={raw[name] === true}
            onchange={(e) => (raw[name] = e.currentTarget.checked)}
          />
          {p.title ?? name}
        </label>
      {:else}
        <label for={id}>{p.title ?? name}</label>
        {#if p['x-options'] && p['x-options'].length <= MAX_TABS}
          <Tabs
            variant="chips"
            label={p.title ?? name}
            value={optionValue(name)}
            onchange={(v) => onSelect(name, String(v))}
            items={[
              ...p['x-options'].map((o) => ({ value: String(o.value), label: o.label })),
              { value: 'other', label: 'Other…' },
            ]}
          />
          {#if optionValue(name) === 'other'}
            <input
              {id}
              class="mono narrow"
              type="text"
              bind:value={raw[name]}
              placeholder="e.g. 0x2B"
              aria-invalid={err ? 'true' : undefined}
              aria-describedby={err ? `${id}-err` : undefined}
            />
          {/if}
        {:else if p['x-options']}
          <input
            {id}
            class="mono"
            type="text"
            list={`${id}-list`}
            bind:value={raw[name]}
            placeholder="type a number or a name to search"
            spellcheck="false"
            autocomplete="off"
            aria-invalid={err ? 'true' : undefined}
            aria-describedby={err ? `${id}-err` : undefined}
          />
          <datalist id={`${id}-list`}>
            {#each p['x-options'] as o (o.value)}<option value={String(o.value)}>{o.label}</option
              >{/each}
          </datalist>
          {#if optionLabel(name)}<p class="hint">= {optionLabel(name)}</p>{/if}
        {:else}
          <input
            {id}
            class="mono"
            type="text"
            inputmode={p.type === 'integer'
              ? 'numeric'
              : p.type === 'number'
                ? 'decimal'
                : undefined}
            bind:value={raw[name]}
            placeholder={p['x-placeholder'] ?? ''}
            spellcheck="false"
            autocomplete="off"
            aria-invalid={err ? 'true' : undefined}
            aria-describedby={err ? `${id}-err` : undefined}
          />
        {/if}
      {/if}
      {#if err}
        <p class="err" id={`${id}-err`} role="alert">{err}</p>
      {:else if hint(name)}
        <p class="hint">{hint(name)}</p>
      {/if}
    </div>
  {/each}
</div>

<style>
  .schema-form {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
    gap: 0.6rem 1rem;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  .field.wide {
    grid-column: 1 / -1;
  }
  .field > label:not(.check) {
    font-size: 0.85em;
    color: var(--muted);
  }
  .check {
    display: inline-flex;
    gap: 0.4rem;
    align-items: center;
  }
  .narrow {
    width: 6rem;
  }
  input[aria-invalid='true'] {
    border-color: var(--err);
  }
  .err,
  .hint {
    margin: 0;
    font-size: 0.8em;
  }
  .err {
    color: var(--err);
  }
  .hint {
    color: var(--muted);
  }
</style>
