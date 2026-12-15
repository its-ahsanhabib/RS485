<script lang="ts">
  import { app } from '../../app/state.svelte';
  import { SHORTCUT_LIST } from '../../app/shortcuts';
</script>

<article class="help">
  <h2>Help</h2>
  <nav class="toc" aria-label="On this page">
    <a href="#h-start">Getting started</a>
    <a href="#h-wiring">Wiring</a>
    <a href="#h-adapters">Adapters</a>
    <a href="#h-browser">Browser support</a>
    <a href="#h-modes">The pages</a>
    <a href="#h-trouble">Troubleshooting</a>
    <a href="#h-keys">Shortcuts</a>
    <a href="#h-privacy">Privacy</a>
  </nav>

  <section id="h-start">
    <h3>Getting started</h3>
    <ol>
      <li>Wire the adapter to the bus (see <a href="#h-wiring">Wiring</a>).</li>
      <li>
        Set the baud rate, data bits, parity and stop bits in the top bar to match the device (the
        Modbus default is often 9600 8N1 or 9600 8E1). They are applied when the port opens.
      </li>
      <li>
        Press <strong>Connect</strong> and pick the adapter. No hardware yet? Open a
        <strong>Demo</strong> port: a Modbus slave (RTU or ASCII), a loopback, or a simulated bus conversation
        for the Sniffer.
      </li>
      <li>Try a <strong>Builder</strong> request (for example function 03, start 0, count 10).</li>
    </ol>
    {#if !app.support.supported}
      <p class="warn">
        This browser can't talk to serial ports: {app.support.reason} The builder, library and capture
        viewing still work.
      </p>
    {/if}
  </section>

  <section id="h-wiring">
    <h3>Wiring an RS485 bus</h3>
    <ul>
      <li>
        <strong>A and B (also D+ / D−).</strong> Connect A to A and B to B on every device. Labels
        differ between makers, so if nothing answers, <em>swap A and B</em> at the adapter. It does no
        harm.
      </li>
      <li>
        <strong>Common ground.</strong> Connect the signal ground (or the cable shield, at one end only)
        between all devices. Without a shared reference, long runs and devices on different supplies give
        errors that come and go.
      </li>
      <li>
        <strong>Termination: 120 Ω</strong> across A and B at <em>both physical ends</em> of the cable,
        and nowhere else. Short runs (a few metres at 9600 baud) often work without it; long runs and
        high baud rates need it.
      </li>
      <li>
        <strong>Topology.</strong> One daisy chain, not a star. Keep stubs short. Use twisted-pair cable
        (for example CAT5 with one pair for A/B and another pair for ground).
      </li>
      <li>
        <strong>Bias.</strong> One pair of resistors (about 560 Ω–1 kΩ) pulling A up and B down, in one
        place only, keeps an idle bus from floating. Many adapters and masters already include it.
      </li>
      <li>
        <strong>Length and speed.</strong> About 1200 m at 9600 baud; shorter as the rate goes up.
      </li>
      <li>
        <strong>Sniffing.</strong> Connect the adapter in parallel with the existing devices; it only
        listens.
      </li>
    </ul>
  </section>

  <section id="h-adapters">
    <h3>Adapter tips</h3>
    <ul>
      <li>
        <strong>FTDI on Windows: set the latency timer to 1 ms</strong> (Device Manager → Ports → your
        COM port → Properties → Port Settings → Advanced → Latency Timer). The default 16 ms delivers
        bytes in bursts, which blurs timestamps and merges frames. Needed mainly for the Sniffer.
      </li>
      <li>
        <strong>Automatic direction control</strong> adapters (most USB-RS485 dongles) need nothing more.
        Adapters with a separate RTS/DTR direction pin need a driver that toggles it; Web Serial can't.
      </li>
      <li>
        <strong>Adapters that echo</strong> what they send (you see your own request in the
        response): tick
        <em>Strip TX echo</em> in the Builder.
      </li>
      <li>
        <strong>Linux:</strong> your user needs access to the device (usually the
        <code>dialout</code>
        group).
        <strong>Windows:</strong> install the chip's driver (FTDI, CH340, CP210x) if the port doesn't
        appear.
      </li>
      <li>
        <strong>DMX512</strong> needs a BREAK, produced through the port's control signals. Many USB-RS485
        adapters can't do that, so DMX is marked experimental.
      </li>
    </ul>
  </section>

  <section id="h-browser">
    <h3>Browser support</h3>
    <ul>
      <li>
        Serial access uses the <strong>Web Serial API</strong>:
        <strong>Chrome or Edge on desktop</strong>, from an
        <strong>https</strong> address or <code>localhost</code>. Firefox, Safari and phones don't
        have it.
      </li>
      <li>
        In other browsers the app opens in offline mode: Builder, Library, Plot replay and viewing
        saved captures still work.
      </li>
      <li>
        After the first visit the app works without a network connection (it is a progressive web
        app).
      </li>
      <li>
        The browser asks you to choose a port each time you connect a new device; it remembers it
        for
        <em>Reconnect</em>.
      </li>
    </ul>
  </section>

  <section id="h-modes">
    <h3>The pages</h3>
    <dl>
      <dt>Terminal</dt>
      <dd>
        Send raw HEX or text (optional CRC/LRC and line ending) and watch everything on the line.
      </dd>
      <dt>Builder</dt>
      <dd>
        Build a frame from a form for Modbus RTU/ASCII, Pelco-D/P or your own protocol, see which
        byte is which field, send it and read the decoded answer.
      </dd>
      <dt>Poller</dt>
      <dd>
        Read large ranges in chunks on an interval, with a register map (types, scale, units) and
        statistics.
      </dd>
      <dt>Sniffer</dt>
      <dd>Passively decode traffic between other devices. It never transmits.</dd>
      <dt>Plot</dt>
      <dd>Live charts of polled or sniffed values, or an offline replay of a saved capture.</dd>
      <dt>Simulator</dt>
      <dd>Act as a Modbus slave: answer a master from a register table you edit.</dd>
      <dt>DNP3</dt>
      <dd>
        A master that polls an outstation (integrity and event polls, CONFIRMs, restart bit), and an
        outstation simulator with an editable point database that buffers events.
      </dd>
      <dt>DMX (exp.)</dt>
      <dd>Send a DMX512 universe with 512 sliders, scenes and chases; monitor a DMX line.</dd>
      <dt>Library</dt>
      <dd>
        Saved packets, register maps, poll jobs, captures and custom protocols; export and import as
        JSON; share a packet or map as a link.
      </dd>
    </dl>
  </section>

  <section id="h-trouble">
    <h3>Troubleshooting</h3>
    <dl>
      <dt>Timeouts, no answer at all</dt>
      <dd>
        Check baud rate, parity and stop bits, then the slave address. Swap A and B. Check ground
        and termination. Try a longer timeout.
      </dd>
      <dt>CRC errors on every frame</dt>
      <dd>
        Usually a parity/stop-bit mismatch, A/B swapped, or noise on a long unterminated line. Try
        8E1 instead of 8N1.
      </dd>
      <dt>Your own request comes back as the response</dt>
      <dd>The adapter echoes: tick <em>Strip TX echo</em>.</dd>
      <dt>Exception 02 (Illegal Data Address)</dt>
      <dd>
        The device doesn't have those registers. Protocol addresses are zero-based: register 40001
        is address 0. Some devices are one off.
      </dd>
      <dt>Values look wrong</dt>
      <dd>
        Try another word order for 32-bit values (ABCD, CDAB…) and another data type in the decode
        table.
      </dd>
      <dt>The Sniffer shows many bad-CRC frames</dt>
      <dd>
        Set the FTDI latency timer to 1 ms, or raise the <em>slack</em> in the Sniffer settings if frames
        are cut in two.
      </dd>
    </dl>
  </section>

  <section id="h-keys">
    <h3>Keyboard shortcuts</h3>
    <table>
      <tbody>
        {#each SHORTCUT_LIST as s (s.keys)}
          <tr>
            <th scope="row"><kbd>{s.keys}</kbd></th>
            <td>{s.does}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </section>

  <section id="h-privacy">
    <h3>Privacy</h3>
    <p>
      Everything stays in your browser. There is no server: no analytics, no uploads, no account.
      Your packets, maps and captures live in this browser's storage and leave it only when you
      export them. A shared link carries its data inside the part of the address after <code>#</code
      >, which browsers never send to a server.
    </p>
  </section>
</article>

<style>
  .help {
    padding: 0.75rem 1.2rem 3rem;
    max-width: 52rem;
    line-height: 1.5;
  }
  h2 {
    margin: 0 0 0.4rem;
  }
  h3 {
    margin: 1.4rem 0 0.4rem;
    padding-bottom: 0.2rem;
    border-bottom: 1px solid var(--border);
  }
  .toc {
    display: flex;
    gap: 0.4rem 1rem;
    flex-wrap: wrap;
  }
  a {
    color: var(--accent);
  }
  ul,
  ol {
    padding-left: 1.3rem;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }
  dt {
    font-weight: 600;
    margin-top: 0.5rem;
  }
  dd {
    margin: 0.1rem 0 0 1rem;
  }
  code,
  kbd {
    font-family: var(--mono);
    background: var(--panel-2);
    border-radius: 4px;
    padding: 0.05rem 0.35rem;
  }
  .warn {
    background: var(--warn-bg);
    color: var(--warn);
    padding: 0.5rem 0.8rem;
    border-radius: var(--radius);
  }
  th {
    text-align: left;
    font-weight: 400;
    padding-right: 1rem;
    white-space: nowrap;
    vertical-align: top;
  }
  td {
    padding: 0.15rem 0;
  }
</style>
