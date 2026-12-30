import base from '../playwright.agent-plaza.config'

if (!process.env.MINA_OFFLINE_TEST) throw new Error('Run via scripts/test-offline.py --agent-ui light or dark.')

export default {
  ...base,
  testDir: '../tests',
  timeout: 120_000,
  expect: { timeout: 45_000 },
  outputDir: '../temp/agent-41-e2e/results',
  webServer: {
    ...base.webServer,
    cwd: process.cwd(),
    command: 'cd apps/web && node node_modules/vite/bin/vite.js --host 127.0.0.1',
    reuseExistingServer: false,
  },
}
