import { defineConfig } from '@playwright/test'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Run through scripts/test-offline.py.')
const cache = '/home/ubuntu/.cache/ms-playwright'
const executablePath = readdirSync(cache).filter(name => /^chromium-\d+$/.test(name)).sort().reverse()
  .flatMap(name => ['chrome-linux64/chrome','chrome-linux/chrome'].map(suffix => join(cache,name,suffix))).find(existsSync)
if (!executablePath) throw new Error('Local Chromium required. No browser downloads.')
export default defineConfig({
  testDir: './tests', testMatch: ['screenwriting-step-isolation-ui.spec.ts','screenwriting-recovery-ui.spec.ts'], timeout: 45_000,
  outputDir: '/tmp/mina-performance-browser-results',
  use: { baseURL: 'http://127.0.0.1:3118', launchOptions: { executablePath, args: ['--no-sandbox','--disable-background-networking'] } },
  webServer: { command: 'cd apps/web && bun --no-env-file node_modules/vite/bin/vite.js --host 127.0.0.1 --port 3118',
    port: 3118, reuseExistingServer: false, timeout: 60_000 },
})
