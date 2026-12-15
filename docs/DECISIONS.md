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
