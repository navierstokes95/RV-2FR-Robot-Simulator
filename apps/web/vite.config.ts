import { defineConfig } from 'vite';
export default defineConfig({
  define: { __SITE__: 'false' },
  build: { chunkSizeWarningLimit: 5000, target: 'es2022' },
  server: { host: '127.0.0.1', proxy: { '/ws': { target: 'ws://127.0.0.1:4380', ws: true }, '/auth': 'http://127.0.0.1:4380', '/robot': 'http://127.0.0.1:4380' } },
});
