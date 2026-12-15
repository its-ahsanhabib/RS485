# RS485 Toolkit — Build Instructions for Claude Code

You are building **RS485 Toolkit**, a fully client-side web app for testing RS485 devices and protocols (Modbus RTU first). It is hosted as static files on **GitHub Pages**. There is **no backend**: all data lives in the browser (IndexedDB) and moves between machines only through JSON export/import.

Work through the phases below **in order**. Finish each phase and meet its acceptance criteria before starting the next. Commit at the end of each phase with a message like `phase-2: modbus rtu builder`. If something here is ambiguous, pick the simplest reasonable option, write it down in `docs/DECISIONS.md`, and keep going.

---

## 0. Hard constraints

- **Static only.** No server, no API, no analytics, no external network calls at runtime. Everything must work offline after the first load.
- **Transport: Web Serial API** (`navigator.serial`). It works only in Chromium (Chrome/Edge) desktop over HTTPS or on localhost. Detect support at startup. If it's missing, show a clear banner ("Use Chrome or Edge on desktop") and keep the app usable in offline mode (builder, JSON library, viewing imported captures).
- **Never write to the port in Sniffer mode.** The sniffer is strictly passive.
- **Storage:** IndexedDB for persistence. JSON export/import for portability. Do not use localStorage for anything larger than UI settings.
- **Language:** TypeScript, `strict: true`.
- **No heavy UI frameworks unless needed.** Use **Svelte 5 + Vite** (preferred) or vanilla TS. Keep the bundle small.
- **Licensing:** MIT for this repo. Only add MIT/BSD/Apache dependencies.

## 1. Tech stack

| Concern | Choice |
|---|---|
| Build | Vite + TypeScript |
| UI | Svelte 5 |
| Charts | `uplot` |
| Storage | `dexie` (IndexedDB) |
| JSON validation | `ajv` with a JSON Schema in `src/schema/` |
| Tests | `vitest` (unit), with fake serial ports for transport tests |
| Lint/format | `eslint` + `prettier` |
| PWA | `vite-plugin-pwa` (service worker, offline cache, manifest) |
| Deploy | GitHub Actions → GitHub Pages (`actions/deploy-pages`) |

Set Vite `base` to `/<repo-name>/` so asset paths work on Pages. Read the repo name from an env var with a sensible default.

## 2. Project layout

```
src/
  transport/
    serial.ts            # WebSerial wrapper: list, request, open, close, write, setBreak, read loop → events
    mock.ts              # In-memory loopback/fake port for tests and a "Demo" mode
  framing/
    gapFramer.ts         # time-gap framer (RTU): emits frames when silence > threshold
    delimiterFramer.ts   # start/end delimiter framer (ASCII, etc.)
    crcSplitter.ts       # splits merged chunks using CRC validity
  protocols/
    types.ts             # ProtocolPlugin interface (see §4)
    registry.ts
    modbusRtu.ts
    modbusAscii.ts       # phase 7
    pelcoD.ts            # phase 7
    custom.ts            # phase 7: user-defined JSON protocol
  crc/
    crc16modbus.ts  lrc.ts  checksum8.ts
  decode/
    dataTypes.ts         # uint16,int16,uint32,int32,float32,float64, word/byte order, scale, bitfields
    registerMap.ts
  modes/
    terminal/  builder/  poller/  sniffer/  plot/  library/
  store/
    db.ts                # Dexie schema
    exportImport.ts
  schema/
    rs485kit.schema.json
  ui/                    # shared components: HexView, FrameTable, PortSettings, Toasts
  App.svelte  main.ts
tests/
docs/
  DECISIONS.md  PROTOCOL_PLUGINS.md  JSON_FORMAT.md
.github/workflows/deploy.yml
```

## 3. Data model (JSON format `rs485kit/1`)

Every export is one JSON document. Write the JSON Schema to `src/schema/rs485kit.schema.json` and validate every import against it. Show human-readable errors when validation fails.

