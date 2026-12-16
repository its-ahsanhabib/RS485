# Decisions

Choices made where the spec was open, newest last.

## Phase 0

- **Repo name / base path.** Vite `base` comes from `BASE_PATH` (or `VITE_BASE`), default
  `/rs485-toolkit/`. CI sets `BASE_PATH=/<repo-name>/` from `github.event.repository.name`.
  Dev and preview use the same base, so local URLs look like production.
- **Node versions.** CI uses Node 22. The toolchain is pinned so it also runs on Node 18.18+:
  Vite 6, `@sveltejs/vite-plugin-svelte` 5, Vitest 3, `vite-plugin-pwa` 1.x, ESLint 9, TypeScript 5.9.
  Newer majors (Vite 7, PWA plugin 2, ESLint 10, jsdom 27+) need Node 20+.
- **`serialize-javascript` override → 6.0.2.** `workbox-build` → `@rollup/plugin-terser` pulls
  `serialize-javascript@7`, which needs a global `crypto` that Node 18 lacks inside terser's worker
  threads. 6.0.2 is the last 6.x (it has the XSS fix) and is API-compatible. Drop the override once
  Node 18 support is no longer wanted.
- **PWA icons are SVG** (`sizes: "any"`, plus a maskable variant). Chromium accepts SVG manifest
  icons; this avoids shipping binary PNGs. Add PNGs if another browser needs them.
- **Service worker:** `registerType: 'autoUpdate'`, registered from `main.ts`; the whole app shell
  (`js, css, html, svg, webmanifest`) is precached, with `index.html` as navigation fallback.
- **UI settings in localStorage.** Only the bus settings, current mode and "banner dismissed" flag
  (key `rs485kit.ui.v1`). Everything else goes to IndexedDB from phase 3.
- **Global state** lives in `src/app/state.svelte.ts` (Svelte 5 `$state`). `src/app/` is an extra
  folder beyond the spec's layout, for app-wide state and settings.
- **Unit tests run in Node** (no jsdom: current jsdom needs Node 22). Code that touches browser
  globals takes them as injectable parameters (see `detectSerialSupport`, `loadUiSettings`).
  `fake-indexeddb` is installed for the phase 3 Dexie tests.
- **Web Serial types** come from `@types/w3c-web-serial` (MIT).
- **CI also runs on pull requests** (lint, type check, tests, build) but only deploys from `main`.

## Phase 1

- **`Transport` interface** (`src/transport/transport.ts`) is the only thing the app talks to.
  `SerialTransport` (real port) and `MockTransport` (demo/tests) both implement it, so every mode
  works identically on hardware and on the Demo port.
- **One write path.** All transmitting code calls `send()` in `src/app/connection.ts`, which chains
  writes (never two at once) and refuses to transmit while a mode holds `lockReadOnly()`. The sniffer
  (phase 5) will take that lock, which makes "never write in Sniffer mode" a property of the code, not
  of each UI. `SerialTransport` additionally orders `write()` and `setBreak()` internally.
- **TX is logged before the write**, stamped with `performance.now()`, so a fast echo can never
  appear before the frame that caused it. A failed write adds an error line.
- **Read errors.** Framing/parity/overrun errors are reported via `onError` and reading continues
  (Chrome gives a fresh `readable`). A missing `readable` means the device is gone: locks are
  released, the port is closed once, and a `lost` close event is emitted (UI shows an error state).
