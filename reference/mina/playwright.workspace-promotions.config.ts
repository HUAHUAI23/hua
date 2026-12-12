import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

export default defineConfig({
  testDir: './tests',
  testMatch: ['workspace-promotions-ui.spec.ts'],
  timeout: 60_000,
  workers: 1,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3140', trace: 'retain-on-failure' },
  webServer: {
    command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3140 --strictPort',
    port: 3140,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
