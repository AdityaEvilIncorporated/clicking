import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Static build for Cloudflare Pages: output in dist/.
export default defineConfig({
  plugins: [react()],
  server: { port: 5175, strictPort: true },
  preview: { port: 5175, strictPort: true },
});
