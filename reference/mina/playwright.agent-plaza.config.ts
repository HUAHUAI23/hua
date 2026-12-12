import { defineConfig, devices } from '@playwright/test'
import { uiColorScheme } from './tests/ui-theme'

/** Fixture-only Agent Plaza coverage. All API calls are intercepted by the spec. */
const webPort = Number(process.env.AGENT_PLAZA_WEB_PORT ?? '3000')

export default defineConfig({
  testDir: './tests',
  testMatch: ['agent-plaza-ui.spec.ts'],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: { baseURL: `http://127.0.0.1:${webPort}`, colorScheme: uiColorScheme, trace: 'on-first-retry' },
  webServer: {
    command: 'bun run dev:web',
    env: {
      ...process.env,
      MINA_API_PORT: '3999',
      MINA_E2E_API_BASE_URL: 'http://127.0.0.1:3999',
      MINA_WEB_PORT: String(webPort),
    },
    port: webPort,
    reuseExistingServer: true,
    timeout: 120_000,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