```json
{
  "schema": "rs485kit/1",
  "exportedAt": "2026-12-15T13:50:00Z",
  "bus": { "baudRate": 9600, "dataBits": 8, "parity": "none", "stopBits": 1, "interFrameMs": null },
  "packets": [
    {
      "id": "uuid",
      "name": "Read meter block",
      "protocol": "modbus-rtu",
      "fields": { "slave": 1, "fc": 3, "start": 0, "count": 10 },
      "hex": "01 03 00 00 00 0A C5 CD",
      "tags": ["meter"],
      "notes": "",
      "createdAt": "...", "updatedAt": "..."
    }
  ],
  "registerMaps": [
    {
      "id": "uuid", "name": "Energy meter X",
      "entries": [
        { "slave": 1, "table": "holding", "reg": 0, "name": "V_L1",
          "type": "float32", "wordOrder": "ABCD", "scale": 1, "offset": 0,
          "unit": "V", "plot": true }
      ]
    }
  ],
  "pollJobs": [
    { "id": "uuid", "name": "Meter poll", "slave": 1, "fc": 3, "start": 0, "count": 200,
      "maxPerRequest": 125, "intervalMs": 1000, "timeoutMs": 500, "retries": 1, "registerMapId": "uuid" }
  ],
  "captures": [
    {
      "id": "uuid", "name": "Site test 1", "bus": { "...": "..." }, "startedAt": "...",
      "frames": [
        { "t": 12.345, "dir": "rx", "hex": "01 03 14 ...", "crcOk": true,
          "protocol": "modbus-rtu", "kind": "response", "pairId": "f-17", "decoded": { } }
      ]
    }
  ]
}
```

- `t` is milliseconds relative to `startedAt` (from `performance.now()`).
- `dir`: `tx` (sent by us), `rx` (received), `bus` (sniffed, direction unknown).
- Import modes: **merge** (new IDs on conflict) or **replace**. Export options: everything, or the selected packets/maps/captures.
- Also export captures as **CSV** (timestamp, hex, decoded fields) and plot series as **CSV**.

## 4. Protocol plugin interface

```ts
export interface ProtocolPlugin {
  id: string;                         // "modbus-rtu"
  label: string;
  framing: 'gap' | 'delimiter' | 'fixed';
  fieldsSchema: object;               // JSON Schema used to auto-render the builder form
  build(fields: Record<string, unknown>): Uint8Array;           // include checksum
  parse(frame: Uint8Array, ctx?: ParseContext): ParsedFrame;    // never throws; mark invalid instead
  checkIntegrity(frame: Uint8Array): boolean;
  pair?(req: ParsedFrame, res: ParsedFrame): boolean;           // request↔response matching
  gapThresholdMs?(bus: BusSettings): number;
}
```

The builder UI must be generated from `fieldsSchema`, so adding a protocol means adding one file plus a registry entry. Document this in `docs/PROTOCOL_PLUGINS.md`.

## 5. Phases

### Phase 0: Scaffold and deploy
- Vite + Svelte + TS project, ESLint/Prettier, Vitest, PWA plugin.
- GitHub Actions workflow: on push to `main`, install, run tests, build, deploy to Pages.
- Layout: a top bar (port connect/disconnect + status + bus settings), left nav (Terminal, Builder, Poller, Sniffer, Plot, Library), main panel.
- Web Serial feature detection banner.
- **Accept when:** `npm run build` succeeds, tests run in CI, and the site deploys and loads offline on its second visit.

