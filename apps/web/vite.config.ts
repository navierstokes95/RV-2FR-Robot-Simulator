import { defineConfig } from 'vite';
export default defineConfig({
  define: { __SITE__: 'false' },
  build: { chunkSizeWarningLimit: 5000, target: 'es2022' },
});
