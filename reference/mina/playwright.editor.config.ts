import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

export default defineConfig({
  testDir: './tests', testMatch: ['script-editor-ui.spec.ts', 'script-checkpoint-confirmation-ui.spec.ts', 'screenwriting-free-document-ui.spec.ts'], timeout: 30_000,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3119', trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3119', port: 3119, reuseExistingServer: false, timeout: 60_000 },
})