### Phase 1: Transport and raw terminal
- `serial.ts`: `requestPort()` (optional USB VID/PID filters), `open()` with baud (300–921600 plus a custom value), data bits 7/8, parity none/even/odd, stop bits 1/2. Also `close()`, `write(bytes)`, `setBreak(ms)` via `setSignals`. The continuous read loop emits `{bytes, t}` chunks. Handle disconnect events and errors cleanly (release locks, close the port, update the UI).
- Remember the last used port with `navigator.serial.getPorts()` and the last settings.
- Terminal: send as HEX (tolerant parsing: `01 03`, `0x01,0x03`, `0103`) or ASCII with optional CR/LF/CRLF. Optionally append a CRC (Modbus CRC16 / LRC / none). The log has a timestamp, a direction colour, and HEX/ASCII/both toggle. Pause, clear, autoscroll, max 50k lines (ring buffer).
- `mock.ts`: a fake port with loopback and a scripted Modbus slave, selectable as "Demo port" for working without hardware.
- **Accept when:** loopback echo works with the mock port, and unit tests cover HEX parsing and CRC functions using known vectors (`01 03 00 00 00 0A` → CRC `C5 CD`).

### Phase 2: Modbus RTU builder
- Implement `modbusRtu.ts` with FC 01, 02, 03, 04, 05, 06, 0F (15), 10 (16), 17 (23), plus raw/custom FC.
- Builder form (auto-generated) → live hex preview with field highlighting (hover a byte to see which field it belongs to) → Send.
- Response handling: timeout, retries, CRC check, exception responses (FC | 0x80) with readable exception names (01–0B).
- Decode response registers as a table showing address (zero-based and 4xxxx-style), raw hex, and the value in the selected data type.
- **Accept when:** unit tests cover build and parse for every FC, including exceptions and bad CRC, and the end-to-end exchange with the mock slave works.

### Phase 3: JSON packet library
- Dexie DB with tables: packets, registerMaps, pollJobs, captures, settings.
- Library UI: list/search/tag/folder, duplicate, edit, delete, "send now", multi-select export.
- Export to a downloaded `.json` file (and use `showSaveFilePicker` when available). Import by file picker or drag-and-drop, with schema validation, then merge/replace.
- Auto-save; show storage usage (`navigator.storage.estimate()`) and request `navigator.storage.persist()`.
- **Accept when:** an export → wipe DB → import round trip yields identical data (add a test for this).

### Phase 4: Bulk poller and register map
- Poll job: slave, FC (01–04), start, count, max per request (default 125 registers / 2000 coils), interval, timeout, retries.
- Split large ranges into sequential requests. **Never overlap requests on the bus.** Use a single request queue for the whole port, shared by all modes that transmit.
- Results grid: address, name (from the register map), raw, decoded value, unit, last-updated time, error flag. Changed values flash briefly.
- Register map editor: type (u16/i16/u32/i32/f32/f64/bitfield/ascii string), word order (ABCD/BADC/CDAB/DCBA), scale, offset, unit, and a plot checkbox. Import/export register maps as JSON and CSV.
- Statistics: requests, responses, timeouts, CRC errors, average response time.
- **Accept when:** 500 registers poll in chunks against the mock slave at a 1 s interval with no queue overlap; unit tests cover the data type decoders and every word order.

### Phase 5: Sniffer (passive)
- Read-only mode: the UI disables every transmit path while the sniffer runs.
- `gapFramer.ts`: frame boundary when silence exceeds `max(minGapMs, 3.5 × charTime) + slackMs`, where charTime = (1 + dataBits + parityBit + stopBits) / baud. Make `minGapMs` and `slackMs` user-adjustable (defaults: 2 ms and 1.5 ms). Use an idle timer so the last frame is emitted without waiting for the next chunk.
- `crcSplitter.ts`: when a frame fails CRC, search for split points where both parts pass CRC (bounded search, and prefer split points that match known Modbus frame lengths for the FC). Mark frames that couldn't be recovered as `crcOk: false`. Don't drop them.
- Classify each frame as request or response using length and FC heuristics plus the previous frame. Pair each response with the most recent matching request (same slave and FC). Responses then inherit the start address, so register values become addressable.
- Frame table: time, Δt, slave, FC, kind, length, CRC status, summary. Click a row to open a hex inspector with decoded fields. Filters: slave, FC, CRC ok/bad, text search. Show live counters.
- Record to a capture (stored in IndexedDB in batches, not per frame). Stop and save. Export as JSON/CSV.
- Show a help note: on Windows, set the FTDI latency timer to 1 ms for accurate framing.
- **Accept when:** a unit test feeds a synthetic byte stream with realistic chunking (including merged frames and split frames) to the framer + splitter + pairer and gets back the exact expected frames and pairs.

