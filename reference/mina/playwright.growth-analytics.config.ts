import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

export default defineConfig({
  testDir: './tests',
  testMatch: ['membership-import-ui.spec.ts', 'growth-analytics-ui.spec.ts', 'growth-ui.spec.ts', 'admin-redesign-ui.spec.ts'],
  timeout: 45_000,
  workers: 2,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3125', trace: 'retain-on-failure' },
  webServer: {
    command: 'cd apps/web && bunx --no-install vite preview --host 127.0.0.1 --port 3125 --strictPort',
    port: 3125,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
