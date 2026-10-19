import { defineConfig } from 'vite'

export default defineConfig(({ command }) => ({
  // на GitHub Pages сайт живёт в подпапке /karta-vysot/
  base: command === 'build' ? '/karta-vysot/' : '/',
  // MapLibre ищет свой воркер рядом с собой, поэтому в dev его нельзя предсобирать
  optimizeDeps: { exclude: ['maplibre-gl'] },
  build: { chunkSizeWarningLimit: 1500 },
  server: { host: true },
}))
