import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

// Browser interactions with the production series-studio dialogs over mocked
// HTTP. Paste overflow, file reading and stepper behavior only reproduce in a
// real browser; the API tests cover persistence.
export default defineConfig({
  testDir: './tests', testMatch: ['studio-workbench-ui.spec.ts', 'series-studio-import-ui.spec.ts', 'episode-production-ui.spec.ts', 'workflow-runtime-ui.spec.ts', 'workflow-node-form-switch-ui.spec.ts'], timeout: 45_000,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3119', trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3119', port: 3119, reuseExistingServer: false, timeout: 60_000 },
})
