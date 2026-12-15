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
