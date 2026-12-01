import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite-plus';

/**
 * `vp dev` stands in for the production server (server/index.ts): the same gateway answers
 * sign-in, the sync server's query requests and the proxied routes. Start the data services
 * first: `docker compose -f docker-compose.dev.yml up -d`, then a runtime or the simulator.
 */
const gatewayPlugin = (): Plugin => ({
  name: 'chorus-gateway',
  async configureServer(server) {
    const { makeGateway } = (await server.ssrLoadModule(
      '/server/gateway.ts',
    )) as typeof import('./server/gateway.ts');
    const gateway = await makeGateway({
      databaseUrl:
        process.env.AUTH_DATABASE_URL ?? 'postgres://postgres:chorus@127.0.0.1:5433/chorus',
      ops: new URL(process.env.OPS_URL ?? 'http://127.0.0.1:8090'),
      zero: new URL(process.env.ZERO_URL ?? 'http://127.0.0.1:4848'),
      web: new URL(process.env.WEB_HOST_URL ?? 'http://127.0.0.1:8091'),
      sandbox: process.env.SANDBOX_URL ? new URL(process.env.SANDBOX_URL) : undefined,
      publicUrl: process.env.CONSOLE_URL || undefined,
      sso:
        process.env.EXECUTOR_SSO_SECRET && process.env.EXECUTOR_PUBLIC_URL
          ? {
              clientSecret: process.env.EXECUTOR_SSO_SECRET,
              redirectUri: `${process.env.EXECUTOR_PUBLIC_URL.replace(/\/+$/, '')}/api/auth/callback/sso`,
            }
          : undefined,
    });
    server.middlewares.use((req, res, next) => {
      gateway.request(req, res).then((handled) => handled || next(), next);
    });
    // Vite's own socket (hot reload) is on another path and is left to it.
    server.httpServer?.on(
      'upgrade',
      (req, socket, head) => void gateway.upgrade(req, socket, head),
    );
  },
});

export default defineConfig(({ command, isSsrBuild }) => ({
  // Built files refer to each other relatively, so the server can serve them under any path.
  base: command === 'build' ? './' : '/',
  plugins: [react(), tailwindcss(), gatewayPlugin()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    port: 3100,
    host: true,
    // The sync server calls the query endpoint from its container.
    allowedHosts: ['host.docker.internal'],
  },
  build: {
    target: 'es2023',
    chunkSizeWarningLimit: 4000,
    rolldownOptions: {
      output: {
        // Libraries change far less often than the app: keep them in files of their own so a
        // new console build leaves them cached.
        advancedChunks: {
          // The server build is not split by library.
          groups: isSsrBuild
            ? []
            : [
                // React first, in a file of its own: left to the groups below, a part of it ends
                // up in whichever one needed it first, and then every page loads that group.
                {
                  name: 'react',
                  test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                  priority: 20,
                },
                // The same for the class-name helpers, which the charts library also uses.
                {
                  name: 'classes',
                  test: /node_modules[\\/](clsx|tailwind-merge|class-variance-authority)[\\/]/,
                  priority: 15,
                },
                { name: 'sync', test: /node_modules[\\/]@rocicorp/ },
                {
                  name: 'charts',
                  // Only what the charts alone use. A helper library that other code uses too
                  // would make every page load this file.
                  test: /node_modules[\\/](recharts|d3-|victory-|decimal\.js)/,
                },
                { name: 'markdown', test: /node_modules[\\/]@pierre[\\/]words/ },
              ],
        },
      },
    },
  },
  // `vp build --ssr server/index.ts` bundles the production server's dependencies: it runs with
  // no node_modules.
  // In dev the server-side modules load straight from node_modules instead.
  ssr: command === 'build' ? { noExternal: true } : {},
}));
