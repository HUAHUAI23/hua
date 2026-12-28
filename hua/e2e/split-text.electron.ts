/** 普通会话拆分原文，画布首次对话直接读取本段并复用工作区的角色。 */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { collectInvocations, createScriptedLlmServer } from './fixtures/three-shot-llm.ts'
import { captureThemes, useChinese } from './helpers/creation.ts'

test('拆分长文本，打开第 2 集并沿用第 1 集的角色', async () => {
  test.setTimeout(150_000)
  const first = '第 1 集 雾港'
  const second = '第 2 集 回信'
  const reply = '林岚拆开信封，纸上画着一座白色灯塔。'
  const request = `请按集拆成两张画布，再为第一集建立角色林岚。\n${first}\n守塔人林岚在码头拾起一封信。\n${second}\n${reply}`
  const question = '读这一集，沿用第一集的林岚，准备她读信的画面。'
  const done = '已拆成两张画布，并为第一集建立了角色林岚。'
  const reused = '林岚看到了白色灯塔。我沿用了第一集的守塔人，已准备好读信的画面。'
  await withApp(async app => {
    const { page } = app
    const rows = (sql: string) => {
      const db = new DatabaseSync(join(app.home, 'hua.db'), { readOnly: true })
      try { return db.prepare(sql).all() } finally { db.close() }
    }
    const canvases = () => rows('SELECT title,session_id FROM canvases WHERE deleted_at IS NULL ORDER BY title')
    await app.resizeWindow(1440, 900)
    await useChinese(page)
    await page.getByRole('button', { name: '新建会话', exact: true }).last().click()
    const input = page.locator('[data-ordinary=true] [data-composer-input][contenteditable=true]')
    await input.fill(request)
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await expect(page.getByText(done, { exact: true })).toBeVisible()
    const card = page.locator('[data-card-kind=split]')
    await expect(card.getByRole('button')).toHaveCount(2)
    expect(canvases()).toEqual([{ title: first, session_id: null }, { title: second, session_id: null }])
    const roles = () => rows('SELECT id,ref_key,name FROM story_assets')
    const initial = roles()
    expect(initial).toMatchObject([{ name: '林岚' }])
    await card.scrollIntoViewIfNeeded()
    await captureThemes(page, 'split')
    await app.resizeWindow(1024, 700)
    const open = card.getByRole('button', { name: '打开' + second })
    await open.focus()
    await open.click()
    await expect(page.getByRole('heading', { name: second })).toBeVisible()
    await expect(page.locator('.react-flow__node').filter({ hasText: second })).toBeVisible()
    expect(canvases()[1]?.session_id).toBeNull()
    await captureThemes(page, 'open-second')
    await app.resizeWindow(1440, 900)
    await app.chat(question)
    await expect(page.getByText(reused, { exact: true })).toBeVisible()
    expect(canvases()[0]?.session_id).toBeNull()
    expect(canvases()[1]?.session_id).toBeTruthy()
    expect(roles()).toEqual(initial)
    const image = await app.waitForNode('林岚读信')
    await page.getByRole('button', { name: '适应视图', exact: true }).click()
    await image.click()
    const prompt = page.getByTestId('generation-composer').getByRole('textbox', { name: '提示词', exact: true })
    await expect(prompt).toHaveValue(/^@林岚 在雾中的码头读信/u)
    await captureThemes(page, 'reuse')
  }, {
    asyncProviders: {},
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const calls = collectInvocations(blocks)
      const failed = calls.find(call => call.failed)
      if (failed) return failed.text
      if (blocks.some(block => block.text?.includes(question))) {
        if (!calls.length) return { name: 'canvas_read', input: {} }
        const id = /"id":"([^"]+)"/u.exec(calls[0]?.text ?? '')?.[1]
        if (!id || !calls[0]?.text.includes(second)) return '当前画布没有第二集。'
        if (calls.length === 1) return { name: 'canvas_read', input: { depth: 'full', nodeIds: [id] } }
        if (!calls[1]?.text.includes(reply)) return '没有读到回信原文。'
        if (calls.length === 2) return { name: 'asset_list', input: {} }
        if (!calls[2]?.text.includes('@林岚')) return '工作区缺少角色。'
        if (calls.length === 3) return { name: 'asset_read', input: { ref: '@林岚' } }
        if (!calls[3]?.text.includes('守塔人')) return '角色身份不符。'
        if (calls.length === 4) return { name: 'canvas_add_nodes', input: {
          nodes: [{ nodeType: 'image_generation', title: '林岚读信', prompt: '@林岚 在雾中的码头读信，远处是白色灯塔。' }],
        } }
        return reused
      }
      if (!blocks.some(block => block.text?.includes(first))) return options.defaultReply
      if (!calls.length) return { name: 'split_text_to_canvases', input: {
        source: { kind: 'message' }, parts: [{ title: first, start: first, end: second }, { title: second, start: second }],
      } }
      const canvasId = /"canvasId":"([^"]+)"/u.exec(calls[0]?.text ?? '')?.[1]
      if (!canvasId) return '找不到第一集。'
      if (calls.length === 1) return { name: 'open_canvas', input: { canvasId } }
      if (calls.length === 2) return { name: 'create_asset', input: { type: 'character', name: '林岚', description: '穿黄色雨衣的守塔人' } }
      return done
    }),
  })
})

test('重复拆分时列出仍在的画布，原文节点已删除则仅提示另建', async () => {
  const request = '拆成两张画布，删除第一张的原文节点后再试拆分。\n雾港\n回信'
  const parts = [{ title: '雾港', start: 2, end: 3 }, { title: '回信', start: 3 }]
  const done = '原画布保留，是否另建？'
  await withApp(async ({ page, resizeWindow }) => {
    await resizeWindow(1024, 700)
    await useChinese(page)
    await page.getByRole('button', { name: '新建会话', exact: true }).last().click()
    const input = page.locator('[data-ordinary=true] [data-composer-input][contenteditable=true]')
    await input.fill(request)
    await page.getByRole('button', { name: '发送消息', exact: true }).click()
    await expect(page.getByText(done, { exact: true })).toBeVisible()
    const card = page.locator('[data-card-kind=split]').filter({ hasText: '已有画布' })
    await expect(card.getByText('原文节点已删除')).toBeVisible()
    await expect(card.getByText('无法整批更新，要另建一组画布吗？')).toBeVisible()
    await expect(card.getByRole('button')).toHaveCount(1)
    await expect(card.getByRole('button', { name: '打开回信' })).toBeVisible()
    await card.scrollIntoViewIfNeeded()
    await captureThemes(page, 'split-copy-only')
  }, {
    asyncProviders: {},
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (!blocks.some(block => block.text?.includes('删除第一张的原文节点'))) return options.defaultReply
      const calls = collectInvocations(blocks)
      const failed = calls.find(call => call.failed)
      if (failed) return failed.text
      if (!calls.length || calls.length === 3) return { name: 'split_text_to_canvases', input: { source: { kind: 'message' }, parts } }
      const first = calls[0]?.text ?? ''
      const canvasId = /"canvasId":"([^"]+)"/u.exec(first)?.[1]
      const nodeId = /"nodeId":"([^"]+)"/u.exec(first)?.[1]
      if (!canvasId || !nodeId) return '未找到第一张画布的原文。'
      if (calls.length === 1) return { name: 'open_canvas', input: { canvasId } }
      if (calls.length === 2) return { name: 'canvas_remove_nodes', input: { nodeIds: [nodeId] } }
      return calls[3]?.text.includes('"copyOnly":true') ? done : '更新选项有误。'
    }),
  })
})
