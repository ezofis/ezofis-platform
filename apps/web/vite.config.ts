/// <reference types="vitest/config" />
import { lingui } from '@lingui/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import viteReact from '@vitejs/plugin-react'
import fs from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, loadEnv } from 'vite'

// Opt-in, dev server only: a shared agents service that doesn't allow localhost (CORS) is called
// through this server instead. Never point this at production.
const reportAgentProxyTarget = loadEnv(
  'development',
  __dirname,
  'REPORT_AGENT_',
).REPORT_AGENT_PROXY_TARGET

export default defineConfig({
  assetsInclude: ['**/*.zip'],
  build: {
    sourcemap: true,
  },
  plugins: [
    {
      name: 'playground-index',
      // Dev server only: open public/playground/index.html for /playground and /playground/, like nginx in production.
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          const [path, query] = (req.url || '').split('?')
          if (path === '/playground' || path === '/playground/') {
            req.url = '/playground/index.html' + (query ? '?' + query : '')
          }
          next()
        })
      },
    },
    tanstackRouter({ autoCodeSplitting: true, target: 'react' }),
    viteReact({
      babel: {
        plugins: ['@lingui/babel-plugin-lingui-macro'],
      },
    }),
    tailwindcss(),
    lingui(),
    {
      name: 'save-light-css-plugin',
      configureServer(server: any) {
        server.middlewares.use((req: any, res: any, next: any) => {
          if (
            req.method === 'POST' &&
            (req.url === '/api/save-light-css' ||
              req.url === '/api/save-dark-css')
          ) {
            const fileName =
              req.url === '/api/save-dark-css' ? 'dark.css' : 'light.css'
            let body = ''
            req.on('data', (chunk: any) => {
              body += chunk
            })
            req.on('end', () => {
              try {
                const data = JSON.parse(body)
                const targetPath = resolve(
                  __dirname,
                  `./src/styles/${fileName}`,
                )
                fs.writeFileSync(targetPath, data.cssContent, 'utf-8')
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: true }))
              } catch (err: any) {
                res.writeHead(500, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ error: err.message }))
              }
            })
            return
          }
          next()
        })
      },
    },
  ],
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
  server: {
    proxy: {
      // Must stay above '/api': the first matching entry wins.
      ...(reportAgentProxyTarget && {
        '/api/report-agent-v2': {
          changeOrigin: true,
          target: reportAgentProxyTarget,
        },
      }),
      // Same-site /api for pages that call it relative (the API Playground in public/playground), like nginx
      // does in production. The app itself uses VITE_V6_BASE_URL. Never point this at production.
      '/api': {
        changeOrigin: false,
        secure: false,
        target: process.env.VITE_API_PROXY_TARGET || 'http://localhost:5000',
      },
      '/css': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      '/DocsEditor': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      '/DocsMerge': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      '/docsviewer': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      '/fonts': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      '/img': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      '/js': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      '/PDFViewer': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      '/pdfviewer': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      // Tailscale GPU OpenAI-compatible API (avoids browser CORS in dev)
      '/qwen-proxy': {
        changeOrigin: true,
        secure: true,
        target: 'https://gpu-box.tail115a9a.ts.net',
        rewrite: (path) => path.replace(/^\/qwen-proxy/, ''),
      },
      '/v5-api': {
        changeOrigin: true,
        secure: false,
        target: 'https://api.ezofis.com',
        rewrite: (path) => path.replace(/^\/v5-api/, ''),
      },
      '/v5viewer': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
      },
      // Keys match by prefix: a plain '/v5' would also take /v5-api (Classic's API) and /v5viewer.
      '^/v5(?:/|$)': {
        changeOrigin: true,
        secure: false,
        target: 'https://ezprodapp.azurewebsites.net',
        rewrite: (path) => path.replace(/^\/v5/, '') || '/',
      },
    },
  },
  test: {
    setupFiles: ['./src/test-utils/setup.ts'],
  },
})
