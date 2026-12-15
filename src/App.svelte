<script lang="ts">
  import { app } from './app/state.svelte';
  import TopBar from './ui/TopBar.svelte';
  import NavBar from './ui/NavBar.svelte';
  import SupportBanner from './ui/SupportBanner.svelte';
  import TerminalView from './modes/terminal/TerminalView.svelte';
  import BuilderView from './modes/builder/BuilderView.svelte';
  import PollerView from './modes/poller/PollerView.svelte';
  import SnifferView from './modes/sniffer/SnifferView.svelte';
  import PlotView from './modes/plot/PlotView.svelte';
  import LibraryView from './modes/library/LibraryView.svelte';
  import DmxView from './modes/dmx/DmxView.svelte';
  import { watchSerialDevices } from './app/connection';
  import { initStore } from './store/state.svelte';
  import { watchCustomProtocols } from './store/customProtocols.svelte';
  import { startBuilderPersistence } from './modes/builder/persist.svelte';
  import { startPollerPersistence } from './modes/poller/poller.svelte';
  import { startSnifferPersistence } from './modes/sniffer/sniffer.svelte';
  import { attachPlotSources, startPlotPersistence } from './modes/plot/plot.svelte';
  import { startDmxPersistence } from './modes/dmx/dmx.svelte';
  import Toasts from './ui/Toasts.svelte';
  import ConfirmDialog from './ui/ConfirmDialog.svelte';
  import { startActivityTracking } from './app/requestQueue';
  import { attachTerminalLog } from './modes/terminal/terminalLog';

  // Record bus traffic from the start, even while another mode is on screen.
  attachTerminalLog();
  startActivityTracking();
  attachPlotSources();
  watchSerialDevices();
  void initStore()
    .then(() => watchCustomProtocols())
    .then(() =>
      Promise.all([
        startBuilderPersistence(),
        startPollerPersistence(),
        startSnifferPersistence(),
        startPlotPersistence(),
        startDmxPersistence(),
      ]),
    );

  const views = {
    terminal: TerminalView,
    builder: BuilderView,
    poller: PollerView,
    sniffer: SnifferView,
    plot: PlotView,
    dmx: DmxView,
    library: LibraryView,
  };
  const View = $derived(views[app.mode]);
</script>

<div class="shell">
  <SupportBanner />
  <TopBar />
  <div class="body">
    <NavBar />
    <main class="main">
      <View />
    </main>
  </div>
</div>
<Toasts />
<ConfirmDialog />

<style>
  .shell {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .body {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .main {
    flex: 1;
    min-width: 0;
    overflow: auto;
  }
  @media (max-width: 760px) {
    .body {
      flex-direction: column;
    }
  }
</style>
