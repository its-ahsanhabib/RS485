<script lang="ts">
  import { app, applyTheme, persistUi } from './app/state.svelte';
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
  import HelpView from './modes/help/HelpView.svelte';
  import SimulatorView from './modes/simulator/SimulatorView.svelte';
  import Dnp3View from './modes/dnp3/Dnp3View.svelte';
  import ShortcutsDialog from './ui/ShortcutsDialog.svelte';
  import CommandPalette from './ui/CommandPalette.svelte';
  import { paletteUi } from './app/palette.svelte';
  import ShareDialog from './ui/ShareDialog.svelte';
  import ImportDialog from './modes/library/ImportDialog.svelte';
  import { cancelShare, checkShareHash, confirmShare, pendingShare } from './app/share.svelte';
  import { matchShortcut, runAction } from './app/shortcuts';
  import { shortcutsUi } from './app/shortcutsUi.svelte';
  import { watchSerialDevices } from './app/connection';
  import { initStore } from './store/state.svelte';
  import { watchCustomProtocols } from './store/customProtocols.svelte';
  import { startBuilderPersistence } from './modes/builder/persist.svelte';
  import { startPollerPersistence } from './modes/poller/poller.svelte';
  import { startSnifferPersistence } from './modes/sniffer/sniffer.svelte';
  import { attachPlotSources, startPlotPersistence } from './modes/plot/plot.svelte';
  import { startDmxPersistence } from './modes/dmx/dmx.svelte';
  import { startSimulatorPersistence } from './modes/simulator/simulator.svelte';
  import { startDnp3Persistence } from './modes/dnp3/dnp3.svelte';
  import Toasts from './ui/Toasts.svelte';
  import ConfirmDialog from './ui/ConfirmDialog.svelte';
  import { startActivityTracking } from './app/requestQueue';
  import { attachTerminalLog } from './modes/terminal/terminalLog';

  applyTheme(); // the saved theme, before the first paint of the app
  checkShareHash(); // opened from a shared link?

  /** Global keyboard shortcuts (see src/app/shortcuts.ts). */
  function onKeydown(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    const id = matchShortcut(e);
    // Ctrl/⌘+K opens the palette from anywhere, also while typing; the palette closes itself
    if (id === 'palette') {
      if (document.querySelector('dialog[open]') && !paletteUi.open) return;
      paletteUi.open = !paletteUi.open;
      e.preventDefault();
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    const typing =
      e.target instanceof HTMLElement &&
      (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
    if (!id) return;
    if (id === 'help') {
      if (typing) return; // a question mark is text in a text box
      shortcutsUi.open = true;
    } else if (typeof id === 'object') {
      app.mode = id.mode;
      persistUi();
    } else if (!runAction(id)) return;
    e.preventDefault();
  }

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
        startSimulatorPersistence(),
        startDnp3Persistence(),
      ]),
    );

  const views = {
    terminal: TerminalView,
    builder: BuilderView,
    poller: PollerView,
    sniffer: SnifferView,
    plot: PlotView,
    simulator: SimulatorView,
    dnp3: Dnp3View,
    dmx: DmxView,
    help: HelpView,
    library: LibraryView,
  };
  const View = $derived(views[app.mode]);
</script>

<svelte:window onkeydown={onKeydown} onhashchange={checkShareHash} />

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
<ShortcutsDialog />
<CommandPalette />
<ShareDialog />
<ImportDialog
  pending={pendingShare()}
  allowReplace={false}
  onimport={() => void confirmShare()}
  oncancel={cancelShare}
/>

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
