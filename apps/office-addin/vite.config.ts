import { resolve } from 'node:path'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Office only loads add-ins over HTTPS. `npm run certs` installs a trusted localhost certificate once;
// the dev server then serves https://localhost:3100, the address in manifest/outlook.dev.xml.
async function httpsOptions() {
  try {
    const certs = await import('office-addin-dev-certs')
    return await certs.getHttpsServerOptions()
  } catch {
    console.warn('No dev certificate found: run `npm run certs` once, then restart `npm run dev`.')
    return undefined
  }
}

export default defineConfig(async ({ command, mode, isPreview }) => ({
  // Served by the app container's nginx under /office-addin/ on dev.ezofis.com and cloud.ezofis.com
  // (`npm run preview` serves the built files the same way). `npm run dev` serves from the root, as in outlook.dev.xml.
  base: command === 'build' || isPreview ? '/office-addin/' : '/',
  plugins: [react()],
  server: {
    port: 3100,
    strictPort: true,
    https: command === 'serve' && mode !== 'test' ? await httpsOptions() : undefined,
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: { taskpane: resolve(__dirname, 'taskpane.html') },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
}))
