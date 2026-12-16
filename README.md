# RS485 Toolkit

Test RS485 devices and protocols from a web page: **Modbus RTU/ASCII/TCP**, **DNP3**, **BACnet MS/TP and BACnet/IP**,
**PROFIBUS DP**, **DMX512** and Pelco, plus protocols you define yourself. Build and send frames, poll
large register ranges, passively sniff and decode a bus, plot values live, answer as a simulated slave,
and keep everything in a JSON library. **No server, no install, no account**: it runs entirely in your
browser and talks to the serial adapter through the Web Serial API.

**Live app:** https://its-ahsanhabib.github.io/RS485/ (see [Deploy](#deploy) if it isn't live yet). Works offline after the first visit.

|                                                                                            |                                                                                      |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| ![Builder](docs/screenshots/builder.png)                                                   | ![Poller](docs/screenshots/poller.png)                                               |
| **Builder**: forms for every function code, hover a byte to see its field, decoded answers | **Poller**: 500 registers in chunks, register map, statistics, change highlight      |
| ![Sniffer](docs/screenshots/sniffer.png)                                                   | ![Plot](docs/screenshots/plot.png)                                                   |
| **Sniffer**: passive decode, request/response pairing, byte-level inspector                | **Plot**: live charts from the poller or the sniffer, replay saved captures          |
| ![Simulator](docs/screenshots/simulator.png)                                               | ![Plot in dark theme](docs/screenshots/plot-dark.png)                                |
| **Simulator**: answer a master from an editable register table                             | Dark theme (or follow the system)                                                    |
| ![Library](docs/screenshots/library.png)                                                   | ![DMX](docs/screenshots/dmx.png)                                                     |
| **Library**: packets, maps, jobs, captures, custom protocols; export/import/share          | **DMX512** sender (experimental)                                                     |
| ![DNP3](docs/screenshots/dnp3.png)                                                         | ![BACnet MS/TP](docs/screenshots/bacnet.png)                                         |
| **DNP3** (serial): link, transport and application layers, integrity poll, decoded answer  | **BACnet MS/TP**: frames, NPDU/APDU, ReadProperty with the object and property named |
| ![PROFIBUS DP](docs/screenshots/profibus.png)                                              | ![DMX monitor](docs/screenshots/dmx-monitor.png)                                     |
| **PROFIBUS DP**: telegrams, SAPs, diagnosis decoded from the slave's answer                | **DMX512**: receive monitor, scenes, chases and fixture patch                        |
| ![DNP3 master](docs/screenshots/dnp3-master.png)                                           | ![DNP3 outstation](docs/screenshots/dnp3-outstation.png)                             |
| **DNP3 master**: integrity and event polls, CONFIRMs, points table with change highlight   | **DNP3 outstation**: editable point database, generators, buffered events            |

## Features

- **Terminal**: send HEX (`01 03`, `0x01,0x03`, `0103`) or text, optional Modbus CRC16 / LRC and
  CR/LF, a 50,000-line log with HEX/ASCII/both, pause, clear, autoscroll, BREAK.
- **Builder**: forms generated from a protocol description for **Modbus RTU** (FC 01–06, 0F, 10, 17,
  raw), **Modbus ASCII**, **Modbus TCP**, **DNP3**, **BACnet MS/TP**, **BACnet/IP**, **PROFIBUS DP**, **Pelco-D / Pelco-P** and **your
  own protocols**; live hex preview with
  field highlighting; timeout, retries, exception names; decoded register table (u16…f64, all word orders).
- **Poller**: bulk reads (FC 01–04) split into sequential requests (125 registers / 2000 coils) through
  one shared request queue, results grid with change highlight and error flags, statistics, and a
  register map editor (types, word order, scale, offset, units, bitfield, text; JSON and CSV import/export).
- **Sniffer**: strictly passive, with a protocol picker (Modbus RTU, DNP3, BACnet MS/TP, PROFIBUS DP, or raw
  frames). Modbus frames are found by bus silence (merged frames split and fragments re-joined using the
  CRC); the others by their own length fields and checksums. Pairs responses with requests, filterable
  table with inspector, batched recording, JSON/CSV export, offline replay.
