import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  server: {
    // Shifts-API aus server/ (npm run dev dort, Port 8080)
    proxy: { '/v1': 'http://localhost:8080' },
    // Übersetzungen liegen in ../shared/localization
    fs: { allow: ['..'] },
  },
  test: {
    environment: 'jsdom',
  },
})
