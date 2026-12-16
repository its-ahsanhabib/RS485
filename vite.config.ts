/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'node:fs';

/** The bridge is a file of the site: users download it from the app (see src/transport/bridgeHelp.ts). */
function bridgeScript(): Plugin {
  const file = 'tools/bridge/rs485-bridge.mjs';
  return {
    name: 'serve-bridge-script',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.split('?')[0]?.endsWith('/rs485-bridge.mjs')) return next();
        res.setHeader('content-type', 'text/javascript; charset=utf-8');
        res.end(fs.readFileSync(file));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'rs485-bridge.mjs', source: fs.readFileSync(file) });
    },
  };
}

/**
 * GitHub Pages serves the site from /<repo-name>/. CI sets BASE_PATH from the
 * repository name; locally we default to the expected repo name so that dev and
 * preview behave exactly like production.
 */
function resolveBase(): string {
  const raw = process.env.BASE_PATH ?? process.env.VITE_BASE ?? '/rs485-toolkit/';
  let base = raw.trim() || '/';
  if (!base.startsWith('/')) base = '/' + base;
  if (!base.endsWith('/')) base += '/';
  return base;
}

export default defineConfig({
  base: resolveBase(),
  plugins: [
    svelte(),
    bridgeScript(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      includeManifestIcons: false, // the glob below already precaches them
      manifest: {
        name: 'RS485 Toolkit',
        short_name: 'RS485 Kit',
        description: 'Test RS485 devices and Modbus RTU in the browser via Web Serial.',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        display: 'standalone',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest,json}'],
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/\.mjs$/], // a download link must get the file, not the app
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
