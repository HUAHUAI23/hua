import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

// Updates must be checked against production bundles and their emitted version.json.
export default defineConfig({
  testDir: './tests', testMatch: ['app-update-ui.spec.ts'], timeout: 45_000, workers: 1,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3124', trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite preview --host 127.0.0.1 --port 3124', port: 3124, reuseExistingServer: false, timeout: 60_000 },
})
