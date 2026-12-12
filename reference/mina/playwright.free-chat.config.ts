import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

export default defineConfig({
  testDir: './tests',
  testMatch: ['free-chat-ui.spec.ts'],
  timeout: 45_000,
  workers: 1,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3141', trace: 'retain-on-failure' },
  webServer: {
    command: 'cd apps/web && bunx --no-install vite preview --host 127.0.0.1 --port 3141 --strictPort',
    port: 3141,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
