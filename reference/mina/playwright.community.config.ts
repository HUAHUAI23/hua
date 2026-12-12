import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

export default defineConfig({
  testDir: './tests',
  testMatch: ['community-ui.spec.ts'],
  timeout: 45_000,
  workers: 1,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3128', trace: 'retain-on-failure' },
  webServer: {
    command: 'cd apps/web && bunx --no-install vite preview --host 127.0.0.1 --port 3128 --strictPort',
    port: 3128,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
