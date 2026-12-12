import { defineConfig } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

if (!process.env.MINA_POSTGRES_TEST_DATABASE_URL) throw new Error('A disposable MINA_POSTGRES_TEST_DATABASE_URL is required.')
export default defineConfig({
  outputDir: '/tmp/mina-knowledge-browser-results',
  testDir: './tests', testMatch: 'knowledge-admin.spec.ts', timeout: 60_000, workers: 1,
  expect: { timeout: 10_000 }, use: { colorScheme: uiColorScheme, baseURL: 'http://127.0.0.1:3135', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    { command: 'bun apps/api/src/test/knowledge-browser-server.ts', env: { NODE_ENV: 'test' }, url: 'http://127.0.0.1:3136/health', reuseExistingServer: false, timeout: 30_000, gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 } },
    { command: 'cd apps/web && bunx --no-install vite --config vite.knowledge.config.ts', env: { MINA_API_PORT: '3136' }, url: 'http://127.0.0.1:3135/src/test-harnesses/knowledge/index.html', reuseExistingServer: false, timeout: 60_000 },
  ],
})
