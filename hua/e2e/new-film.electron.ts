/** 换片子：助手先问一句，用户同意后在真实 Host 中新建工作区并转交剧本。模型回复是脚本，工具全部真实执行。 */
import { expandSidebar } from './helpers/sidebar.ts'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { collectInvocations, createScriptedLlmServer, type ScriptedLlmReply, type ScriptedMessageBlock } from './fixtures/three-shot-llm.ts'

const script = '《雪原夜车》第一场 夜 内 车厢。列车长沈川提着马灯走过空荡的车厢，窗外是没有尽头的雪原。'
const agree = '好，新建一个'
const ask = '这看起来是另一部片子，要不要新建一个工作区？'

function reply(blocks: readonly ScriptedMessageBlock[], tools: readonly string[]): ScriptedLlmReply {
  if (!tools.includes('create_workspace')) return '原对话'
  const said = blocks.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
  if (said.includes('由程序逐字转交')) return said.includes(script) ? '收到完整剧本，开始制作。' : '剧本不完整'
  const calls = collectInvocations(blocks)
  if (!said.includes(script)) {
    return calls.some(call => call.name === 'create_asset' && call.ok) ? '场景已创建。'
      : { name: 'create_asset', input: { type: 'scene', name: '海边来信', description: '林岚收信的海滩' } }
  }
  const read = calls.find(call => call.name === 'read_workspace')
  if (!read) return { name: 'read_workspace', input: {} }
  if (!read.ok || !read.text.includes('海边来信') || read.text.includes('独立作品') || !read.text.includes('"keepHere":false')) return `没有读到本工作区的内容：${read.text}`
  if (!said.includes(agree)) return ask
  const created = calls.find(call => call.name === 'create_workspace')
  if (!created) return { name: 'create_workspace', input: { title: '雪原夜车', messages: [script.slice(0, 20)] } }
  return created.ok ? '新工作区已建好，请在左侧打开。' : `新建失败：${created.text}`
}

test('接到另一部片子时先询问，同意后新建工作区并带上完整剧本', async () => {
  test.setTimeout(150_000)
  await withApp(async app => {
    await app.resizeWindow(1440, 900)
    const { page } = app
    await page.getByRole('navigation', { name: /^(Global panels|全局面板)$/u }).getByRole('button', { name: /^(Writing|文字创作)$/u }).click()
    await page.getByTestId('playbooks-new-script-button').click()
    const modal = page.getByTestId('create-script-modal')
    await modal.getByTestId('create-script-title').fill('独立作品')
    await modal.getByTestId('create-script-story').fill('林岚收到了来自海边的信。')
    await modal.getByRole('button', { name: /^(Create work|新建作品)$/u }).click()
    await expect(page.getByTestId('script-detail-title')).toHaveText('独立作品')

    await app.openCanvas()
    await app.chat('新建场景海边来信')
    await expect(page.getByText('场景已创建。', { exact: true })).toBeVisible()
    await app.chat(script)
    await expect(page.getByText(ask, { exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const directory = join(app.home, 'Documents', 'deepseek-harness', '雪原夜车')
    await expect(stat(directory)).rejects.toThrow()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`ask-${colorScheme}.png`) })
    }

    await app.chat(agree)
    await expect(page.getByText('新工作区已建好，请在左侧打开。', { exact: true })).toBeVisible()
    expect((await stat(directory)).isDirectory()).toBe(true)
    await expandSidebar(page)
    await page.getByText('雪原夜车', { exact: true }).click()
    await expect(page.getByText('收到完整剧本，开始制作。', { exact: true })).toBeVisible()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`new-workspace-${colorScheme}.png`) })
    }
  }, { llm: options => createScriptedLlmServer(options, reply) })
})
