<script lang="ts">
  import Collapsible from '../../ui/Collapsible.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { DMX_CHANNELS } from '../../protocols/dmx';
  import {
    addChase,
    addFixture,
    deleteChase,
    deleteScene,
    dmx,
    fixtureProblems,
    playChase,
    recallScene,
    removeFixture,
    renameScene,
    saveScene,
    setChannel,
    show,
    stopChase,
    updateScene,
    values,
  } from './dmx.svelte';
  import { FIXTURE_PRESETS, fixtureColor } from './show';

  let sceneName = $state('');
  let newPreset = $state('rgb');
  let stepScene = $state<Record<string, string>>({});
  const problems = $derived(fixtureProblems());
  const val = (ch: number, _v: number) => values[ch - 1] ?? 0;
  const sceneName_ = (id: string) =>
    show.scenes.find((s) => s.id === id)?.name ?? '(deleted scene)';

  function addStep(chaseId: string) {
    const chase = show.chases.find((c) => c.id === chaseId);
    const sceneId = stepScene[chaseId] || show.scenes[0]?.id;
    if (chase && sceneId) chase.steps.push({ sceneId, fadeMs: 1000, holdMs: 1000 });
  }
  const num = (e: Event, d = 0) => {
    const v = Number((e.currentTarget as HTMLInputElement).value);
    return Number.isFinite(v) && v >= 0 ? v : d;
  };
  const swatch = (presetId: string, address: number, _v: number) => {
    const preset = FIXTURE_PRESETS.find((p) => p.id === presetId);
    const c = preset ? fixtureColor(preset, address, values) : null;
    return c ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : null;
  };
</script>

