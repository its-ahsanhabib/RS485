# RS485 Toolkit

Test RS485 devices and protocols (Modbus RTU first) from a web page: build and send frames, poll large
register ranges, passively sniff and decode a bus, plot values live, answer as a simulated slave, and
keep everything in a JSON library. **No server, no install, no account**: it runs entirely in your
browser and talks to the serial adapter through the Web Serial API.

**Live app:** `https://<your-github-username>.github.io/rs485-toolkit/` (once deployed; see
[Deploy](#deploy)). Works offline after the first visit.

|                                                                                            |                                                                                 |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| ![Builder](docs/screenshots/builder.png)                                                   | ![Poller](docs/screenshots/poller.png)                                          |
| **Builder**: forms for every function code, hover a byte to see its field, decoded answers | **Poller**: 500 registers in chunks, register map, statistics, change highlight |
| ![Sniffer](docs/screenshots/sniffer.png)                                                   | ![Plot](docs/screenshots/plot.png)                                              |
| **Sniffer**: passive decode, request/response pairing, byte-level inspector                | **Plot**: live charts from the poller or the sniffer, replay saved captures     |
| ![Simulator](docs/screenshots/simulator.png)                                               | ![Plot in dark theme](docs/screenshots/plot-dark.png)                           |
| **Simulator**: answer a master from an editable register table                             | Dark theme (or follow the system)                                               |
| ![Library](docs/screenshots/library.png)                                                   | ![DMX](docs/screenshots/dmx.png)                                                |
| **Library**: packets, maps, jobs, captures, custom protocols; export/import/share          | **DMX512** sender (experimental)                                                |

## Features

- **Terminal**: send HEX (`01 03`, `0x01,0x03`, `0103`) or text, optional Modbus CRC16 / LRC and
  CR/LF, a 50,000-line log with HEX/ASCII/both, pause, clear, autoscroll, BREAK.
- **Builder**: forms generated from a protocol description for **Modbus RTU** (FC 01–06, 0F, 10, 17,
  raw), **Modbus ASCII**, **Pelco-D / Pelco-P** and **your own protocols**; live hex preview with
  field highlighting; timeout, retries, exception names; decoded register table (u16…f64, all word orders).
- **Poller**: bulk reads (FC 01–04) split into sequential requests (125 registers / 2000 coils) through
  one shared request queue, results grid with change highlight and error flags, statistics, and a
  register map editor (types, word order, scale, offset, units, bitfield, text; JSON and CSV import/export).
- **Sniffer**: strictly passive. Finds frames by bus silence, splits merged frames and re-joins fragments
  using the CRC, pairs responses with requests, filterable table with inspector, batched recording,
  JSON/CSV export, offline replay.
- **Plot**: uPlot charts of polled or sniffed values (one panel per unit, shared time axis), legend
  toggles, 10 s / 1 min / 10 min / all windows, pause, zoom and pan, cursor readout, CSV and PNG export,
  replay of saved captures. 8 series at 10 Hz for 10 minutes stays at 60 fps.
- **Simulator**: a Modbus slave (RTU or ASCII) answering from a register table you edit, with generated
  (sine, ramp, counter, random) values and an activity log.
- **DMX512** _(experimental)_: universe sender with a 512-channel slider grid. Needs an adapter that can
  produce a BREAK.
- **Library**: IndexedDB storage with search, tags and folders; export/import as validated JSON
  (merge or replace); **share a packet or register map as a link** (compressed into the address; nothing
  is uploaded); custom protocol editor.
- **Polish**: light/dark/system theme, keyboard shortcuts (`?` lists them), responsive down to tablet
  width, a Help page (wiring, termination, adapters, troubleshooting), installable and offline-capable.

## Browser support

Serial access needs the **Web Serial API**: **Chrome or Edge on desktop**, over HTTPS or `localhost`.
In other browsers the app starts in offline mode (builder, library, plot replay, saved captures).

## Try it without hardware

Open any **Demo** port in the top bar: a Modbus RTU or ASCII slave, a loopback, a simulated bus
conversation (for the Sniffer), or a master that polls you (for the Simulator).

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

- [`docs/PROTOCOL_PLUGINS.md`](docs/PROTOCOL_PLUGINS.md): the plugin interface, the built-in protocols and the custom protocol definition format
- [`docs/JSON_FORMAT.md`](docs/JSON_FORMAT.md): the `rs485kit/2` export format and versioning
- [`docs/DECISIONS.md`](docs/DECISIONS.md): what was decided where the spec was open, phase by phase

## Privacy

Everything stays in your browser (IndexedDB). There are no analytics and no network calls at runtime.
Data leaves your machine only when you export a file or copy a share link, and a share link keeps its
data in the part of the address after `#`, which browsers never send to a server.

## License

MIT. Third-party libraries are MIT, BSD or Apache-2.0 (Svelte, Vite, Dexie, Ajv, uPlot, fflate,
workbox).
