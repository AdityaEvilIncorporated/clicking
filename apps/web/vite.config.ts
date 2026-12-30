import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Approved computers keep the app's files, so Soma opens without internet (T-170). Set this to
 * false and release to switch that off for every computer at once (docs/DEPLOY.md).
 */
const KEEP_APP_FILES = process.env.SOMA_KEEP_APP_FILES !== 'off';

/** Recording needs internet, so its speech detector (17 MB) is not kept. */
const NOT_KEPT = /\.(onnx|wasm|map)$|\/(ort[.-]|silero)/;

function appFilesWorker(): Plugin {
  const source = (name: string) =>
    readFileSync(new URL(`./worker/${name}`, import.meta.url), 'utf8');
  return {
    name: 'soma-app-files-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const files = Object.keys(bundle)
          .map((name) => `/${name}`)
          .filter((name) => name.startsWith('/assets/') && !NOT_KEPT.test(name))
          .sort();
        const page = bundle['index.html'];
        if (!page || page.type !== 'asset' || files.length === 0) {
          throw new Error('sw.js: the page or its files are missing from the build');
        }
        const version = createHash('sha256')
          .update(String(page.source))
          .update(files.join())
          .digest('hex')
          .slice(0, 12);
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: KEEP_APP_FILES
            ? source('app-files.js')
                .replace('__VERSION__', version)
                .replace('__FILES__', JSON.stringify(['/', ...files]))
            : source('off.js'),
        });
      },
    },
  };
}

// Static build for Cloudflare Pages: output in dist/.
// Dev/preview proxy /api/* to the API Worker under `wrangler dev` (127.0.0.1:8787), so auth
// cookies are same-origin (T-009).
const api = { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false } };
export default defineConfig(({ command }) => ({
  plugins: [react(), appFilesWorker()],
  define: { __KEEP_APP_FILES__: JSON.stringify(command === 'build' && KEEP_APP_FILES) },
  server: { port: 5173, strictPort: true, proxy: api },
  preview: { port: 5173, strictPort: true, proxy: api },
}));
