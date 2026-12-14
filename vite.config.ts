import { defineConfig } from 'vite'
import type { Connect } from 'vite'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
let adapter = 'paper-wallet'
try {
  require.resolve('viem')
  adapter = 'viem-wallet'
} catch {
  /* optional live wallet */
}
// Fixed upstream and GET paths only. Browser cookies and headers never go upstream.
const fxProxy: Connect.NextHandleFunction = async (req, res, next) => {
  if (!req.url?.startsWith('/gmo-fx/')) return next()
  const url = new URL(req.url, 'http://localhost')
  const name = url.pathname.slice('/gmo-fx/'.length)
  if (req.method !== 'GET' || !['ticker', 'klines'].includes(name)) {
    res.statusCode = 404
    return res.end()
  }
  try {
    const upstream = await fetch('https://forex-api.coin.z.com/public/v1/' + name + url.search, {
      signal: AbortSignal.timeout(7000),
      redirect: 'error',
    })
    if (!upstream.ok) throw Error()
    const data = await upstream.json()
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify(data))
  } catch {
    res.statusCode = 502
    res.end()
  }
}
export default defineConfig(({ mode }) => ({
  // a hosted build is read-only even if the local checkout has wallet dependencies.
  define: mode === 'hosted' ? { 'import.meta.env.VITE_FX_URL': 'undefined' } : {},
  plugins: [
    {
      name: 'public-fx',
      configureServer(server) {
        server.middlewares.use(fxProxy)
      },
      configurePreviewServer(server) {
        server.middlewares.use(fxProxy)
      },
    },
  ],
  root: 'frontend',
  base: './',
  envDir: '..',
  resolve: {
    alias: { 'desk-wallet': fileURLToPath(new URL('./frontend/' + (mode === 'hosted' ? 'paper-wallet' : adapter) + '.mjs', import.meta.url)) },
  },
  server: { host: '127.0.0.1', strictPort: true, port: 5173 },
  preview: { host: '127.0.0.1', strictPort: true, port: 4173 },
  build: {
    target: 'es2022',
    outDir: '../dist',
    emptyOutDir: true,
    modulePreload: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
}))
