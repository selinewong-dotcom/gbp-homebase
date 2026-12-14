import { build } from 'vite'
import { existsSync, copyFileSync, mkdirSync } from 'node:fs'

await build({ mode: 'hosted' })
await import('../inline.mjs')
await build({
  configFile: false,
  publicDir: false,
  build: {
    target: 'es2022',
    outDir: 'dist/server',
    lib: { entry: 'hosted/worker.ts', formats: ['es'], fileName: () => 'index.js' },
  },
})
if (existsSync('.openai/hosting.json')) {
  mkdirSync('dist/.openai', { recursive: true })
  copyFileSync('.openai/hosting.json', 'dist/.openai/hosting.json')
}