<Collapsible id="dmx.scenes" title="Scenes">
  {#snippet summary()}{show.scenes.length} saved{/snippet}
  <div class="row">
    <input
      type="text"
      placeholder="Scene name"
      aria-label="Scene name"
      bind:value={sceneName}
      onkeydown={(e) => {
        if (e.key === 'Enter') {
          saveScene(sceneName);
          sceneName = '';
        }
      }}
    />
    <button
      type="button"
      onclick={() => {
        saveScene(sceneName);
        sceneName = '';
      }}>Save current levels</button
    >
    <label>
      Fade
      <input
        class="n"
        type="number"
        min="0"
        step="100"
        value={show.fadeMs}
        onchange={(e) => (show.fadeMs = num(e, 1000))}
      /> ms
    </label>
  </div>
  {#if show.scenes.length === 0}
    <p class="muted small">No scenes yet. Set some levels, then save them.</p>
  {:else}
    <ul class="list">
      {#each show.scenes as s (s.id)}
        <li>
          <input
            class="name"
            type="text"
            value={s.name}
            aria-label="Scene name"
            onchange={(e) => renameScene(s.id, e.currentTarget.value)}
          />
          <button type="button" onclick={() => recallScene(s.id)}
            ><Icon name="play_arrow" /> Recall</button
          >
          <button type="button" onclick={() => recallScene(s.id, 0)}
            ><Icon name="bolt" /> Jump</button
          >
          <button
            type="button"
            onclick={() => updateScene(s.id)}
            title="Replace with the current levels"><Icon name="save" /> Update</button
          >
          <button type="button" class="danger" onclick={() => deleteScene(s.id)}
            ><Icon name="delete" /> Delete</button
          >
        </li>
      {/each}
    </ul>
  {/if}
</Collapsible>

<Collapsible id="dmx.chases" title="Chases">
  {#snippet summary()}{show.chases.length} saved{/snippet}
  <p class="muted small">
    A chase fades through scenes in order. Each step fades in, then holds. It keeps going until you
    stop it, and sending must be on for the fixtures to follow.
  </p>
  <div class="row">
    <button type="button" onclick={() => addChase('')} disabled={show.scenes.length === 0}
      ><Icon name="add" /> New chase</button
    >
    {#if show.playing}<button type="button" onclick={stopChase}
        ><Icon name="stop" /> Stop chase</button
      >{/if}
  </div>
  {#each show.chases as c (c.id)}
    <div class="chase" class:playing={show.playing?.chaseId === c.id}>
      <div class="row">
        <input class="name" type="text" bind:value={c.name} aria-label="Chase name" />
        <label class="check"><input type="checkbox" bind:checked={c.loop} /> Loop</label>
        {#if show.playing?.chaseId === c.id}
          <button type="button" onclick={stopChase}><Icon name="stop" /> Stop</button>
          <span class="live" aria-live="polite"
            >● Step {show.playing.step + 1}{show.playing.fading ? ' (fading)' : ''}</span
          >
        {:else}
          <button
            type="button"
            class="primary"
            disabled={c.steps.length === 0}
            onclick={() => playChase(c.id)}><Icon name="play_arrow" /> Play</button
          >
        {/if}
        <button type="button" class="danger" onclick={() => deleteChase(c.id)}
          ><Icon name="delete" /> Delete</button
        >
      </div>
      {#if c.steps.length}
        <table>
          <thead
            ><tr><th>#</th><th>Scene</th><th>Fade (ms)</th><th>Hold (ms)</th><th></th></tr></thead
          >
          <tbody>
            {#each c.steps as st, i (i)}
              <tr>
                <td>{i + 1}</td>
                <td>
                  <select bind:value={st.sceneId} aria-label={`Step ${i + 1} scene`}>
                    {#each show.scenes as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
                    {#if !show.scenes.some((s) => s.id === st.sceneId)}<option value={st.sceneId}
                        >{sceneName_(st.sceneId)}</option
                      >{/if}
                  </select>
                </td>
                <td
                  ><input
                    class="n"
                    type="number"
                    min="0"
                    step="100"
                    bind:value={st.fadeMs}
                    aria-label={`Step ${i + 1} fade`}
                  /></td
                >
                <td
                  ><input
                    class="n"
                    type="number"
                    min="0"
                    step="100"
                    bind:value={st.holdMs}
                    aria-label={`Step ${i + 1} hold`}
                  /></td
                >
                <td>
                  <button
                    type="button"
                    onclick={() => c.steps.splice(i, 1)}
                    aria-label={`Remove step ${i + 1}`}>✕</button
                  >
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
      <div class="row">
        <select bind:value={stepScene[c.id]} aria-label="Scene to add">
          {#each show.scenes as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
        </select>
        <button type="button" onclick={() => addStep(c.id)} disabled={show.scenes.length === 0}
          ><Icon name="add" /> Add step</button
        >
      </div>
    </div>
  {/each}
</Collapsible>

<Collapsible id="dmx.fixtures" title="Fixtures">
  {#snippet summary()}{show.fixtures.length} patched{/snippet}
  <p class="muted small">
    Give channel ranges names: pick a fixture type, it takes the next free address, and its channels
    get named sliders.
  </p>
  <div class="row">
    <select bind:value={newPreset} aria-label="Fixture type">
      {#each FIXTURE_PRESETS as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
    </select>
    <button type="button" onclick={() => addFixture(newPreset)}
      ><Icon name="add" /> Add fixture</button
    >
  </div>
  {#each problems as p (p.message)}<p class="bad" role="alert">{p.message}</p>{/each}
  {#each show.fixtures as f (f.id)}
    {@const preset = FIXTURE_PRESETS.find((p) => p.id === f.presetId)}
    {@const sw = swatch(f.presetId, f.address, dmx.version)}
    <div class="fixture">
      <div class="row">
        {#if sw}<span class="swatch" style:background={sw} aria-hidden="true"></span>{/if}
        <input class="name" type="text" bind:value={f.name} aria-label="Fixture name" />
        <label>
          Address
          <input
            class="n"
            type="number"
            min="1"
            max={DMX_CHANNELS}
            value={f.address}
            onchange={(e) =>
              (f.address = Math.max(1, Math.min(DMX_CHANNELS, Math.round(num(e, f.address)))))}
          />
        </label>
        <span class="muted small">{preset?.name ?? 'unknown type'}</span>
        <button type="button" class="danger" onclick={() => removeFixture(f.id)}
          ><Icon name="delete" /> Remove</button
        >
      </div>
      {#if preset}
        <div class="chs">
          {#each preset.channels as ch, i (i)}
            {@const n = f.address + i}
            {#if n <= DMX_CHANNELS}
              <label class="ch">
                <span class="cname">{ch.name} <span class="muted">ch {n}</span></span>
                <input
                  type="range"
                  min="0"
                  max="255"
                  value={val(n, dmx.version)}
                  oninput={(e) => setChannel(n, Number(e.currentTarget.value))}
                />
                <span class="mono v">{val(n, dmx.version)}</span>
              </label>
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {/each}
</Collapsible>

<style>
  .row {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .n {
    width: 5.2rem;
  }
  .name {
    min-width: 11rem;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }
  .list li {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .chase,
  .fixture {
    border-top: 1px solid var(--border);
    padding-top: 0.5rem;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .chase.playing {
    border-left: 3px solid var(--ok);
    padding-left: 0.6rem;
  }
  table {
    border-collapse: collapse;
  }
  th,
  td {
    text-align: left;
    padding: 0.15rem 0.5rem 0.15rem 0;
  }
  th {
    color: var(--muted);
    font-weight: 500;
    font-size: 0.85em;
  }
  .live {
    color: var(--ok);
  }
  .bad {
    color: var(--bad);
    margin: 0;
  }
  .small {
    font-size: 0.85em;
    margin: 0;
  }
  .swatch {
    width: 1.3rem;
    height: 1.3rem;
    border-radius: 4px;
    border: 1px solid var(--border);
  }
  .chs {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
    gap: 0.3rem 1rem;
  }
  .ch {
    display: grid;
    grid-template-columns: 1fr 5rem 2rem;
    gap: 0.4rem;
    align-items: center;
  }
  .cname {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .v {
    text-align: right;
  }
  .check {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
</style>
