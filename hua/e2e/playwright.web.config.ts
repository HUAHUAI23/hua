/** 正式浏览器配置单独运行，避免在每个桌面分片安装 Chromium。 */
import { defineConfig } from 'playwright/test'
import desktop from './playwright.config.ts'

export default defineConfig({
  ...desktop,
  testMatch: ['tests/web.browser.ts'],
  outputDir: '.results/web',
  timeout: 180_000,
  use: { viewport: { width: 1440, height: 900 }, locale: 'en-US', screenshot: 'only-on-failure' },
})
