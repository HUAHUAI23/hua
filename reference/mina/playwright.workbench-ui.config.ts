import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

// Exercise production components over fixture HTTP, without paid model calls.
export default defineConfig({
  testDir: './tests',
  testMatch: ['studio-workbench-ui.spec.ts', 'series-studio-import-ui.spec.ts', 'episode-production-ui.spec.ts',
    'script-editor-ui.spec.ts', 'screenwriting-free-document-ui.spec.ts', 'screenwriting-ai-review-ui.spec.ts', 'script-checkpoint-confirmation-ui.spec.ts'],
  timeout: 45_000,
  workers: 1,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3121', trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3121', port: 3121, reuseExistingServer: false, timeout: 60_000 },
})
