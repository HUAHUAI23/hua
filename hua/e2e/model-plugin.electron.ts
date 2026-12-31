/** 助手接入新的生图和生视频模型，厂商为本机模拟。 */
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { startRiverVendor } from './fixtures/river-vendor.ts'
import { captureThemes, useChinese } from './helpers/creation.ts'
import { connectAndGenerate, modelPluginAssistant, resumeAndRemove, resumeRelay } from './helpers/model-plugin.ts'

test('助手按接口文档接入模型，填密钥后生图和生视频，重启后继续，再停用和卸载', async () => {
  test.setTimeout(240_000)
  const vendor = await startRiverVendor()
  const assistant = modelPluginAssistant(vendor)
  try {
    await withApp(async app => {
      await app.resizeWindow(1440, 900)
      await useChinese(app.page)
      await app.openCanvas()
      await connectAndGenerate(app.page, vendor)
      await app.restart()
      await app.resizeWindow(1440, 900)
      // 用户安装的厂商插件详情页显示同样的厂商行。
      await app.page.getByRole('button', { name: '插件', exact: true }).first().click()
      await app.page.locator('[data-plugin-package="@local/river-generation"]').getByRole('button').first().click()
      const section = app.page.getByRole('region', { name: '生成厂商' })
      await expect(section.getByText('提供图片、视频 · Still · Motion')).toBeVisible()
      await expect(section.getByText('已有 2 个连接')).toBeVisible()
      await expect(section.getByRole('button', { name: '管理连接 · River' })).toBeVisible()
      await captureThemes(app.page, 'plg-ui-1-user-plugin-1440')
      await app.reopenCanvas()
      await resumeAndRemove(app.page, vendor, assistant.received)
    }, { llm: assistant.llm, vendorOrigin: new URL(vendor.baseUrl).origin, mediaImport: true })
  } finally { await vendor.close() }
})

test('助手按中转文档接入已有模型，用双密钥生图和生视频，备案与生成分别在停用后继续', async () => {
  test.setTimeout(240_000)
  const vendor = await startRiverVendor(true)
  const assistant = modelPluginAssistant(vendor)
  try {
    await withApp(async app => {
      await app.resizeWindow(1440, 900)
      await useChinese(app.page)
      await app.openCanvas()
      await connectAndGenerate(app.page, vendor)
      await resumeRelay(app.page, vendor, assistant.received)
    }, {
      llm: assistant.llm, vendorOrigin: new URL(vendor.baseUrl).origin, mediaImport: true,
      patch: `- id: hua-generation-vendor-openai-images
  disabled: false
- id: hua-media-review
  inject: [generationRouteResolver]
  config:
    pollMs: 300
- insert:
    - id: river-test-relay
      name: ${JSON.stringify(join(import.meta.dirname, 'fixtures/river-relay.mjs'))}
`,
    })
  } finally { await vendor.close() }
})
