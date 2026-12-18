import { defineConfig } from 'playwright/test'

export default defineConfig({
  testDir: '.',
  tsconfig: './tsconfig.json',
  testMatch: ['**/*.electron.ts', 'tests/**/*.spec.ts'],
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 30_000 },
  outputDir: '.results',
})
