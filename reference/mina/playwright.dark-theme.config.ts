import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests', testMatch: ['dark-theme-ui.spec.ts'], timeout: 45_000, workers: 2,
  use: { baseURL: 'http://127.0.0.1:3127', trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3127', port: 3127, reuseExistingServer: false, timeout: 60_000 },
})