### Phase 6: Plotting
- uPlot live charts. Series come from (a) poller register values with `plot: true`, and (b) values extracted from paired sniffer responses through the register map.
- Multiple series with a legend toggle, auto/fixed Y axis, a rolling time window (10 s / 1 min / 10 min / all), pause, zoom/pan, and a cursor readout.
- Replay mode: open a saved capture and plot its values offline, with no port connected.
- Export the visible series as CSV and the chart as PNG.
- Performance target: 8 series × 10 Hz for 10 minutes with no UI jank. Use typed arrays and ring buffers, and batch updates with `requestAnimationFrame`.
- **Accept when:** the mock slave generating a sine wave plots smoothly, and replaying a saved capture reproduces the same plot.

### Phase 7: More protocols
Add as plugins, each with unit tests from published example frames:
1. **Modbus ASCII**: `:` … LRC … CRLF, delimiter framer.
2. **Pelco-D**: 7-byte frames, 0xFF sync, checksum. **Pelco-P**: 8-byte frames, 0xA0 / 0xAF, XOR checksum.
3. **DMX512**: transmit-only universe sender at 250 kbaud with 8N2, BREAK via `setSignals`, and a 512-channel slider grid. Mark it experimental (adapter support varies).
4. **Custom protocol (JSON-defined)**: the user describes the framing (gap/delimiter/fixed length, header bytes), fields (name, offset, length, type, endianness), and checksum (none/sum8/xor8/crc16-modbus/crc16-ccitt/crc8). The builder and decoder are generated from it. Custom protocols are exported and imported with the rest of the JSON.

### Phase 8: Polish
- Dark/light theme, keyboard shortcuts (send, pause, clear), responsive layout down to tablet width.
- Share a single packet or register map as a URL (compressed JSON in the URL hash; nothing goes to a server).
- Optional **Modbus slave simulator** mode: the app answers requests from a register table you can edit. Uses the same request queue, and is disabled while sniffing.
- Help page: wiring (A/B, termination 120 Ω, common GND), adapter tips, browser support, FTDI latency.
- README with screenshots, a link to the live app, and the feature list.

## 6. Quality rules

- Parsers must **never throw** on malformed input. Return a result object with `valid: false` and a reason.
- All byte manipulation uses `Uint8Array` / `DataView`. No string concatenation for binary data.
- One serial write queue for the whole port. Writers await their turn; the sniffer holds an exclusive read-only lock.
- Keep the read loop running independently of UI rendering. Throttle UI updates (≤ 30 fps) and use virtualised lists for large tables.
- Every protocol and CRC function has unit tests with known-good vectors. Run `npm test` and `npm run build` before every commit. Both must pass.
- Keep `docs/JSON_FORMAT.md` in sync with the schema. If the schema changes, bump `rs485kit/N` and write a migration in `exportImport.ts`.

## 7. Definition of done (v1 = phases 0–6)

- Deployed on GitHub Pages and works offline.
- Connects to a real USB-RS485 adapter in Chrome/Edge, builds and sends Modbus RTU frames, polls large register ranges, passively sniffs and decodes traffic, plots values live and from saved captures.
- All user data stays in the browser and survives reloads. A full JSON export/import round trip is lossless.
- CI green, tests passing, README complete.

Start with Phase 0 now. After each phase, print a short summary: what was built, the test results, and any decisions logged.
