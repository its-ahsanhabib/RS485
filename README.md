# RS485 Toolkit

A client-side web app for testing RS485 devices and protocols (Modbus RTU first), using the
[Web Serial API](https://developer.mozilla.org/docs/Web/API/Web_Serial_API). No backend: your data
stays in the browser (IndexedDB) and moves between machines only through JSON export/import.

> Status: early development (phase 0: scaffold). See `prompt.md` for the roadmap.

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
