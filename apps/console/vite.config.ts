import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite-plus';

/** `vp dev` proxies the API to a running teno (or `node packages/ops/scripts/simulate.ts`). */
const api = process.env.OPS_URL ?? 'http://127.0.0.1:8090';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 3000, proxy: { '/api': { target: api, changeOrigin: true } } },
  build: { target: 'es2023', chunkSizeWarningLimit: 4000 },
});
