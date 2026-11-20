import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite-plus';

/**
 * `vp dev` stands in for the production server (server/index.ts): it answers the sync server's
 * query requests from the same module and proxies the rest. Start the data services first:
 * `docker compose -f docker-compose.dev.yml up -d`, then a runtime or the simulator.
 */
const ops = process.env.OPS_URL ?? 'http://127.0.0.1:8090';
const zero = process.env.ZERO_URL ?? 'http://127.0.0.1:4848';
const web = process.env.WEB_HOST_URL ?? 'http://127.0.0.1:8091';

const queryEndpoint = (): Plugin => ({
  name: 'teno-query-endpoint',
  configureServer(server) {
    server.middlewares.use('/api/zero/query', (req, res, next) => {
      if (req.method !== 'POST') return next();
      void (async () => {
        const { handleQuery } = (await server.ssrLoadModule(
          '/server/query.ts',
        )) as typeof import('./server/query.ts');
        const answer = await handleQuery(
          new Request(`http://console${req.originalUrl ?? req.url}`, {
            method: 'POST',
            headers: req.headers as Record<string, string>,
            body: Readable.toWeb(req) as ReadableStream,
            duplex: 'half',
          } as RequestInit),
        );
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(await answer.text());
      })().catch(next);
    });
  },
});

export default defineConfig(({ command, isSsrBuild }) => ({
  plugins: [react(), tailwindcss(), queryEndpoint()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    port: 3100,
    host: true,
    // The sync server calls the query endpoint from its container.
    allowedHosts: ['host.docker.internal'],
    proxy: {
      '/api/web': { target: web, ws: true },
      '/api': { target: ops, changeOrigin: true },
      // The sync server accepts one leading path segment, so the prefix passes straight through.
      '/zero': { target: zero, ws: true },
    },
  },
  build: {
    target: 'es2023',
    chunkSizeWarningLimit: 4000,
    rolldownOptions: {
      output: {
        // Libraries change far less often than the app: keep them in files of their own so a
        // new console build leaves them cached.
        advancedChunks: {
          // The server build stays one file.
          groups: isSsrBuild
            ? []
            : [
                { name: 'sync', test: /node_modules[\\/]@rocicorp/ },
                {
                  name: 'charts',
                  test: /node_modules[\\/](recharts|d3-|victory-|decimal\.js|es-toolkit)/,
                },
                { name: 'markdown', test: /node_modules[\\/]@pierre[\\/]words/ },
              ],
        },
      },
    },
  },
  // `vp build --ssr server/index.ts` makes the production server one file with no node_modules.
  // In dev the server-side modules load straight from node_modules instead.
  ssr: command === 'build' ? { noExternal: true } : {},
}));
