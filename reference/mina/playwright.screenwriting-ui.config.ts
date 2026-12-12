import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

// Browser interactions with the production components and mocked HTTP. The
// separate API/PostgreSQL tests verify persistence and validation semantics.
export default defineConfig({
  testDir: './tests', testMatch: ['screenwriting-authoring-ui.spec.ts', 'screenwriting-step-isolation-ui.spec.ts', 'screenwriting-planning-ui.spec.ts', 'screenwriting-recovery-ui.spec.ts', 'screenwriting-ai-review-ui.spec.ts', 'script-library-ui.spec.ts', 'screenwriting-failure-recovery-ui.spec.ts', 'screenwriting-token-usage-ui.spec.ts', 'screenwriting-revision-sync-ui.spec.ts', 'screenwriting-revision-ui-audit.spec.ts', 'screenwriting-episode-follow-ui.spec.ts'], timeout: 45_000,
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3118', trace: 'retain-on-failure' },
  webServer: { command: 'cd apps/web && bunx --no-install vite --host 127.0.0.1 --port 3118', port: 3118, reuseExistingServer: false, timeout: 60_000 },
})
