import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

export default defineConfig({
  testDir: './tests',
  testMatch: 'canvas-assets-ui.spec.ts',
  timeout: 45_000,
  workers: 2,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3140', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3140', port: 3140, reuseExistingServer: false, timeout: 60_000 },
})
