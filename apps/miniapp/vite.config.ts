import { defineConfig } from 'vite'

// Dev: proxy the WebSocket to the local Worker. In production the Worker serves this app itself (step 6).
export default defineConfig({
  base: './',
  build: { target: 'es2022' },
  server: {
    proxy: {
      '/ws': { target: 'http://localhost:8787', ws: true },
      '/health': 'http://localhost:8787',
    },
  },
})
