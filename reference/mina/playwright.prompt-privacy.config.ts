import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'
export default defineConfig({
  testDir: './tests', testMatch: ['prompt-privacy-ui.spec.ts', 'prompt-packages-ui.spec.ts'], timeout: 30_000,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3121', trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3121', port: 3121, reuseExistingServer: false, timeout: 60_000 },
})
