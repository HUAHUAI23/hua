/** 仅通过显式指定本配置启动，不进入日常桌面回归。 */
import { defineConfig } from 'playwright/test'

export default defineConfig({
  testMatch: 'measure.ts',
  tsconfig: './tsconfig.json',
  outputDir: '../.results/large-content',
  timeout: 80 * 60_000,
  workers: 1,
})
