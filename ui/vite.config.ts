import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The dashboard is a same-origin client of the API: in development Vite proxies
 * `/api` and `/health` to the backend, in production `ui/dist` is served by the
 * same HTTP server (see ui/README.md).
 */
const apiTarget = process.env.UNIDASH_API ?? 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: false,
      },
      '/health': {
        target: apiTarget,
        changeOrigin: false,
      },
    },
  },
});
