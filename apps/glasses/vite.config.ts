import { defineConfig } from 'vite'

// In dev the glasses app talks to the local Worker through this proxy, so the WebView only
// ever connects to its own origin (no CORS, no whitelist). Production builds set VITE_SERVER_URL.
export default defineConfig({
  // Relative asset paths, so the packaged app (.ehpk) loads wherever the Even app serves it from.
  base: './',
  // top-level await in main.ts (waitForEvenAppBridge) needs ES2022 output
  build: { target: 'es2022' },
  server: {
    proxy: {
      '/ws': { target: 'http://localhost:8787', ws: true },
      '/health': 'http://localhost:8787',
      '/pair': 'http://localhost:8787',
      '/speaker': 'http://localhost:8787',
    },
  },
})
