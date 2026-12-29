/** 产品 profile 中跨插件 Remote 调用的验收：画布选取资产图、对话链卡片读取并采纳结果。 */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer, type ScriptedLlmReply, type ScriptedMessageBlock } from './fixtures/three-shot-llm.ts'
import { MOCK_PNG_BASE64 } from './fixtures/three-shot-media.ts'
import { fillSceneAssetDialog } from './helpers/assets.ts'

async function screenshots(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.waitForTimeout(150)
    await page.screenshot({ path: test.info().outputPath(`${name}-${colorScheme}.png`) })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

function rows(home: string, sql: string) {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    return db.prepare(sql).all()
  } finally {
    db.close()
  }
}

test('生成节点的参考图可从故事资产中选取', async () => { await pickAsset(false) })
test('生成节点选用标注资产前需确认，取消不添加', async () => { await pickAsset(true) })

async function pickAsset(annotated: boolean) {
  await withApp(async ({ openCanvas, page, home, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()

    // 把上传的图片存为资产，再删掉画布上的来源节点，选取器只能从资产服务读到它。
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    const chooser = page.waitForEvent('filechooser')
    await page.locator('[data-node-kind="local_upload"]').click()
    await (await chooser).setFiles({ name: 'scene.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') })
    const upload = page.locator('.react-flow__node-local_upload')
    if (annotated) {
      await upload.hover()
      await page.locator('[data-node-toolbar]').getByRole('button', { name: /^(Annotate|标注)$/ }).click()
      const dialog = page.getByTestId('canvas-annotation-dialog')
      await dialog.locator('[data-tool="box"]').click()
      await dialog.locator('svg[tabindex]').press('Enter')
      await dialog.getByRole('button', { name: /^(Save version|保存为新版本)$/ }).click()
      await expect(dialog).toBeHidden()
    }
    await upload.click({ button: 'right' })
    await page.locator('[data-action="save-asset"]').click()
    const form = await fillSceneAssetDialog(page, '灯塔')
    await form.locator('[type="submit"]').click()
    await expect(form).toHaveCount(0)
    await upload.click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Delete|删除/ }).click()
    await expect(upload).toHaveCount(0)

    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.locator('[data-node-kind="video_generation"]').click()
    const dock = page.getByTestId('generation-composer')
    await dock.locator('[data-video-mode="references"]').click()
    await dock.locator('[data-slot="referenceImages"]').click()
    await dock.getByRole('button', { name: /^(Assets|资产)$/ }).click()
    const picker = page.getByRole('dialog', { name: /^(Assets|资产)$/ })
    const choice = picker.getByRole('button', { name: '灯塔' })
    await expect(choice).toBeVisible()
    await expect(picker.getByRole('alert')).toHaveCount(0)
    await expect.poll(() => choice.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    if (annotated) {
      for (const confirmed of [false, true]) {
        // Electron handles native dialogs outside Playwright's browser dialog controls.
        const message = await choice.evaluate((button, accept) => {
          if (!(button instanceof HTMLButtonElement)) throw new Error('Expected an asset button')
          const original = window.confirm
          let warning: string | undefined
          window.confirm = text => { warning = text; return accept }
          try {
            button.click()
            return warning
          } finally {
            window.confirm = original
          }
        }, confirmed)
        expect(message).toMatch(/contains annotations|带有标注/)
        if (!confirmed) {
          await expect(picker).toBeVisible()
          await expect(dock.locator('[data-media-slot="referenceImages"] img')).toHaveCount(0)
        }
      }
    } else {
      await screenshots(page, 'asset-picker')
      await choice.click()
    }
    await expect(picker).toBeHidden()

    const [asset] = rows(home, 'SELECT media_id FROM story_asset_images') as { media_id: string }[]
    await expect(dock.locator('[data-media-slot="referenceImages"] img')).toHaveAttribute('src', new RegExp(asset!.media_id))
  }, { mediaImport: true, asyncProviders: {} })
}

test('风格工具直接保存，卡片显示已采纳的结果', async () => {
  test.setTimeout(120_000)
  const prompt = '给这部短片提炼画面风格'
  const description = '雨夜港口，冷蓝主调，灯笼暖光点缀。'
  const summary = '冷蓝雨夜与暖色灯火的对比'
  let styleRequests = 0
  const reply = (blocks: readonly ScriptedMessageBlock[], defaultReply: string): ScriptedLlmReply => {
    // 描述只出现在链请求的文本中；对话里它位于 tool_use 参数。
    if (blocks.some(block => block.type === 'text' && block.text?.includes(description))) {
      styleRequests += 1
      return JSON.stringify({
        summary,
        image: { prompt: '冷蓝夜景，湿润石板反光' },
        video: { prompt: '缓慢推镜，雨丝斜落' },
      })
    }
    const start = blocks.findLastIndex(block => block.type === 'text' && block.text?.includes(prompt))
    if (start < 0) return defaultReply
    if (blocks.slice(start + 1).some(block => block.type === 'tool_result')) return '风格链已提交。'
    return {
      name: 'set_style', input: { description },
    }
  }
  await withApp(async ({ openCanvas, chat, page, home, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    await chat(prompt)
    await expect.poll(() => styleRequests).toBe(1)

    const card = page.locator('[data-card-kind="chain"]')
    await page.locator('button[data-turn-process][aria-expanded="false"]').first().click()
    await page.locator('[data-step-process]').filter({ has: card }).locator('button[data-process-activity]').click()
    await card.getByRole('button', { name: /^(Review latest result|审阅最新结果)$/ }).click()
    await expect(card.getByText(summary)).toBeVisible()
    await expect(card.getByRole('alert')).toHaveCount(0)
    await expect(card.getByRole('button', { name: /^(Applied|已应用)$/ })).toBeDisabled()
    await expect(card.getByRole('alert')).toHaveCount(0)
    expect(rows(home, 'SELECT id FROM style_profiles')).toHaveLength(1)
    await screenshots(page, 'chain-applied')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => reply(blocks, options.defaultReply)),
  })
})

test('新画布无需选择助手即可开始对话并修改画布', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    const assistant = page.getByRole('combobox', { name: /^(Assistant|助手选择)$/ })
    const conversation = page.getByRole('complementary', { name: /^(Conversation|对话)$/ })
    await expect(assistant).toHaveCount(0)
    await conversation.getByRole('textbox').fill('讲一个雨夜灯塔的故事')
    await screenshots(page, 'single-assistant-draft')
    await page.getByRole('button', { name: /^(Send message|发送消息)$/ }).click()
    await expect(page.locator('.react-flow__node [data-author="agent"]')).toBeVisible()
    await expect(assistant).toHaveCount(0)
    await expect(conversation.getByRole('alert')).toHaveCount(0)
  })
})