- **Plot**: uPlot charts of polled or sniffed values (one panel per unit, shared time axis), legend
  toggles, 10 s / 1 min / 10 min / all windows, pause, zoom and pan, cursor readout, CSV and PNG export,
  replay of saved captures. 8 series at 10 Hz for 10 minutes stays at 60 fps.
- **DNP3** (serial): a **master** that runs integrity and event polls on intervals (CONFIRMs, the restart bit
  and IIN-triggered polls handled), with a live points table and an event log; and an **outstation** that
  answers a master from an editable point database (binary inputs, analog inputs, counters), generates
  events when points change, and keeps them until they are confirmed.
- **Simulator**: a Modbus slave (RTU or ASCII) answering from a register table you edit, with generated
  (sine, ramp, counter, random) values and an activity log.
- **DMX512** _(experimental)_: universe sender with a 512-channel slider grid, two ways to make the BREAK
  (control signal, or a baud-rate trick for adapters that can't), a receive monitor that cuts packets at
  the BREAKs the port reports, scenes with crossfades, chases, and a fixture patch with named sliders.
  Needs an adapter that can produce (or report) a BREAK.
- **Library**: IndexedDB storage with search, tags and folders; export/import as validated JSON
  (merge or replace); **share a packet or register map as a link** (compressed into the address; nothing
  is uploaded); custom protocol editor.
- **Command palette** (`Ctrl/⌘ + K`): type to go to a page, connect or disconnect, open any demo port,
  pick a Builder or Sniffer protocol, switch theme, or run the page's primary action. Cards with a
  heading (Builder, DMX) collapse, and the layout is remembered.
- **Polish**: light/dark/system theme, keyboard shortcuts (`?` lists them), responsive down to tablet
  width, a Help page (wiring, termination, adapters, troubleshooting), installable and offline-capable.

## Browser support

Serial access needs the **Web Serial API**: **Chrome or Edge on desktop**, over HTTPS or `localhost`.
In other browsers the app starts in offline mode (builder, library, plot replay, saved captures).

## Network connections

A browser cannot open TCP sockets, so a one-file helper relays for the page:
`node tools/bridge/rs485-bridge.mjs --target tcp://192.168.1.50:502`, then **Network** in the top bar.
Modbus TCP (builder, poller, sniffer, and the simulator answering a SCADA), BACnet/IP (device discovery with Who-Is, ReadProperty) and serial servers in raw TCP mode work now. See [`docs/NETWORK.md`](docs/NETWORK.md). What is not verified or not built yet: [`docs/ROADMAP.md`](docs/ROADMAP.md#future-scope).

## Try it without hardware

Open any **Demo** port in the top bar: a Modbus RTU, ASCII or TCP slave, a DNP3 outstation (or a DNP3 master that polls you), a BACnet MS/TP
node, two BACnet/IP devices, a PROFIBUS DP slave, a DMX512 source (for the monitor), a loopback, a simulated bus conversation
(for the Sniffer), or a master that polls you (for the Simulator).

## Protocol status

How far each protocol has been checked. "Verified" means against published test vectors or reference
implementations; "from the standard" means written from the specification and tested by round trips, so
a capture from a real device is the next test.

| Protocol           | Builder | Sniffer | Notes                                                                                                                                                                                                                                                                            |
| ------------------ | ------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modbus RTU / ASCII | yes     | yes     | Verified (CRC/LRC vectors, spec examples); poller and simulator                                                                                                                                                                                                                  |
| BACnet/IP          | yes     | yes     | Over a network link only (UDP via the bridge). BVLC/NPDU/APDU from the standard, shares the MS/TP decoders; tested against the app's own demo devices and real UDP sockets, not real devices. Who-Is discovery and ReadProperty; no routing, no BBMD/foreign-device registration |
| Modbus TCP         | yes     | yes     | Over a network link only (see below). MBAP framing from the spec's examples; tested against the app's own slave and a real TCP server through the bridge. Poller and simulator; not tried on real hardware                                                                       |
| DNP3 (serial)      | yes     | yes     | Link CRC verified against a published frame; layers above from the standard. Master (poller) and outstation simulator, tested against each other; no unsolicited responses or control outputs                                                                                    |
| BACnet MS/TP       | yes     | yes     | Header CRC verified against a published header; data CRC and APDU encodings from the standard. Experimental node, not a token-passing master                                                                                                                                     |
| PROFIBUS DP        | yes     | yes     | From the standard only; treat decoded status bits as unverified. No GSD parsing                                                                                                                                                                                                  |
| DMX512             | sender  | monitor | Needs adapter support for BREAK; both BREAK methods are adapter-dependent                                                                                                                                                                                                        |
| Pelco-D / P        | yes     | no      | One-way protocol                                                                                                                                                                                                                                                                 |

## Development

Requires Node 18.18+ (CI uses Node 22).

```sh
npm install
npm run dev          # http://localhost:5173/rs485-toolkit/
npm test             # unit tests (Vitest)
npm run check        # svelte-check / TypeScript
npm run lint
npm run build        # production build in dist/
npm run preview      # serve dist/ on :4173
npm run screenshots  # regenerate docs/screenshots (needs `preview` running and Chrome)
npm run test:e2e      # browser tests: builds, then drives the app in Chrome (e2e/)
npm run tutorial:shots   # regenerate docs/tutorial (needs `preview` running and Chrome)
npm run tutorial:pdf     # docs/TUTORIAL.md → docs/RS485-Toolkit-Tutorial.pdf
```

Behind a network that can't reach npm over IPv6, run npm with `NODE_OPTIONS=--dns-result-order=ipv4first`.

Layout: `src/transport` (Web Serial and mock ports), `src/framing` (gap, delimiter, CRC splitter),
`src/protocols` (plugins and the request/response engine), `src/decode`, `src/modes/*` (one folder per
page), `src/store` (Dexie, import/export, sharing), `src/schema`, `docs/`. Decisions and trade-offs are
written down in [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Deploy

Pushing to `main` runs `.github/workflows/deploy.yml` (lint, type check, tests, build, deploy to
GitHub Pages). In the repository settings set **Pages → Source** to **GitHub Actions**. The site is served
from `/<repo-name>/`; the workflow passes the repository name as the build's base path
(`BASE_PATH`, default `/rs485-toolkit/`).

## Documentation

- [`docs/TUTORIAL.md`](docs/TUTORIAL.md): a hands-on tutorial (about 110 minutes, no hardware needed: it uses the Demo
  ports), also as a [PDF](docs/RS485-Toolkit-Tutorial.pdf)
- [`docs/NETWORK.md`](docs/NETWORK.md): connecting over TCP through the local bridge
- [`docs/PROTOCOL_PLUGINS.md`](docs/PROTOCOL_PLUGINS.md): the plugin interface, the built-in protocols and the custom protocol definition format
- [`docs/JSON_FORMAT.md`](docs/JSON_FORMAT.md): the `rs485kit/2` export format and versioning
- [`docs/DECISIONS.md`](docs/DECISIONS.md): what was decided where the spec was open, phase by phase
- [`docs/ROADMAP.md`](docs/ROADMAP.md): the multi-protocol plan (phases 9–13) and what is still open

## Privacy

Everything stays in your browser (IndexedDB). There are no analytics and no network calls at runtime. The one exception is a connection you start yourself with **Network**, which talks to the bridge on your own PC.
Data leaves your machine only when you export a file or copy a share link, and a share link keeps its
data in the part of the address after `#`, which browsers never send to a server.

## License

MIT. Third-party libraries are MIT, BSD or Apache-2.0 (Svelte, Vite, Dexie, Ajv, uPlot, fflate, Material Symbols icons,
workbox).
