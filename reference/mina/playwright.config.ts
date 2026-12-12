import { defineConfig, devices } from '@playwright/test'

const apiPort = process.env.MINA_E2E_API_PORT ?? '3001'
const webPort = process.env.MINA_E2E_WEB_PORT ?? '3000'
const apiBaseUrl = process.env.MINA_E2E_API_BASE_URL ?? `http://127.0.0.1:${apiPort}`
const webBaseUrl = process.env.MINA_E2E_WEB_BASE_URL ?? `http://127.0.0.1:${webPort}`
const e2eDatabaseUrl = process.env.MINA_E2E_DATABASE_URL

process.env.MINA_E2E_API_BASE_URL = apiBaseUrl

if (!e2eDatabaseUrl) {
  throw new Error(
    'MINA_E2E_DATABASE_URL is required for Playwright tests. Use a disposable PostgreSQL database; E2E creates users, workflows, and media records.',
  )
}

export default defineConfig({
  testDir: './tests',
  testMatch: ['admin-users.spec.ts', 'workflow-canvas.spec.ts', 'visual-smoke.spec.ts', 'series-studio.spec.ts', 'screenwriting.spec.ts', 'agent-shot-canvas-live.spec.ts'],
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: webBaseUrl,
    trace: 'on-first-retry',
  },
  webServer: [
    {
      command: 'bun run dev:api',
      env: {
        ...process.env,
        MINA_ALLOWED_ORIGIN: webBaseUrl,
        MINA_API_PORT: apiPort,
        MINA_DATABASE_URL: e2eDatabaseUrl,
        MINA_SCHEDULER_ENABLED: 'false',
        NODE_ENV: 'development',
      },
      port: Number(apiPort),
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'bun run dev:web',
      env: {
        ...process.env,
        MINA_API_PORT: apiPort,
        MINA_E2E_API_BASE_URL: apiBaseUrl,
        MINA_WEB_PORT: webPort,
      },
      port: Number(webPort),
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
})
