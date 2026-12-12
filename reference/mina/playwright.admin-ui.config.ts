import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

// The administration console over mocked HTTP: rail grouping and the media a
// task produced. The API tests cover who may read that media.
export default defineConfig({
  testDir: './tests', testMatch: ['admin-console-ui.spec.ts', 'admin-style-library-ui.spec.ts'], timeout: 45_000,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3120', trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3120', port: 3120, reuseExistingServer: false, timeout: 60_000 },
})
