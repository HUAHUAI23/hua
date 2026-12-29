/** 助手接入新的生图和生视频模型，厂商为本机模拟。 */
import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { startRiverVendor } from './fixtures/river-vendor.ts'
import { useChinese } from './helpers/creation.ts'
import { modelPluginAssistant, runModelPlugin } from './helpers/model-plugin.ts'
import { stubSafeStorage } from './helpers/safe-storage.ts'

test('助手按接口文档接入模型，填密钥后生图和生视频，重启后继续，再停用和卸载', async () => {
  test.setTimeout(240_000)
  const vendor = await startRiverVendor()
  const assistant = modelPluginAssistant(vendor)
  try {
    await withApp(async app => {
      const prepare = async () => {
        await stubSafeStorage(app.electron())
        await app.resizeWindow(1440, 900)
      }
      await prepare()
      await useChinese(app.page)
      await runModelPlugin({
        page: app.page, vendor, received: assistant.received, openCanvas: () => app.openCanvas(),
        async restart() {
          await app.restart()
          await prepare()
          await app.reopenCanvas()
          return app.page
        },
      })
    }, { llm: assistant.llm, vendorOrigin: new URL(vendor.baseUrl).origin, mediaImport: true })
  } finally { await vendor.close() }
})
