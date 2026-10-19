import { defineConfig } from 'vite'

export default defineConfig({
  // MapLibre ищет свой воркер рядом с собой, поэтому в dev его нельзя предсобирать
  optimizeDeps: { exclude: ['maplibre-gl'] },
  build: { chunkSizeWarningLimit: 1500 },
  server: { host: true },
})
