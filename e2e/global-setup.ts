import { preview, type PreviewServer } from 'vite';

export const PORT = 4179;
let server: PreviewServer | undefined;

/** Serve the production build (`dist/`) exactly as GitHub Pages would, under the same base path. */
export async function setup(): Promise<void> {
  server = await preview({
    preview: { port: PORT, strictPort: true, host: '127.0.0.1' },
    logLevel: 'error',
  });
}

export async function teardown(): Promise<void> {
  await server?.close();
}
