import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Static build for Cloudflare Pages: output in dist/.
// Dev/preview proxy /api/* to the API Worker under `wrangler dev` (127.0.0.1:8787).
const api = { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false } };
export default defineConfig({
  plugins: [react()],
  server: { port: 5175, strictPort: true, proxy: api },
  preview: { port: 5175, strictPort: true, proxy: api },
});