- **Read buffer 16 KiB** (Chrome's default is 255 bytes, which can overrun at 921600 baud).
- **Remembering the port.** Only the USB vendor/product ids go to localStorage
  (`rs485kit.lastPort.v1`); on startup `getPorts()` is matched against them and the top bar offers
  "Reconnect <id>". The picker is never skipped silently. Bus settings were already persisted in phase 0.
- **Terminal log** is a 50,000-line ring buffer, independent of the view: it keeps recording while
  other modes are shown. Chunks longer than 32 bytes are split into several rows so every row has the
  same height, which the virtual list needs. UI refresh is throttled to ~30 fps. **Pause freezes the
  view only**; capture continues, and Resume shows what arrived meanwhile.
- **Send order:** payload, then checksum over the payload, then line ending. Checksum options:
  none / Modbus CRC16 (low byte first) / LRC. An empty payload sends nothing.
- **Hex input** accepts `01 03`, `0x01,0x03`, `0103`, `01:03`, `\x01\x03`. A single digit is a byte
  (`1` → `01`); longer tokens need an even digit count. **ASCII input** supports `\r \n \t \0 \\ \xNN`.
- **Mock Modbus slave** (`modbusSlaveSim.ts`) implements FC 01–06, 0F, 10, 17 and exceptions 01–03,
  stays silent on bad CRC / other unit id / broadcast, and has a sine wave on holding register 0
  (cosine on 1) for the phase 6 plot demo. It is reused later as the slave simulator (phase 8).
- **Extras beyond the spec:** a "Send BREAK" control in the terminal (exercises `setBreak`), and a
  `MockTransport.simulateUnplug()/simulateLineError()` hook used by tests.

## Phase 2

- **Field spans come from `parse`, not `build`.** The same code highlights the request being built,
  a received response, and (phase 5) sniffed frames in the inspector.
- **One schema for all function codes.** `fc` is an integer with `x-options` plus "Other / custom…";
  other inputs appear through `x-showWhen`. FC 0F/10/17 take the quantity from the length of the
  value list, so the byte count can't be wrong by accident; use "Allow out-of-spec values" or a raw
  frame to send deliberately broken requests.
- **"Allow out-of-spec values"** (default off) lifts the Modbus limits so users can test how devices
  reject them (e.g. 200 registers). Not in the original spec; without it the tool couldn't provoke
  exception 03 for an oversized count.
- **Response length is determined from the frame** (byte count / fixed sizes) so a response ends as
  soon as it is complete; unknown function codes fall back to a silence gap. Late bytes of a
  _previous_ timed-out attempt are not distinguished from the next response (same as any simple master).
- **TX echo** (adapters that receive their own transmission) is _not_ auto-detected: FC05/06 responses
  are identical to their requests, so auto-detection would be ambiguous. A "Strip TX echo" checkbox
  drops the echo, including one that arrives split across chunks.
- **Timeout** starts when the write was handed off and is extended by the request's wire time
  (`bytes × character time`), so slow baud rates don't time out while still transmitting.
  Retries happen on timeout, CRC error and unexpected frames, never on a valid exception.
- **Bus silence:** before every attempt the engine waits for the inter-frame gap since the last
  byte seen in either direction. Broadcasts (slave 0) are not awaited but hold the queue for 100 ms.
- **Request queue** (`src/app/requestQueue.ts`): `runExclusive()` serialises whole request/response
  transactions across modes. Phase 4's poller will use the same function. Manual sends from the
  Terminal are single writes and may interleave; they are not request/response transactions.
- **Data types** (`src/decode/dataTypes.ts`) already cover u16/i16/u32/i32/f32/f64 with all four word
  orders (and encoding, tested by round trip). Phase 4 adds bitfield/ascii and scale/offset on top.
- **Address display:** zero-based protocol address plus the classic Modicon number (40001-style,
  6 digits above 9999) for the table the function reads.
- **Builder state** (`src/modes/builder/state.svelte.ts`) is module-level, so form contents and the
  last result survive switching modes.

## Phase 3

- **Frames of a capture live in a separate table** (`captureFrames`, chunks of 500 frames keyed by
  `[captureId+seq]`) next to a small `captures` row with `frameCount`. The spec lists five tables;
  this sixth one exists so the sniffer (phase 5) can append batches without rewriting the whole
  capture. Export/import still use the single nested `captures[].frames` form of the format.
- **Packet `folder`** (optional string) was added for the folder requirement. The format's
  register-map `table` uses `coils` (plural) to match the decoder's `RegisterTableName`.
- **Validation is strict:** unknown fields are errors, so typos aren't silently lost and a
  round trip can't drop data. Duplicate ids within a file are rejected. IDs are any non-empty string.
- **Merge semantics:** same id + identical content → skipped; same id + different content → stored
  as a copy under a new id. This makes "import the same backup twice" a no-op instead of doubling
  the library, while still never overwriting anything.
- **Replace semantics:** only sections present in the file are replaced, so importing a selected
  export of packets doesn't wipe register maps and captures. "Export everything" always includes
  all four sections.
- **Atomic import:** one Dexie transaction over every data table; a failure rolls everything back
  (tested by making a write fail half-way).
- **Migrations:** `MIGRATIONS` is empty (version 1 is the first). The machinery, the "file is newer"
  message and the "no migration from N" error are in place and tested. Custom protocols (phase 7)
  will bump to `rs485kit/2` with the first real migration.
- **Auto-save:** library edits write to IndexedDB immediately (Details dialog saves 400 ms after the
  last keystroke); the builder form is saved to the `settings` table (debounced 500 ms) and restored
  on startup. The existing localStorage use stays limited to UI settings and the last port's USB ids.
- **Persistence:** `navigator.storage.persist()` is requested on load and from the Library page;
  the page shows usage, quota and whether it was granted.
- **Saving files:** `showSaveFilePicker` when present (Chrome/Edge), otherwise a normal download; a
  cancelled picker is not an error. Import by file picker or drag-and-drop anywhere on the Library.
- **"Send now"** uses the builder's timeout/retries/echo settings and reports the result as a
  toast; packets of a protocol without a plugin are sent raw without waiting for a response.
- **Svelte state vs IndexedDB:** data that is written to IndexedDB must not be a `$state` proxy
  (structured clone fails). The parsed import file is held with `$state.raw`; this was found by the
  browser test, not by the unit tests.
- **Bundle:** Dexie and Ajv raised the main chunk from ~60 KB to ~133 KB gzipped. Ajv could be loaded
  lazily on first import if size matters later.
- **Dialogs and toasts** are in-app (`<dialog>`), not `window.confirm`, so destructive actions are
  explained in context and work the same everywhere.
- **Tests under Node 18:** Dexie's `close()` needs a global `CustomEvent`, which Node 18 lacks; the
  store tests install a tiny polyfill (`tests/helpers/polyfills.ts`). Browsers and Node 22 (CI) have it.

## Phase 4

- **One request at a time, for every mode.** `runExclusive()` (src/app/requestQueue.ts) wraps each
  chunk request. The poller submits chunks one by one rather than holding the queue for a whole
  cycle, so a Builder request or "Send now" is served between two chunks instead of waiting up to a
  full cycle. Tests count overlapping writes on the mock wire (0 with the queue, >0 without: a
  negative control proves the detector can fail).
- **Interval is start-to-start.** A cycle that takes longer than the interval is followed
  immediately by the next one; cycles never overlap. Interval 0 means "back to back".
- **Chunk limits** follow the spec: 125 registers, 2000 coils per request by default; the form
  refuses more than the protocol allows (use the Builder's out-of-spec option to probe a device).
- **Failure handling.** A chunk that fails (timeout, CRC, exception, short reply) keeps its old
  values on screen, flagged with the reason (⚠ + tooltip), and the next chunks still run. Polling
  stops by itself only when it cannot continue (port lost / not connected / transmit locked).
  Polling also stops when the connection closes.
- **Statistics count attempts, not results:** `requests` is every frame sent (retries included),
  `responses` counts valid answers (data or exception), `timeouts` and `crcErrors` count failed
  attempts. This needed a per-attempt `onOutcome` hook in the exchange engine. Average/min/max are
  over responses only.
- **Results store** is typed arrays (value, valid, updatedAt, changedAt) plus an error per register;
  the grid builds only the visible rows (virtual list, 24 px rows), so 65 536 registers stay cheap.
  A value "changed" only from the second read on, so first load doesn't flash. The change highlight
  lasts 700 ms and fades out with a CSS transition. UI redraws are throttled to ~30 fps.
- **Register map layout:** an entry claims as many registers as its type needs (float32 = 2, f64 = 4,
  ascii = `length`). Entries that start inside another entry, or stick out of the polled range, are
  not shown and their registers appear as plain u16 rows. First entry wins for duplicates. Only
  entries for the job's slave and table are used. Coil/discrete tables always decode as ON/OFF.
- **Scale/offset** apply to numeric types as `raw × scale + offset`; with defaults the raw value is
  shown unchanged, otherwise float noise is trimmed (10 significant digits, 15 for f64).
- **bitfield** shows the 16-bit value in hex and the list of set bits; **ascii** shows two
  characters per register (high byte first), trailing NUL/space trimmed, other non-printables as `.`.
- **Map editor saves each edit immediately** (on change/blur) after validating it; an invalid value
  is rejected with a message and the input reverts. There's no local copy to get out of sync with
  the database. CSV needs `reg,name,type`; other columns default (slave 1, table holding). Any
  error in a CSV aborts the whole import and lists line-numbered problems rather than importing
  part of a file. Importing a JSON map in the Poller always creates new maps (new ids); id-aware
  merging stays on the Library page.
- **Only one poll job runs at a time.** Several jobs could be queued through the same queue but
  the grid, statistics and plot hand-off are per job; kept simple on purpose.
- **Plot hand-off for phase 6:** after each cycle `pollSamples` emits `{t, key, name, unit, value}`
  for mapped entries marked `plot` whose registers were all refreshed during that cycle (so a
  float32 split across two chunks is still handled).
- **Job form** is persisted as a draft (settings table) like the Builder; "Save job" stores it in
  the library's poll jobs. `Max per request` defaults to the protocol limit and follows the function
  code until the user changes it.

## Phase 5

- **Passive by construction, not by UI.** Starting the sniffer takes the read-only lock in
  `connection.ts` (`lockReadOnly('Sniffer')`); `send`, `sendBreak` and therefore every request
  (Builder, Poller, "Send now") are refused there, whatever the UI does. The sniffer pipeline itself
  has no way to transmit. Verified at the wire: with the poller having sent 6 frames, forcing every
  disabled Send/BREAK/Start control and the Enter key during sniffing left the port at 6 writes and
  0 breaks. A running poller is stopped (with a notice) before the lock is taken. The lock is
  owned: a stale owner cannot release someone else's lock.
- **Frame gap** = `max(minGap, 3.5 × char time) + slack` with defaults 2 ms and 1.5 ms, both editable
  while sniffing; a fixed `interFrameMs` in the bus settings replaces the 3.5-character term. Timers
  have whole-ms resolution, so the idle-flush delay is rounded **up**; rounding down made the idle
  flush fire up to 1 ms before the gap rule (found by a test).
- **Merged frames are split by CRC** (`splitFrames`): dynamic programming over start offsets finds a
  way to cover the whole chunk with CRC-valid frames, preferring split points that match the lengths
  the function code allows. A coincidental CRC match inside a frame can't derail it (tested with a
  brute-forced frame that has one). If no full cover exists (a frame was corrupted) every valid frame
  is still recovered and the rest comes back as `crcOk: false` pieces. Bounded: ≤ 256 bytes per
  frame, chunks above 1024 bytes are not searched. Randomised tests: 3000 merged sequences of every
  function code split back exactly; 400 corrupted ones never lose a byte.
- **Fragment re-joining** (not in the spec, found necessary by the browser test): a frame can reach
  the sniffer in pieces with a pause longer than the gap (adapter bursts, timer jitter), which would
  show up as two tiny bad-CRC frames. A CRC-failed _tail_ is therefore held for up to
  `max(30 ms, 4 × gap)`; if the next chunk completes it into valid frames they are joined (shown
  as "re-joined"), otherwise the fragment is reported as a bad-CRC frame once the wait is over.
  A bad fragment is never glued onto an unrelated valid frame. Trade-off: bad-CRC frames appear up
  to ~30 ms late. With a 16 ms FTDI latency timer at low baud rates frames are chopped much finer than
  this can repair, hence the help note to set the latency timer to 1 ms.
- **Request/response classification** is stateful: a response is paired with the most recent request
  of the same slave and function (a newer request replaces an unanswered older one). Cases a length
  rule can't settle are decided against the pending request: FC05/06 echoes (identical frames), FC01/02
  responses as short as a request, FC15/16 echoes, byte counts matching the requested quantity.
  Known limit: two _identical_ FC05/06 requests in a row without a response in between look like a
  request and its echo. Unknown function codes: the next frame with the same function is the answer.
  Broadcasts (slave 0) never expect an answer. Responses with no request (we joined mid-conversation)
  are shown flagged `?` and have no register addresses.
- **Table data is compact** (hex string + a few fields); the inspector re-parses on demand, so 50,000
  rows cost little. A filter keeps an index of matching frames that updates as frames arrive (no
  rescans per redraw). The capture keeps everything; the table keeps the newest 50,000.
- **Recording** writes batches of 200 frames or every second (whichever first), serialised, into the
  chunked capture store from phase 3; a failed write stops recording with a message instead of
  losing the session silently. Stopping with zero frames deletes the empty capture. The capture is
  created at start so a crash still leaves what was written.
- **Capture format:** `pairId` is only on responses (`f-<request index>`), `dir` is `bus`, `kind`
  is `request`/`response`/`exception`/`unknown`, `decoded` carries the parsed fields incl. the
  inherited `startAddress`/`table` (documented in JSON_FORMAT.md; no schema change needed).
- **Viewing a saved capture** re-runs its raw frames through the same analyzer, so it works offline and
  gives the same kinds, pairs and counters as live (only the "split from merged" count, which isn't
  stored, shows 0). Up to the newest 200,000 frames are loaded.
- **Demo "bus traffic" port** (`busTraffic.ts`): a scripted master and two slaves with frames split
  in two, request+response merged into one chunk, corrupted responses (every 11th) and unanswered
  requests (every 13th), so the sniffer can be tried and tested without hardware.
- **Measuring "did it transmit?"** must be done at the wire: counting TX lines in the (virtualised)
  terminal log is unreliable. The browser test imports the app's own connection module from the dev
  server and reads the mock port's write counter.

## Phase 6

- **Data layer first, chart second.** `SeriesStore` (src/modes/plot/seriesStore.ts) holds one shared
  X column (Unix seconds) and one `Float64Array` per series, twice the capacity, used as a sliding
  window: when the end is reached the live part is copied back, so appends are O(1) amortised and a
  time window is a contiguous slice. Series without gaps are handed to uPlot as zero-copy views;
  only a series that has had a missing value is copied with `null` for gaps. Capacity is 100,000 rows
  (~2.8 h at 10 Hz); older rows are dropped and the page says so.
- **Rows, not per-series timestamps.** uPlot needs one X for all series, so each poll cycle (or each
  sniffed response) is one row; a series absent from a row is a gap. X is forced strictly increasing.
- **One Y axis per chart, never two.** Following the data-viz rules (no dual axes), series with
  different units go in separate stacked panels that share the time axis and crosshair; a chart is
  rebuilt only when its set of series changes.
- **Colour is a property of the series, not its rank.** Eight slots from the validated categorical
  palette (light and dark steps, checked with the validator against this app's own surfaces: all
  gates pass; four light-mode slots are below 3:1 contrast, which the rules answer with visible
  labels and a table view — both present). A series keeps its slot for the session. A 9th series is
  never given a generated hue: it is not plotted and the page names it. Text (legend, labels, ticks)
  always uses text colours; the colour lives in the line key and the line.
- **Labelling.** A legend always (toggle by clicking; hidden series are struck through and the line
  is removed); with ≤ 4 lines per panel the series names are also written at the right edge, nudged
  apart so they never overlap. The legend values show the newest value, or the values at the cursor
  while hovering (one readout for every series). A data table (newest 20 rows) and CSV give a way to
  read the numbers without hovering.
- **Redraw policy.** The chart runs its own `requestAnimationFrame` loop and redraws at most every
  33 ms (100 ms when more than 20,000 rows are in play), only when data or the visible range changed.
  Data is not pushed per sample: arrivals only append to the store (cheap). Live mode slides the window
  with the clock, so the line scrolls smoothly between samples.
- **Pause freezes the view, not the capture:** it pins the current X range; data keeps being collected
  and "Resume" (or Reset view) follows again. Zoom and pan work on the whole stored history (drag to
  zoom, wheel to zoom, Shift+wheel / ◀ ▶ / arrow keys to pan, double-click or 0 to reset).
- **Fixed Y** applies to every panel (a min/max pair); auto fits the data visible in the current X range.
- **Sources.** (a) the poller emits samples per cycle for entries marked _Plot_; (b) while sniffing,
  each paired response is decoded through the chosen register map (the response must have inherited
  its start address); (c) replay: a saved capture's raw frames are run through the same analyzer and
  decoded with the chosen map, with no port. Live and replay produce the same series, colour slots and
  values; their absolute times can differ by < 1 ms because the capture file stores its start time with
  millisecond precision (tested, and checked in the browser on a real recording).
- **Numbers are cleaned** to 12 significant digits where they are stored or exported (0.1 × 1198 is
  119.8, not 119.80000000000001); found by the CSV check in the browser test.
- **Exports.** CSV: the visible X range and shown series (`time`, `t_s`, then one column per series;
  an empty cell for a gap). PNG: the panels' canvases stacked under a legend line on the surface colour.
- **Performance (measured in headless Chrome, 8 series, 10 minutes of history, then 12 s live at 10 Hz):**
  720 frames, average 16.7 ms (60 fps), 95th percentile 20.8 ms, worst 29.4 ms, **no** frame over 50 ms
  and no long task. The store benchmark in the unit tests asserts < 0.2 ms per batch and a worst
  append+window of < 25 ms.
- **Bundle:** the main chunk is ~188 KB gzipped now (uPlot added ~20 KB). Plot, Dexie and Ajv could be
  lazy-loaded if size matters.
- **A uPlot detail worth knowing:** it leaves the shared canvas text alignment centred after drawing
  axes, so custom drawing must set `textAlign` explicitly (the direct labels were drawn over the lines
  until I did).

## Phase 7

- **Plugin interface additions:** `expectsResponse(req)` (one-way protocols and broadcasts: send, don't
  wait; replaces the hard-coded "slave 0" test in the exchange engine), a `number` field type and
  `maxLength` for the generated form.
- **Builder is protocol-driven.** A picker lists whatever the registry holds (built-ins and custom);
  each protocol keeps its own form while you switch, and the whole set is auto-saved with the draft.
  "Edit" on a saved packet opens it with its own protocol. One-way protocols hide timeout, retries
  and echo handling. The old single-form draft from earlier versions is still read.
- **Modbus ASCII reuses Modbus RTU** instead of duplicating it: build = RTU build, drop the CRC, add LRC
  and line coding; parse = decode to the equivalent RTU frame, reuse that parser, map byte spans
  back onto the text. Same fields, same exceptions, same pairing. The demo "Modbus ASCII slave"
  assembles request lines with the delimiter framer and, like a real slave, stays silent on a bad LRC
  (it didn't at first: found by a test).
- **Delimiter framer** (`framing/delimiterFramer.ts`): start/end markers, chunks split anywhere (even
  inside CR LF), noise reported rather than lost, a new start marker inside an unfinished frame wins,
  overlong runs abandoned.
- **Pelco-D/P:** one shared action table; Pelco-P addresses are the 0–31 wire value. Published example
  frames (stop, pan, tilt, zoom, presets) are tests. The checksum is the sum (D) / XOR (P) of the
  documented byte ranges.
- **DMX512 is a mode, not a plugin** (no request/response frames). 250000 8N2, BREAK via `setSignals`
  held for a configurable time (default 1 ms; the standard asks for ≥ 88 µs, browsers can't time
  less), then start code + 1–512 slots at a chosen rate, capped to what the line allows (≈ 42 Hz for 512
  slots). BREAK and packet go out as one unit through the shared request queue, so nothing slips
  between them. DMX packets are not logged in the Terminal (30 × 513 bytes a second would bury it).
  The serial settings apply at port open, so the page offers "Use DMX settings" only while
  disconnected. Marked experimental in the UI: many adapters can't produce a BREAK. The universe,
  slot count, rate and BREAK are saved with the other settings.
- **Custom protocols are fixed-layout.** Every frame has the same size and layout (header, fields at
  fixed offsets, checksum, footer). That keeps the form, builder and decoder simple and checkable;
  variable-length payloads and length-prefix fields are out of scope. Requests and responses share one
  definition. Field types: uint/int (1–6 bytes, so values stay exact in JavaScript), float32/64, ascii,
  bytes; either byte order. Checksums: none, sum8, xor8, crc8 (poly 0x07), crc16-modbus, crc16-ccitt
  (CCITT-FALSE), each tested against its published check value for "123456789".
- **Format bump to `rs485kit/2`** (custom protocols travel with the data): schema constant, new
  `customProtocols` section with strict structure checks plus the same semantic checks as the editor,
  Dexie schema version 2 (new table), and the first real migration (1 → 2, stamping only). Tested with a
  real v1 file (import, convert, export identical) and in the browser. Exports are always v2.
- **Merging custom protocols:** the id is what packets refer to, so a clashing different definition is
  added under a new id and the incoming packets are re-pointed at it (never overwriting, never
  silently changing what a packet means).
- **Registry stays in step with the database** (`watchCustomProtocols`): a live query registers, replaces
  and unregisters plugins after every save, delete or import, so every list updates at once. Invalid
  stored definitions are skipped with a message instead of breaking startup.
- **Found by the browser test and fixed:** `PortSettings` decided "custom baud" once at creation, so
  changing the baud rate from another page (DMX) left the dropdown blank; it is now derived, and 250000 is
  a preset. Also, an abortable-sleep helper that added an abort listener per call and never removed
  it (a slow leak in long polling sessions) is replaced by one shared helper that does.
- **Bundle:** now ~204 KB gzipped.

## Phase 8

- **Theme:** `system` (default), `light` or `dark`, stored with the other small UI settings. The choice
  sets `data-theme` on the page; `system` removes it and the OS preference applies. The dark values
  appear twice in the CSS (media query and attribute) because CSS can't share one rule between them.
  The plot palette already had light and dark steps, and its charts rebuild when the theme changes.
- **Shortcuts:** Ctrl/⌘+Enter _run_ (send, start polling/sniffing/simulator/DMX), Alt+P _pause/stop_,
  Alt+C _clear_, Alt+1…9 switch page, `?` lists them. Each page registers what the three actions mean
  for it while it is on screen. Letters are matched by physical key so Option+P on a Mac still works;
  Ctrl+P, Ctrl+C and friends are left to the browser; a key already handled by an input is not run twice;
  nothing fires while a dialog is open; `?` is ignored in text boxes.
- **Responsive:** checked at 768 px and 820 px in both themes by scanning every page for content that
  extends past the viewport (outside deliberate scroll areas): none. The side navigation becomes a row at
  760 px.
- **Share links:** `#share=v1.<base64url(deflate(JSON))>`. The payload is an ordinary export document
  holding one record, so receiving it uses the same validation and merge as importing a file. A packet of a
  custom protocol carries that protocol's definition. Compression uses `fflate` (MIT, small). The
  receiver shows what it will add and only offers _merge_ (never replace); the link is removed from the
  address afterwards. A link over 8,000 characters is refused with advice to export a file. Decoding
  stops at 2 MB of output so a tiny hostile link can't expand into memory (tested with a 40 MB bomb).
  Links are versioned (`v1.`) so the format can change.
- **Simulator** is a page of its own. The engine (src/modes/simulator/engine.ts) frames incoming bytes by
  silence (RTU) or markers (ASCII), checks the CRC/LRC, answers requests for its unit from a register
  memory (reusing the demo slave's function-code handling), waits the 3.5-character turnaround, and sends
  replies one at a time through the shared request queue. It ignores frames for other units and
  bad checksums, executes broadcasts without answering, and **ignores its own reply coming back** (adapters
  that echo), otherwise it would answer itself. It cannot run while the sniffer is active (the sniffer's
  read-only lock refuses its transmissions, and starting the sniffer stops the simulator, DMX and the
  poller first), and the poller refuses to start while it runs. Registers can be generated (sine, ramp,
  counter, random); editing or writing a generated register replaces the generator. Memory and generators
  are saved (non-zero values only, up to 20,000).
- **Help page** covers wiring (A/B, 120 Ω termination at both ends, common ground, bias, topology),
  adapters (FTDI latency, direction control, echo, drivers), browser support, a page-by-page overview,
  troubleshooting by symptom, shortcuts and privacy.
- **README screenshots** are generated by `scripts/screenshots.mjs` driving the built app through its demo
  ports (so they can be regenerated after UI changes) and use `puppeteer-core` (Apache-2.0, dev only). The
  live-app URL in the README is a placeholder: it depends on the GitHub account and repository name.
- **Found by tests, fixed:** a generator test depended on the wall clock (a ramp wraps with time) and was
  flaky about one run in five; it now pins the clock. Checked eight times in a row.
- **Bundle:** ~222 KB gzipped (the main chunk includes every page).

## Phase 9: shared groundwork

- **Sniffer = frame finder + analyzer, chosen per protocol.** `FrameFinder` (`src/framing/frameFinder.ts`)
  turns chunks into `FoundFrame`s; `SnifferAnalyzer` classifies them (request/response, pairing). A
  `SnifferProtocol` (`snifferProtocols.ts`) bundles a finder factory, an analyzer factory, an integrity
  check for replaying captures, optional inspector decoding and column labels. Built in: Modbus RTU (the
  former pipeline, moved behind the interface) and Raw frames (by silence, no decoding).
- **Finders:** `GapFinder` (silence), `ModbusRtuFinder` (silence plus CRC splitting and fragment re-joining)
  and the generic `LengthFinder` for self-delimiting protocols: the protocol supplies a `probe(buf)` that
  says need-more / garbage / frame(length, crcOk). Junk and half-received frames are reported as one
  `crcOk:false` frame rather than dropped, so nothing disappears from the capture.
- **Non-regression:** the 57 pre-existing sniffer tests pass unchanged on the new pipeline.
- **Captures record which protocol wrote them** (`protocol` on each frame, absent = Modbus RTU), so a saved
  capture is replayed with the right analyzer (`analyzeCapture`). The plot replay skips non-Modbus frames.
- **New checksums:** CRC-16/DNP (check 0xEA82, residue 0x66C5, verified against published catalogue values),
  BACnet header CRC-8 and data CRC-16 (Annex G), PROFIBUS FCS (sum8). The BACnet standard text could not be
  retrieved here: those two are implemented from the algorithm, cross-checked against independent
  bit-by-bit references and a published header vector, and CRC-16/IBM-SDLC's known check value. A real
  MS/TP capture (Phase 11) is the final confirmation.
- **Baud limit 4 → 12 Mbaud**, with presets for PROFIBUS/DMX rates (45450, 93750, 187500, 500000, 1.5M … 12M).
  Whether a USB adapter reaches these is a hardware question.
- **Tests:** 561 (was 534): CRC vectors, baud range, finders, a stub protocol sniffed end to end.

## Phase 10: DNP3 (serial)

- **Layers** (`src/protocols/dnp3/`): `link.ts` (05 64 framing, 16-byte blocks each with CRC-16/DNP, control
  byte, a `probeLinkFrame` for the length finder), `application.ts` (transport segments, application
  header, IIN bits, object headers with start-stop/count/all ranges and index prefixes, decoding of the
  common groups: binary input g1/g2, binary output g10, CROB g12, counters g20-22, analog g30/g32, time
  g50-52, class data g60), `index.ts` (the `ProtocolPlugin`).
- **Published vector:** the "reset link states" frame `05 64 05 C0 01 00 00 04 E9 21` (master 1024 →
  outstation 1) is built byte for byte and its header CRC is checked in the tests.
- **Builder:** integrity poll, class 0 / class 1-3 event reads, binary/analog/counter reads, confirm,
  restarts, enable/disable unsolicited, delay measurement, three link-layer requests, and a custom
  function + object-header hex message. Requests only: the builder never makes responses.
- **Sniffer:** found by the length field (a bad header CRC resynchronises; a bad data CRC keeps the
  frame, marked BAD). Decodes link/transport/application; long fragments are reassembled to show the
  function on the last segment; responses pair by application sequence and swapped addresses.
- **Mock outstation** (`Demo: DNP3 outstation`, address 10): answers link status/reset/test and READs of
  binary, analog, counter and class 0 data; event classes are empty; unsupported functions set IIN2
  bit 0; broadcasts get no answer. A poll round-trips through `performExchange`.
- **Not done yet, deliberately:** the register-style Poller for DNP3 (the poller is built around Modbus
  register maps; an integrity/event poll is available through the Builder's send + repeat for now) and
  an outstation simulator of the Modbus-slave kind. Confirmed-data link retries, secure authentication
  (g120) and file transfer objects are out of scope. Only point types listed above are decoded; others
  stop decoding and say which object was not understood.
- **Honest limit:** no real DNP3 device or capture was available. Only the one published frame and the
  CRC-16/DNP vectors are external checks; the rest is written from the standard and cross-checked by
  round trips, so a real capture from an outstation is still the best next test.
- **Tests:** 579 (was 561).

## Phase 11: BACnet MS/TP

- **Frame layer** (`src/protocols/bacnet/mstp.ts`): `55 FF type dest src len(2) hdrCRC [data dataCRC]`, all
  eight standard frame types. Frames are found by the preamble, the header CRC and the length field (a bad
  header CRC resynchronises; a bad data CRC keeps the frame, marked BAD). The optional trailing 0xFF pad
  byte is not absorbed: it shows up as a one-byte BAD frame.
- **Above the frame** (`apdu.ts`): NPDU (routing fields, network messages), APDU types, tag reader, and
  precise decoding of Who-Is, I-Am, ReadProperty (+ACK) and WriteProperty, with object-type and property
  names; other services are shown as their raw tags. Not decoded: segmentation reassembly, ReadPropertyMultiple
  values, COV details.
- **Builder:** Token, Poll For Master, Reply To Poll, Test Request, Who-Is (all / range), I-Am, ReadProperty,
  WriteProperty (real or enumerated, with priority), custom NPDU+APDU hex.
- **Sniffer:** token traffic is shown (it is most of a real bus); poll-for-master, test and
  data-expecting-reply frames pair with their answers (type 7 Reply Postponed counts).
- **Experimental node** (`Demo: BACnet MS/TP node`, MAC 5, device 1001): not a token-passing master. It
  only does what a node may do without the token: Reply To Poll For Master, Test Response, and
  ReadProperty (a Device object and Analog Value 1). A Who-Is is answered with an I-Am when the token is
  next passed to it, which it then hands straight back.
- **Verification:** the header CRC is checked against the published header `06 7F 02 00 1D` → `90`, and
  Who-Is, I-Am and ReadProperty (+ACK) byte strings from the standard's encodings decode and re-encode
  exactly. I could not get the standard's own Annex G example frames, so the data CRC rests on the
  IBM-SDLC check value and residue (phase 9). A capture from a real MS/TP network is still the final test.
- **Tests:** 599 (was 579).

## Phase 12: PROFIBUS DP

- **Telegrams** (`src/protocols/profibus/telegram.ts`): SD1, SD2 (with or without SAPs), SD3, SD4 (token) and
  the short acknowledge E5, sum-mod-256 FCS (phase 9's `profibusFcs`) and the 0x16 end delimiter. Frames are
  found by delimiter and length (SD2's repeated length and second 68 must agree, else it resynchronises);
  a bad FCS or end delimiter keeps the telegram, marked BAD. Use **8E1** and the bus rate (45450, 93750,
  187500, 500000, 1500000 … 12M).
- **DP services** (`dp.ts`): named by SAP (55–62: Set_Slave_Add, Rd_Inp, Rd_Outp, Get_Cfg, Slave_Diag,
  Global_Control, Set_Prm, Chk_Cfg; no SAP = cyclic data exchange), with decoded Slave_Diag status bits,
  Set_Prm header (ident number, watchdog, min TSDR) and Global_Control commands.
- **Builder:** token, FDL status, data exchange, diagnosis, Set_Prm, Chk_Cfg, Global_Control, Get_Cfg,
  Rd_Inp, Rd_Outp, and a custom SD2 with function code, SAPs and data in hex.
- **Sniffer:** requests pair with the next answer from the station they addressed (E5 pairs with the
  pending request).
- **Demo slave** (`Demo: PROFIBUS DP slave`, address 3, ident 0x1234): walks the real start-up order and
  stays silent on data exchange until parameterised and configured. A wrong ident number or configuration is
  reported in the diagnosis. It is for the Demo port only; the roadmap's "experimental single-slave query on
  a quiet network" is just the Builder against a real slave.
- **Honest limit:** unlike CRC-16/DNP, I had no published PROFIBUS telegram or capture to test against and
  no copy of the standard. The telegram structure, FCS rule, SAP numbers, function codes and DP status/command
  bit meanings are written from my knowledge of IEC 61158 / EN 50170 and are tested by round trips and
  self-consistency only. Treat decoded status bits as unverified until checked against a real device or capture.
  GSD file parsing was not done.
- **Fixed on the way:** the phase 11 id `bacnet-mstp` (and now `profibus-dp`) was missing from the
  reserved built-in ids (my script edit silently missed the reflowed list), so a custom protocol could have
  taken it. Now covered by a test.
- **Tests:** 618 (was 599).

## Phase 13: DMX512 hardening

- **Second BREAK method, the baud-rate trick** (`src/modes/dmx/breakMethods.ts`): reopen the port at a low baud rate
  (9600–115200, chosen from the BREAK length; 90 kbaud gives 100 µs), send one `0x00` (its start bit and eight
  zero bits are the BREAK, its stop bit the mark-after-break), reopen at 250 kbaud 8N2 and send the packet.
  Web Serial cannot change the baud rate of an open port, so `SerialTransport.reconfigure()` closes and reopens
  it (the listeners stay; the DMX settings are restored even if the 0x00 write fails). Each packet therefore costs
  two reopenings: the sender caps this method at **20 Hz**. Whether the byte has left the adapter's FIFO when the
  port closes is adapter-dependent, which is why it is the fallback and not the default. The method is a
  per-session choice in the DMX page and is saved with the scene.
- **Receive monitor** (`receiver.ts`, `DmxMonitor.svelte`): Web Serial reports a BREAK as a `BreakError`; the
  transport already passed line errors on, so the connection layer now also publishes them (`onLineError`) and
  no longer toasts BreakErrors while a monitor listens. `DmxReceiver` cuts packets at each BREAK, tracks rate,
  slot count, start code and non-zero start codes, ignores bytes before the first BREAK, and reports 512-slot
  overruns. An adapter that never reports BREAKs shows bytes but zero packets, and the page says so. Not
  verified on real hardware: whether a given adapter delivers a stray 0x00 with the BREAK is unknown.
  The monitor and the sender exclude each other (a half-duplex line would hear itself).
- **Demo port** `Demo: DMX512 source`: 25 packets a second of 24 slots, each preceded by a BreakError, so the monitor
  can be tried without hardware.
- **Scenes, chases, fixtures** (`show.ts`, `DmxShow.svelte`): scenes are named snapshots of all 512 levels, recalled
  with a crossfade (or jump). A chase is ordered steps of scene + fade + hold, looping or once; the engine
  (`chaseFrame`) is a pure function of elapsed time, and later loops fade the first step from the last scene.
  Fixture presets (dimmer, RGB, RGBW, dimmer + RGB, 8-channel moving head) are patched at the next free
  address, get named sliders and a colour swatch, and overlaps or channels past 512 are flagged. Saved in
  the browser (`dmxShow` setting) through `sanitizeShow`, which repairs damaged data. They are **not** part of
  the rs485kit export yet: that would need a format v3 and a migration, so it is left until it is asked for.
- **Tests:** 25 new DMX tests (+ store tests), 647 in all (was 618).

## UI refresh (branch `ui-refresh`)

- **Icons:** Material Symbols (outlined, Apache-2.0) from the `@material-symbols/svg-400` dev dependency, imported
  as raw SVG and drawn inline in the current text colour (`Icon.svelte`). Only the names listed in `src/ui/icons.ts`
  are bundled (55 icons, about 25 KB before gzip); nothing is fetched at runtime, so the offline and no-network
  promises hold. Using Google's icon font from their CDN would have broken both. Buttons hold an icon and text
  (`<Icon name="send" /> Send`); the global button style lays them out on one line.
- **Tabs** (`Tabs.svelte`): an accessible tab strip or wrapping pill "chips" (roving focus, arrow keys, Home/End).
  Used for the Builder's protocol, every Builder field with up to 20 fixed options (Modbus function code, DNP3,
  BACnet and PROFIBUS messages, …), the Simulator and Library sections, and short fixed choices elsewhere
  (Sniffer protocol, DMX BREAK method, Terminal formats, Poller function, Plot window and Y axis).
- **Still a dropdown, deliberately:** lists that are data (saved jobs, register maps, captures), the serial port
  settings, the demo port chooser, and Builder fields with more than 20 options (BACnet object types and
  properties). The last became a type-ahead text field with suggestions and the resolved name underneath.
- Toasts have a level icon; sidebar items have icons; the README screenshots were regenerated.

- **Command palette** (`Ctrl/⌘ + K`, `CommandPalette.svelte`, `src/app/commands.ts`, `src/app/palette.ts`): the list is built
  when the palette opens, so it offers only what works right now (no "Disconnect" while disconnected, no Sniffer protocol
  while sniffing). Search is a small scorer (exact > prefix > word start > substring > keyword > letters in order; every
  word of the query must match) and is tested. It works from text boxes too, because the shortcut needs a modifier. The
  dialog is a combobox/listbox with `aria-activedescendant`.
- **Collapsible cards** (`Collapsible.svelte`): a heading with an `aria-expanded` button, a one-line summary while closed
  and optional header buttons. The collapsed ids are saved with the other small UI settings (`collapsed` in
  `rs485kit.ui.v1`, loaded defensively: only short strings, at most 200). Used for the Builder's Request, Library and
  Response cards and the DMX Scenes, Chases, Fixtures and Receive monitor cards.

## DNP3 master (poller) and outstation simulator

- **A page of its own** (`DNP3`, Alt+7; Help is now Alt+0): the Modbus Poller and Simulator are built around register
  maps, which DNP3 does not have, so the DNP3 roles share a page with two tabs, Master and Outstation, built from the
  same Collapsible cards and Tabs as the rest.
- **Master** (`src/modes/dnp3/`): `receiver.ts` finds link frames by length, drops bad CRCs, joins transport segments
  into application fragments; `exchange.ts` sends one request and collects the whole answer, CONFIRMing every
  fragment that asks (this is also what makes an outstation release its events) and following multi-fragment
  answers; `master.ts` schedules an integrity poll (class 1, 2, 3, then 0) and event polls, keeps the point table
  and a 500-event log, clears the restart bit and re-polls, and polls for events at once when the IIN says a class
  has some. Those IIN-triggered polls are at least 100 ms apart: without that, an outstation whose points change
  all the time made the master hammer the bus (the demo did, until the demo was slowed down too).
- **Outstation** (`src/transport/dnp3Outstation.ts`, rewritten around a point database): class 0 and per-group
  reads with start-stop, count and "all" ranges and the 16/32-bit variations (clamped, with the over-range flag),
  events per kind assigned to class 1, 2, 3 or none, an analog deadband, a bounded event buffer with the overflow
  IIN bit, events kept until a CONFIRM with the right sequence number, the restart bit (set at start, cleared by a
  WRITE of g80 v1 index 7), time delay measurement, restarts. `Dnp3OutstationSim` puts it on the bus (framing,
  echo and stale-buffer handling, a reply chain through the shared request queue) and adds generators
  (sine, ramp, counting, random) that move analog and counter points and so produce events.
- **Limits, on purpose:** no unsolicited responses (enable/disable is accepted and ignored), no control outputs
  (SELECT/OPERATE answer "function not supported"), no time sync, requests must fit one segment, at most 100
  points per kind and 100 buffered events (so a response stays well under 2 KB). Event timestamps are sent by
  the outstation but the master shows arrival time. The DNP3 master does not feed the Plot page.
- **Bus rules:** `busUse` now also tracks `dnp3Outstation` and `dnp3Master`; masters and slaves (Modbus and DNP3)
  refuse to start next to each other, as the Modbus poller and simulator already did.
- **Demo ports:** `DNP3 outstation` now moves its values at most once a second; new `A DNP3 master polling you`
  polls every second and confirms what you answer, so the Outstation tab can be tried without hardware.
- **Not verified against real devices:** like the rest of DNP3 here, tested master against outstation (both mine)
  and against the published link frame; interoperability with a real RTU or master is untested.
- **Tests:** 692 (was 655): receiver, exchange, outstation (data, ranges, events, confirm, overflow, deadband),
  master (integrity, events, IIN trigger, spacing, timeouts, fatal errors), the bus engine, and the page state.

## Browser tests and the tutorial

- **End-to-end tests** (`e2e/`, `npm run test:e2e`): 49 tests that drive the production build in Chrome: the shell
  (every page opens without console errors, Alt+number shortcuts, theme and collapsed cards survive a reload,
  offline use through the service worker, a narrow screen, and an **accessible-name check on every button,
  field and select of every page**), the Terminal, Builder (all protocols), Poller, Plot, Sniffer, Simulator,
  DNP3 (master and outstation), DMX (sender, monitor, scenes), Library (import, share links, custom
  protocols) and the command palette. Each test gets a fresh browser context (empty IndexedDB) and fails on any
  console error or uncaught exception.
- **Why vitest and puppeteer-core, not Playwright:** Playwright needs Node 20 and this project's tools run on
  Node 18.18+. The suite uses what was already a dev dependency, runs on Node 18 and 22, and starts
  `vite preview` itself. It runs without retries here (the config allows one, for a slow CI machine).
- **CI:** `.github/workflows/e2e.yml` is separate from the deploy workflow on purpose: a slow browser must never
  block a release. Not run on GitHub yet when this was written, only locally.
- **The tutorial** (`docs/TUTORIAL.md`, `docs/tutorial/*.png`, `docs/RS485-Toolkit-Tutorial.pdf`): hands-on, on
  the Demo ports. **Every exercise is a test** (`e2e/tutorial.e2e.ts`), and a test checks that every image the
  tutorial links exists, so the text cannot silently go stale. Screenshots carry numbered call-outs and are
  generated by `npm run tutorial:shots`; the PDF is made from the Markdown by `npm run tutorial:pdf` (Chrome
  prints it, with the quiz answers expanded).
- **What writing the tests found:** nothing broke in the app itself; the mistakes were in my tests and in two
  things the tutorial first got wrong (an exception needs "Allow out-of-spec values" ticked, and register
  names appear in the Poller only after the first poll).

## Network links: Modbus TCP and BACnet/IP (phases 1–4 of `docs/IP-TRANSPORT.md`)

- **A browser cannot open TCP or UDP sockets**, and the app stays static with no backend. So the page talks
  WebSocket to a **bridge** the user runs on their own PC (`tools/bridge/rs485-bridge.mjs`, no
  dependencies, Node 18+). Direct Sockets (Chrome Isolated Web Apps only) was rejected: it does not work on
  GitHub Pages.
- **The bridge is deliberately narrow.** It listens on 127.0.0.1, relays to ONE address fixed on its command
  line (the page cannot choose a destination), checks `Host` (DNS rebinding) and `Origin` (a random website
  cannot use it). In UDP mode the page may send only to the default address, hosts named with `--allow`, and
  peers that have already sent something. WebSocket framing is hand-written (about 100 lines) to keep it
  dependency-free; it is tested against the `ws` library and real Chrome.
- **`WebSocketTransport` is just another `Transport`**, so Terminal, Builder, Poller, Sniffer and Simulator
  work unchanged. The connection carries a flag (`modbusTcp` / `bacnetIp`) that the Poller and Simulator
  follow, chosen in the Network panel ("The device speaks").
- **Modbus TCP** reuses the RTU parser: a message is converted to the equivalent RTU frame, parsed, and the
  byte spans moved (the same trick as Modbus ASCII). Replies pair by transaction id and unit id. Unit 0 is
  treated as a broadcast and gets no answer, as in RTU; some real devices answer it.
- **The Simulator needs something to connect to it**, so the bridge has a `--serve` mode that listens for TCP
  and relays to the page (one client at a time).
- **BACnet/IP datagrams carry a 6-byte peer address** (IPv4 + port) in front of the BVLC message. That is
  not part of the standard; it is the bridge's envelope, so the page knows who answered and can address one
  device. All zeros means "the bridge default". The NPDU/APDU code is shared with MS/TP.
- **Foreign-device registration:** the page can register with a BBMD and ask it to distribute a Who-Is, so devices on other subnets are found. The bridge allows direct traffic to devices a BBMD it may talk to has forwarded (their address is in the Forwarded-NPDU), no more.
- **Not covered:** BACnet routing, BBMD tables, segmentation; Modbus TCP over TLS;
  IPv6. **Not verified against real devices**: only against the app's own demo devices, a fake TCP server and
  UDP device, and the spec's example bytes.
- **Tests:** 780 unit and 61 browser tests, including real TCP and UDP sockets through the bridge, and a test
  that every `rs485-bridge.mjs` command in the tutorial uses options the bridge really has.
