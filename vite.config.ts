/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';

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
