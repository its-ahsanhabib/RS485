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
