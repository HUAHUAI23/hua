import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

export default defineConfig({
  testDir: './tests', testMatch: ['workflow-canvas-placement-ui.spec.ts', 'workflow-canvas-experience-ui.spec.ts', 'fullscreen-media-viewer-ui.spec.ts'], timeout: 45_000,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3120', viewport: { width: 1500, height: 1000 }, trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3120', port: 3120, reuseExistingServer: false, timeout: 60_000 },
})
