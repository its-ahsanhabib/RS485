<script lang="ts">
  import Tabs from '../../ui/Tabs.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { setShortcuts } from '../../app/shortcuts';
  import { onDestroy, onMount } from 'svelte';
  import { app } from '../../app/state.svelte';
  import { send, sendBreak } from '../../app/connection';
  import { terminalLog, MAX_LINES, type LogLine, type LineKind } from './terminalLog';
  import { composePayload, type ChecksumKind, type Eol, type SendFormat } from './compose';
  import { formatHex, toAscii } from '../../util/hex';
  import { throttled } from '../../util/throttle';
  import VirtualList from '../../ui/VirtualList.svelte';

  type ViewMode = 'hex' | 'ascii' | 'both';

  // --- send form ---
  let format = $state<SendFormat>('hex');
  let text = $state('');
  let eol = $state<Eol>('none');
  let checksum = $state<ChecksumKind>('none');
  let breakMs = $state(10);
  let sendError = $state<string | null>(null);

  const composed = $derived(composePayload({ format, text, eol, checksum }));
  const connected = $derived(app.port.status === 'connected');
  const locked = $derived(app.port.readOnlyBy !== null);
  const canSend = $derived(connected && !locked && !composed.error && composed.bytes.length > 0);

  async function doSend() {
    if (!canSend) return;
    sendError = null;
    try {
      await send(composed.bytes);
    } catch (e) {
      sendError = e instanceof Error ? e.message : String(e);
    }
  }

  async function doBreak() {
    sendError = null;
    try {
      await sendBreak(breakMs);
    } catch (e) {
      sendError = e instanceof Error ? e.message : String(e);
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void doSend();
    }
  }

  // --- log view ---
  let viewMode = $state<ViewMode>('both');
  let autoscroll = $state(true);
  let paused = $state(false);
  let frozenSeq = $state<number | null>(null);
  // The read loop can push thousands of lines a second; the view re-renders at most ~30 times.
  let version = $state(0);
  const refresh = throttled(() => {
    version++;
  }, 33);
  const unsubscribe = terminalLog.subscribe(refresh.trigger);
  onDestroy(() => {
    unsubscribe();
    refresh.cancel();
  });

  const count = $derived.by(() => {
    void version;
    return terminalLog.visibleLength(frozenSeq);
  });

  function togglePause() {
    paused = !paused;
    frozenSeq = paused ? terminalLog.totalAdded : null;
    version++;
  }
  function clearLog() {
    terminalLog.clear();
    if (paused) frozenSeq = terminalLog.totalAdded;
    version++;
  }

  function lineAt(i: number, _v: number): LogLine | undefined {
    return terminalLog.at(i);
  }
  const TAGS: Record<LineKind, string> = { tx: 'TX', rx: 'RX', info: 'ℹ', error: '!' };
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  function fmtTime(ms: number): string {
    const d = new Date(ms);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  }

  // Keyboard shortcuts for this page (Ctrl+Enter, Alt+P, Alt+C); removed when the page closes.
  onMount(() => setShortcuts({ run: () => void doSend(), pause: togglePause, clear: clearLog }));
</script>

