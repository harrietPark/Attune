import { defineConfig } from 'vite'

// Dev: Vite on :5174 proxies the WebSocket to the local Worker; outside Telegram you join as a guest.
// Build: dist/app/ is served by the Worker at https://<worker>/app/ (same origin as /ws).
export default defineConfig({
  base: './',
  build: { target: 'es2022', outDir: 'dist/app', emptyOutDir: true },
  server: {
    proxy: {
      '/ws': { target: 'http://localhost:8787', ws: true },
      '/health': 'http://localhost:8787',
    },
  },
})
