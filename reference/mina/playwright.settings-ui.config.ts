import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'
const preview = process.env.MINA_UI_PREVIEW === '1'
export default defineConfig({
  testDir: './tests', testMatch: ['settings-controls-ui.spec.ts', 'settings-redesign-ui.spec.ts', 'agent-settings-frame-ui.spec.ts', 'admin-console-ui.spec.ts', 'auth-control-ui.spec.ts', 'account-phone-binding-ui.spec.ts', 'media-library-storage-ui.spec.ts', 'canvas-create-models-ui.spec.ts', 'list-search-ui.spec.ts', 'growth-ui.spec.ts', 'openai-provider-ui.spec.ts', 'ai-channel-pool-ui.spec.ts', 'ai-call-resilience-settings-ui.spec.ts', 'admin-ai-process-ui.spec.ts', 'provider-endpoints-ui.spec.ts', 'ai-upstreams-ui.spec.ts', 'media-review-ui.spec.ts', 'language-models-ui.spec.ts', 'model-preferences-ui.spec.ts', 'admin-redesign-ui.spec.ts', 'membership-storage-ui.spec.ts'], timeout: 45_000, workers: 2,
  // The isolated task-table harness is a development HTML entry, not a shipped route.
  testIgnore: preview ? ['admin-console-ui.spec.ts'] : [],
  use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3123', trace: 'retain-on-failure' },
  webServer: { command: `cd apps/web && bunx --no-install vite ${preview ? 'preview ' : ''}--host 127.0.0.1 --port 3123`, port: 3123, reuseExistingServer: false, timeout: 60_000 },
})
