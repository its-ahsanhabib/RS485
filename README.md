# RS485 Toolkit

A client-side web app for testing RS485 devices and protocols (Modbus RTU first), using the
[Web Serial API](https://developer.mozilla.org/docs/Web/API/Web_Serial_API). No backend: your data
stays in the browser (IndexedDB) and moves between machines only through JSON export/import.

> Status: early development (phase 7: more protocols). See `prompt.md` for the roadmap.

## What works today

- Terminal: send HEX or ASCII (optional Modbus CRC16 / LRC and CR/LF/CRLF), live log with
  HEX/ASCII/both, pause, clear, autoscroll, 50k-line ring buffer.
- Real serial ports (Chrome/Edge) with 300–921600 baud or a custom rate, 7/8 data bits, parity,
  1/2 stop bits, BREAK, reconnect to the last port.
- Builder: Modbus RTU FC 01–06, 0F, 10, 17 and raw function codes from an auto-generated form, with
  a live hex preview (hover a byte to see its field), timeout/retries, exception names and a
  decoded register table (u16/i16/u32/i32/f32/f64, all word orders).
- Library: save packets from the Builder, search by name/bytes/notes/tags, filter by folder and tag,
  duplicate, edit, delete and "send now". Everything is stored in your browser (IndexedDB) and
  auto-saved; export/import as validated JSON (merge or replace), drag-and-drop import, captures as CSV.
- Poller: poll large ranges (FC 01–04) in sequential chunks through one shared request queue, with
  interval/timeout/retries, a live results grid (change highlight, errors flagged), statistics, and
  a register map editor (u16…f64, all word orders, scale/offset, bitfield, text) with JSON and CSV
  import/export.
- Sniffer (passive, strictly read-only): finds frames by bus silence, splits merged frames and
  re-joins fragments using the CRC, classifies requests/responses and pairs them, shows a filterable
  frame table with a byte-level inspector, records captures in batches (export JSON/CSV) and replays
  saved captures offline.
- Plot (uPlot): live charts of poller registers marked "Plot" and of values pulled from sniffed
  responses through a register map; one panel per unit on a shared time axis, legend toggles,
  10 s / 1 min / 10 min / all windows, auto or fixed Y, pause, zoom and pan, cursor readout, CSV and
  PNG export, and offline replay of saved captures. Handles 8 series at 10 Hz for 10 minutes at 60 fps.
- More protocols: Modbus ASCII, Pelco-D and Pelco-P (one-way), a DMX512 universe sender with a 512-channel
  slider grid (experimental: needs an adapter that can send a BREAK), and **custom protocols** described
  in JSON (framing, header, fields, checksum) from which the Builder form and decoder are generated;
  they are saved and exported with everything else (format `rs485kit/2`; v1 files still import).
- **Demo port** (no hardware): loopback, a scripted Modbus RTU slave, or a Modbus ASCII slave, or a live-looking bus conversation for the Sniffer.

## Browser support

Web Serial works in **Chrome or Edge on desktop**, over HTTPS or on `localhost`. In other browsers
the app runs in offline mode (builder, JSON library, viewing imported captures). After the first
visit the app also works without a network connection.

## Development

Requires Node 18.18+ (CI uses Node 22).

```sh
npm install
npm run dev        # http://localhost:5173/rs485-toolkit/
npm test           # unit tests (Vitest)
npm run check      # svelte-check / TypeScript
npm run lint
npm run build      # production build in dist/
npm run preview    # serve dist/
```

The site is served from `/<repo-name>/` on GitHub Pages. Set `BASE_PATH` to override the default
base path `/rs485-toolkit/`.

## Deploy

Pushing to `main` runs `.github/workflows/deploy.yml`: lint, type check, tests, build, then deploy
to GitHub Pages. In the repository settings, set **Pages → Source** to **GitHub Actions**.

## License

MIT
