<script lang="ts">
  import Tabs from '../../ui/Tabs.svelte';
  import Dnp3Master from './Dnp3Master.svelte';
  import Dnp3Outstation from './Dnp3Outstation.svelte';
  import { dnp3Ui, masterRun, simRun } from './dnp3.svelte';
</script>

<section class="dnp3">
  <div class="title">
    <h2>DNP3 (serial)</h2>
    {#if masterRun.running}<span class="badge live">● polling</span>{/if}
    {#if simRun.running}<span class="badge live">● outstation running</span>{/if}
  </div>
  <p class="note">
    A <strong>master</strong> polls an outstation: an integrity poll (all class 1, 2, 3 events, then
    all static data) on one interval and event polls on another, with CONFIRMs and the restart bit
    handled for you. The
    <strong>outstation</strong> answers a master from a point database you edit, buffers events when points
    change, and keeps them until they are confirmed.
  </p>
  <Tabs
    label="DNP3 role"
    value={dnp3Ui.tab}
    onchange={(v) => (dnp3Ui.tab = v)}
    items={[
      { value: 'master', label: 'Master (poller)', icon: 'sync_alt' },
      { value: 'outstation', label: 'Outstation (simulator)', icon: 'memory' },
    ]}
  />
  {#if dnp3Ui.tab === 'master'}<Dnp3Master />{:else}<Dnp3Outstation />{/if}
</section>

<style>
  .dnp3 {
    padding: 0.75rem 1rem 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.7rem;
    max-width: 72rem;
  }
  .title {
    display: flex;
    gap: 1rem;
    align-items: baseline;
  }
  h2 {
    margin: 0;
  }
  .badge.live {
    color: var(--ok);
    font-size: 0.9em;
  }
  .note {
    margin: 0;
    color: var(--muted);
  }
  .note strong {
    color: var(--text);
  }
</style>
