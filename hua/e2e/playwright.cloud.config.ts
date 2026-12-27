/** Only the isolated cloud runner provisions these services. */
import { defineConfig } from 'playwright/test'
import desktop from './playwright.config.ts'

export default defineConfig({
  ...desktop,
  testMatch: ['tests/cloud.desktop.ts'],
  outputDir: '.results/cloud-' + process.env.PGPORT,
  timeout: 150_000,
})
