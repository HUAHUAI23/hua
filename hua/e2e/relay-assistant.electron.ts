/** 接口文档、对话、插件安装与生成服务表单共用真实桌面应用。 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { RIVER_KEY, startRiverVendor } from './fixtures/river-vendor.ts'
import { collectInvocations, createScriptedLlmServer } from './fixtures/three-shot-llm.ts'
import { captureThemes, sendMessage, useChinese } from './helpers/creation.ts'
import { closeConnectionResult, connectionCard, openModelsSettings } from './helpers/product-ui.ts'

const docs = 'https://docs.example.test/river'
const consent = '同意安装 River'
const question = 'River 已通过模拟测试。插件可访问本机文件和已保存的密钥，是否安装？'
const template = join(import.meta.dirname, '../packages/agent/skills/model-plugin/template')
const simulation = `
import assert from 'node:assert/strict'
import { apply } from './river-generation/index.js'
let vendor
apply({ effect: fn => fn(), connections: { registerGenerationVendor: value => { vendor = value } } })
const baseUrl = 'https://mock.test'
const transport = { request: async (url, init) => {
  assert.equal(url, baseUrl + '/images')
  assert.equal(init.method, 'POST')
  assert.equal(JSON.parse(init.body).prompt, '雪山')
  return Response.json({ url: baseUrl + '/snow.png' })
} }
const result = await vendor.models[0].callers[0].start({ config: { prompt: '雪山' }, media: [] }, { transport, baseUrl })
assert.equal(result.outputs[0].url, baseUrl + '/snow.png')
console.log('river-mock-ok')
`

test('格式不同的中转站经助手读文档、模拟测试和用户确认安装，返回空密钥表单保存服务', async () => {
  test.setTimeout(150_000)
  const vendor = await startRiverVendor()
  const received: string[] = []
  let target = ''
  let installs = 0
  let registered = false
  const llm = ({ apiKey }: { apiKey: string }) => createScriptedLlmServer({ apiKey }, async (blocks, tools) => {
    received.push(JSON.stringify(blocks))
    if (!tools.length) return '接入 River'
    const request = blocks.find(block => block.type === 'text' && block.text?.includes(docs))?.text
    if (!request) return '请提供接口文档。'
    const id = /厂商编号 (relay[a-f0-9]+)/u.exec(request)?.[1]
    if (!id) throw new Error('未指定厂商编号')
    const calls = collectInvocations(blocks)
    const result = calls.at(-1)?.text ?? ''
    if (!calls.length) return { name: 'skill', input: { name: 'model-plugin' } }
    if (calls.length === 1) {
      expect(result).toContain('停下等用户明确同意')
      return { name: 'web_fetch', input: { url: docs } }
    }
    if (calls.length === 2) expect(result).toContain(vendor.baseUrl)
    const file = ['package.json', 'cordis.patch.yml', 'index.js'][calls.length - 2]
    if (file) {
      const source = await readFile(join(template, file), 'utf8')
      const content = source.replace("const id = 'river'", "const id = '" + id + "'")
        .replace('http://127.0.0.1:9234/v1', vendor.baseUrl)
      return { name: 'write', input: { file_path: 'river-generation/' + file, content } }
    }
    if (calls.length === 5) {
      const path = /<path>(.+?)<\/path>/u.exec(result)?.[1]
      if (!path) throw new Error('无法定位写入的插件')
      target = dirname(path)
      return { name: 'bash', input: { description: '用模拟服务测试 River 插件', command: 'node --input-type=module <<\'EOF\'\n' + simulation + '\nEOF' } }
    }
    if (calls.length === 6) {
      expect(result).toContain('river-mock-ok')
      if (!blocks.some(block => block.type === 'text' && block.text === consent)) return question
      installs++
      return { name: 'plugin_manager', input: { action: 'install_bundle', target } }
    }
    if (calls.length === 7) {
      expect(result).toMatch(/application\W+applied/u)
      return { name: 'list_vendors', input: {} }
    }
    expect(result).toContain(id)
    registered = true
    return '已安装 River，请在表单填写密钥。'
  })
  try {
    await withApp(async ({ page, resizeWindow }) => {
      await resizeWindow(1280, 820)
      await useChinese(page)
      const settings = await openModelsSettings(page)
      const dialog = page.getByTestId('connection-dialog')
      const key = dialog.getByLabel('API 密钥', { exact: true })
      await settings.getByRole('button', { name: '添加服务' }).click()
      await dialog.getByRole('radio', { name: '其他中转站' }).click()
      await dialog.getByRole('button', { name: '继续' }).click()
      await dialog.getByLabel('地址', { exact: true }).fill(vendor.baseUrl)
      await key.fill(RIVER_KEY)
      await dialog.getByLabel('接口文档').fill(docs)
      await dialog.getByRole('button', { name: '让助手接入' }).click()
      const input = page.locator('[data-composer-input][contenteditable=true]')
      await expect(input).toContainText(docs)
      await expect(input).not.toContainText(vendor.baseUrl)
      await expect(input).not.toContainText(RIVER_KEY)
      await page.getByRole('button', { name: '发送消息' }).click()
      await expect(page.getByText(question)).toBeVisible({ timeout: 60_000 })
      expect(installs).toBe(0)
      await captureThemes(page, 'relay-consent')
      await sendMessage(input, consent)
      await expect(page.getByRole('group', { name: '审批详情' })).toContainText('install_bundle')
      await page.getByRole('button', { name: '允许一次', exact: true }).click()
      await expect(key).toHaveValue('')
      await expect.poll(() => registered).toBe(true)
      await expect(dialog).toContainText('River')
      await expect(dialog).toContainText('请求发往中转站 127.0.0.1')
      await captureThemes(page, 'relay-configure')
      await key.fill(RIVER_KEY)
      await dialog.getByRole('button', { name: '保存连接' }).click()
      await expect(dialog.getByTestId('connection-test-result')).toContainText('可用，地址和密钥都已通过检查')
      await closeConnectionResult(dialog)
      await settings.getByRole('button', { name: /^River/ }).click()
      await settings.getByRole('button', { name: '高级设置', exact: true }).click()
      const cards = connectionCard(page, /^River/)
      await expect(cards).toHaveCount(2)
      for (const purpose of ['图片生成', '视频生成']) {
        await expect(cards.filter({ hasText: purpose })).toContainText('River · 中转')
      }
      await captureThemes(page, 'relay-saved')
      expect(installs).toBe(1)
      expect(vendor.submissions).toHaveLength(0)
      expect(await readFile(join(target, 'index.js'), 'utf8')).not.toContain(RIVER_KEY)
    }, {
      llm, vendorOrigin: new URL(vendor.baseUrl).origin, imageConnection: false,
      patch: `
- id: web
  config:
    fetchProvider: relay-docs
- insert:
    - id: relay-docs
      name: ${JSON.stringify(join(import.meta.dirname, 'fixtures/relay-docs.mjs'))}
      config:
        url: ${docs}
        baseUrl: ${vendor.baseUrl}
`,
    })
    expect(received.join('')).not.toContain(RIVER_KEY)
    expect(await readFile(test.info().outputPath('desktop.log'), 'utf8')).not.toContain(RIVER_KEY)
  } finally { await vendor.close() }
})