<section class="terminal">
  <form
    class="send"
    onsubmit={(e) => {
      e.preventDefault();
      void doSend();
    }}
  >
    <div class="row">
      <Tabs
        label="Send format"
        variant="chips"
        value={format}
        onchange={(v) => (format = v)}
        items={[
          { value: 'hex', label: 'HEX' },
          { value: 'ascii', label: 'ASCII' },
        ]}
      />
      <input
        class="mono grow"
        type="text"
        bind:value={text}
        onkeydown={onKey}
        placeholder={format === 'hex'
          ? '01 03 00 00 00 0A   (also 0x01,0x03 or 0103)'
          : 'Text, escapes: \\r \\n \\t \\xNN'}
        spellcheck="false"
        autocomplete="off"
        aria-label="Data to send"
        aria-invalid={composed.error ? 'true' : undefined}
      />
      <button type="submit" class="primary" disabled={!canSend}><Icon name="send" /> Send</button>
    </div>
    <div class="row opts">
      <label>
        Checksum
        <select bind:value={checksum}>
          <option value="none">None</option>
          <option value="crc16-modbus">Modbus CRC16</option>
          <option value="lrc">LRC</option>
        </select>
      </label>
      <label>
        Line ending
        <select bind:value={eol}>
          <option value="none">None</option>
          <option value="cr">CR</option>
          <option value="lf">LF</option>
          <option value="crlf">CRLF</option>
        </select>
      </label>
      <span class="preview mono" class:bad={composed.error} aria-live="polite">
        {#if composed.error}
          {composed.error}
        {:else if composed.bytes.length}
          {formatHex(composed.bytes)} <span class="muted">({composed.bytes.length} bytes)</span>
        {:else}
          <span class="muted">Nothing to send</span>
        {/if}
      </span>
      <span class="spacer"></span>
      <label>
        BREAK
        <input
          class="ms"
          type="number"
          min="1"
          max="5000"
          bind:value={breakMs}
          aria-label="Break duration in ms"
        />
        ms
      </label>
      <button type="button" onclick={doBreak} disabled={!connected || locked}
        ><Icon name="bolt" /> Send BREAK</button
      >
    </div>
    {#if sendError}<p class="err" role="alert">{sendError}</p>{/if}
    {#if locked}<p class="err">Transmit is disabled: {app.port.readOnlyBy} is active.</p>{/if}
    {#if !connected}<p class="muted hint">Connect a port (or the Demo port) to send.</p>{/if}
  </form>

  <div class="toolbar">
    <Tabs
      label="Display"
      variant="chips"
      value={viewMode}
      onchange={(v) => (viewMode = v)}
      items={[
        { value: 'hex', label: 'HEX' },
        { value: 'ascii', label: 'ASCII' },
        { value: 'both', label: 'Both' },
      ]}
    />
    <button onclick={togglePause} aria-pressed={paused}
      ><Icon name={paused ? 'play_arrow' : 'pause'} /> {paused ? 'Resume' : 'Pause'}</button
    >
    <button onclick={clearLog}><Icon name="delete_sweep" /> Clear</button>
    <label><input type="checkbox" bind:checked={autoscroll} /> Autoscroll</label>
    <span class="muted count">
      {count.toLocaleString()} lines{#if terminalLog.length >= MAX_LINES}
        (oldest dropped, max {MAX_LINES.toLocaleString()}){/if}{#if paused}
        · paused{/if}
    </span>
  </div>

  <div class="log mono">
    <VirtualList {count} rowHeight={20} bind:autoscroll label="Terminal log">
      {#snippet row(i)}
        {@const line = lineAt(i, version)}
        {#if line}
          <div class="line {line.kind}">
            <span class="time">{line.cont ? '' : fmtTime(line.wallMs)}</span>
            <span class="tag">{TAGS[line.kind]}</span>
            {#if line.kind === 'tx' || line.kind === 'rx'}
              {#if viewMode !== 'ascii'}
                <span class="hex" class:wide={viewMode === 'both'}>{formatHex(line.bytes)}</span>
              {/if}
              {#if viewMode !== 'hex'}<span class="asc">{toAscii(line.bytes)}</span>{/if}
            {:else}
              <span class="text">{line.text}</span>
            {/if}
          </div>
        {/if}
      {/snippet}
    </VirtualList>
  </div>
</section>

<style>
  .terminal {
    display: flex;
    flex-direction: column;
    height: 100%;
    padding: 0.75rem 1rem;
    gap: 0.6rem;
    min-height: 0;
  }
  .send {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .row {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .opts {
    color: var(--muted);
  }
  .opts label {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .grow {
    flex: 1;
    min-width: 12rem;
  }
  .spacer {
    flex: 1;
  }
  .ms {
    width: 5rem;
  }
  .seg {
    display: inline-flex;
    gap: 0.6rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.2rem 0.5rem;
    margin: 0;
  }
  .preview {
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .preview.bad,
  .err {
    color: var(--err);
  }
  .err,
  .hint {
    margin: 0;
  }
  .muted {
    color: var(--muted);
  }
  .toolbar {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .toolbar label {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .count {
    margin-left: auto;
  }
  .log {
    flex: 1;
    min-height: 8rem;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    font-size: 13px;
  }
  .line {
    display: flex;
    gap: 0.75rem;
    line-height: 20px;
    padding: 0 0.5rem;
  }
  .time {
    color: var(--muted);
    min-width: 6.5rem;
  }
  .tag {
    font-weight: 700;
    min-width: 1.6rem;
  }
  .tx {
    color: var(--tx);
  }
  .rx {
    color: var(--rx);
  }
  .info {
    color: var(--muted);
  }
  .error {
    color: var(--err);
  }
  .hex.wide {
    display: inline-block;
    min-width: 95ch;
  }
  .asc {
    opacity: 0.85;
  }
</style>
