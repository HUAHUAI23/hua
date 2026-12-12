import { test, expect, type Page } from '@playwright/test'
import { reverseDocumentChange } from '../apps/api/src/modules/screenwriting/document-reversal'
import { fulfillCheckpointFixture } from './helpers/checkpoint-fixture'

for (const mobile of [false, true]) test(`stage opening is readable and accepts the first writing request: mobile=${mobile}`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: mobile ? 390 : 1280, height: mobile ? 844 : 900 })
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await setup(page, '?opening')
  await expect(page.locator('[data-stage-opening]')).toContainText('这一阶段帮助你')
  await expect(page.locator('[data-assistant-turn]')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: '创作要求' })).toBeEnabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('stage-opening.png') })
  await page.getByRole('textbox', { name: '创作要求' }).fill('一个关于重逢的故事。')
  await page.getByRole('button', { name: '发送并开始', exact: true }).click()
  await expect(page.getByTestId('revision')).toHaveText('一个关于重逢的故事。')
})

async function setup(page: Page, query = '') {
  const requests: string[] = []
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname; requests.push(path)
    if (path.endsWith('/steps/step/trace')) return route.fulfill({ json: { items: [] } })
    if (path.endsWith('/proposals/proposal')) return route.fulfill({ json: { item: { id: 'proposal', accountId: 'account', documentId: 'doc', baseVersion: 1, proposedContent: '她推开门。', status: 'pending', decisions: {}, sourceStepRunId: 'step', createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z' } } })
    if (path.endsWith('/versions/1')) return route.fulfill({ json: { item: { id: 'base', documentId: 'doc', version: 1, content: '她留在屋里。', actorType: 'human', changeKind: 'created', authoredAt: '2026-09-05T00:00:00.000Z' } } })
    throw new Error(`Unexpected default request: ${path}`)
  })
  await page.goto(`/src/test-harnesses/ai-review/index.html${query}`)
  return requests
}

for (const failureStage of ['upload', 'parse'] as const) test(`attachment ${failureStage} failure keeps the note and retries only the necessary work`, async ({ page }) => {
  const zh = failureStage === 'parse'
  await page.addInitScript(locale => localStorage.setItem('mina.locale', locale), zh ? 'zh-Hans' : 'en')
  await setup(page, '?chat')
  let uploads = 0, parses = 0
  const now = '2026-09-05T00:00:00.000Z'
  await page.route('**/api/media-objects', route => {
    uploads++
    if (failureStage === 'upload' && uploads === 1) return route.fulfill({ status: 503, json: { error: {
      code: 'STORAGE_UNAVAILABLE', message: 'Upload service unavailable.', locale: 'en',
    } } })
    return route.fulfill({ json: { item: { id: 'media-attachment', accountId: 'account', kind: 'file', status: 'ready',
      bucket: 'fixture', storageKey: 'reference.txt', url: '/reference.txt', mimeType: 'text/plain', byteSize: 9,
      origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped', createdAt: now, updatedAt: now } } })
  })
  await page.route('**/api/scripts/script-review-test/attachments/prepare', route => {
    parses++
    expect(route.request().postDataJSON()).toEqual({ attachments: [{ mediaObjectId: 'media-attachment', name: 'reference.txt' }] })
    if (failureStage === 'parse' && parses === 1) return route.fulfill({ status: 422, json: { error: {
      code: 'ATTACHMENT_PARSE_FAILED', message: '无法读取文件，请转换格式后重试。', locale: 'zh-Hans',
    } } })
    return route.fulfill({ json: { items: [{ mediaObjectId: 'media-attachment', name: 'reference.txt', kind: 'text',
      contentHash: 'a'.repeat(64), mimeType: 'text/plain', byteSize: 9, text: 'reference' }] } })
  })
  const composer = page.locator('textarea').last()
  await composer.fill('Keep this writing request.')
  await page.locator('input[type="file"]').setInputFiles({ name: 'reference.txt', mimeType: 'text/plain', buffer: Buffer.from('reference') })
  await expect(page.getByText(zh ? '解析失败，文件已上传' : 'Upload failed; retry upload', { exact: true })).toBeVisible()
  await expect(composer).toHaveValue('Keep this writing request.')
  await page.getByRole('button', { name: /重试附件|Retry attachment/ }).click()
  await expect(page.getByRole('button', { name: /重试附件|Retry attachment/ })).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect.poll(() => [uploads, parses]).toEqual(failureStage === 'parse' ? [1, 2] : [2, 1])
  await expect(composer).toHaveValue('Keep this writing request.')
})

for (const locale of ['zh-Hans', 'en']) test(`creative reply has rich text, inline process and a document; no separate review (${locale})`, async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 })
  await page.addInitScript(value => localStorage.setItem('mina.locale', value), locale)
  const requests = await setup(page)
  const turn = page.locator('[data-assistant-turn]'), reply = turn.locator('[data-assistant-reply]')
  await expect(turn).toHaveCount(1)
  await expect(reply.locator('[data-streamdown="strong"]')).toHaveText('门外的声音')
  await expect(reply.locator('li')).toHaveCount(2)
  await expect(reply).toBeInViewport()
  const document = turn.getByRole('button', { name: /查看更改|Review changes/ })
  expect((await reply.boundingBox())!.y).toBeLessThan((await document.boundingBox())!.y)
  await expect(turn.locator('[data-diff-summary]')).toContainText(locale === 'zh-Hans' ? '新增 1 行' : '+1 lines')
  const process = turn.getByRole('button', { name: /已完成：动作与对白|Completed: 动作与对白/ })
  await expect(process).toBeVisible()
  await expect(process).toHaveAttribute('aria-expanded', 'false')
  expect((await process.boundingBox())!.y).toBeLessThan((await reply.boundingBox())!.y)
  await process.click()
  await expect(turn.getByText(/读取 0 份文档|0 documents/)).toBeVisible()
  await expect(turn.getByText(/正在生成第 1 集|Writing episode 1/)).toBeVisible()
  await expect(page.getByRole('button', { name: /创作建议|发起评审|回复操作|Writing suggestions|Reply actions|Run AI review/ })).toHaveCount(0)
  expect(requests.every(path => !path.includes('reviews') && !path.includes('templates'))).toBe(true)
  const composer = page.locator('textarea').last(); await composer.fill('我自己的修改想法')
  await expect(turn.getByRole('button', { name: /复制回复|Copy reply/ })).toHaveCount(1)
  await expect(composer).toHaveValue('我自己的修改想法')
  if (locale === 'zh-Hans') await page.screenshot({ path: '/tmp/mina-conversation-process.png' })
})

test('legacy empty report remains truthful and mobile conversation does not overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await setup(page, '?legacy')
  await expect(page.locator('[data-assistant-reply]')).toContainText('稿件已生成，这次没有附加回复')
  await expect(page.getByText('隐藏的技术步骤名称')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('message copy and edit preserve the original message identity and failed sends preserve the draft', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  await setup(page, '?chat&send-fails')
  const user = page.locator('article').filter({ has: page.getByText('Original request', { exact: true }) }).first()
  await user.hover()
  await page.getByRole('button', { name: 'Copy message', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Original request')
  await page.getByRole('button', { name: 'Edit message', exact: true }).click()
  await expect(page.locator('textarea')).toHaveValue('Original request')
  await page.locator('textarea').fill('Edited original request')
  await page.getByRole('button', { name: 'Send revision', exact: true }).click()
  await expect(page.getByTestId('sent-attachments')).toContainText('"editedMessageId":"user-message"')
  await expect(page.locator('textarea')).toHaveValue('Edited original request')
  await page.getByRole('button', { name: 'Cancel editing' }).click()
  await expect(page.locator('textarea')).toHaveValue('')
  const turn = page.locator('[data-assistant-turn]')
  await turn.hover()
  await turn.getByRole('button', { name: 'Copy reply', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('门外的声音')
})

test('a single change undo previews overlapping edits and redo restores the actual saved reversal', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  const now = '2026-09-05T00:00:00.000Z', before = 'Alpha\nkeep\nOmega\n', after = 'Changed\nkeep\nOther\n'
  const originalCurrent = 'Manual overlap\nkeep\nOther\nlater untouched\n'
  let proposal = { id: 'proposal', accountId: 'account', documentId: 'doc', baseVersion: 1, proposedContent: originalCurrent,
    status: 'pending', decisions: {}, sourceStepRunId: 'step', createdAt: now, updatedAt: now,
    revisions: [{ id: 'original', before, after, changeKind: 'ai', authoredAt: now }] }
  const requests: any[] = []
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/changes/preview') || path.endsWith('/changes/apply')) {
      const input = route.request().postDataJSON(); requests.push(input)
      const revision = proposal.revisions.find(item => item.id === input.source.revisionId)!
      const result = reverseDocumentChange({ before: input.source.reverse ? revision.after : revision.before,
        after: input.source.reverse ? revision.before : revision.after, fromVersion: 1, toVersion: 2,
        current: proposal.proposedContent, hunkIds: input.hunkIds, direction: input.direction, resolutions: input.resolutions })
      const currentContent = proposal.proposedContent
      if (path.endsWith('/apply') && !result.unresolved) proposal = { ...proposal, proposedContent: result.content, updatedAt: new Date(Date.parse(now) + requests.length * 1000).toISOString(),
        revisions: [...proposal.revisions, { id: `saved-${requests.length}`, before: currentContent, after: result.content, changeKind: input.direction, authoredAt: now }] }
      return route.fulfill({ json: { ...result, currentContent, ...(path.endsWith('/apply') ? { proposal } : {}) } })
    }
    if (path.endsWith('/proposals')) return route.fulfill({ json: { items: [proposal] } })
    if (path.endsWith('/proposals/proposal')) return route.fulfill({ json: { item: proposal } })
    if (path.endsWith('/versions/1')) return route.fulfill({ json: { item: { id: 'v1', documentId: 'doc', version: 1, content: before, actorType: 'human', changeKind: 'created', authoredAt: now } } })
    if (path.endsWith('/checkpoints')) return route.fulfill({ json: { headId: null, items: [] } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/ai-review/index.html')
  await page.getByRole('button', { name: /Review changes/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox', { name: 'Undo change 1', exact: true }).check()
  await expect(dialog.getByRole('checkbox', { name: 'Undo change 2', exact: true })).not.toBeChecked()
  expect(requests).toHaveLength(0)
  await dialog.getByRole('button', { name: 'Undo 1 selected changes', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Confirm undo', exact: true })).toBeDisabled()
  await dialog.getByRole('radio', { name: 'Restore earlier text' }).check()
  await expect(dialog.getByRole('button', { name: 'Confirm undo', exact: true })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Preview resolved changes' }).click()
  await expect(dialog.getByRole('button', { name: 'Confirm undo', exact: true })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Confirm undo', exact: true }).click()
  await expect.poll(() => proposal.proposedContent).toBe('Alpha\nkeep\nOther\nlater untouched\n')
  expect(requests[0].hunkIds).toHaveLength(1)
  await dialog.getByRole('button', { name: 'Redo previous change' }).click()
  await expect.poll(() => proposal.proposedContent).toBe(originalCurrent)
  expect(requests.at(-1).source).toMatchObject({ reverse: true, revisionId: 'saved-3' })
})

test('attachments wait for parsing, preview extracted text, and images enlarge only on click', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  await setup(page, '?chat')
  const attach = page.getByRole('button', { name: 'Attach files' })
  await expect(attach).toHaveCSS('height', '32px')
  await expect(attach).toHaveCSS('border-radius', '6px')
  await expect(attach.locator('svg')).toHaveCSS('width', '16px')
  await expect(page.getByRole('button', { name: 'Send revision', exact: true })).toHaveCSS('height', '32px')
  let uploads = 0
  const now = '2026-09-05T00:00:00.000Z'
  await page.route('**/api/media-objects', route => {
    uploads++
    return route.fulfill({ json: { item: { id: `attachment-${uploads}`, accountId: 'account', kind: uploads === 1 ? 'file' : 'image', status: 'ready', bucket: 'test', storageKey: 'test', url: 'test', byteSize: 10, mimeType: uploads === 1 ? 'text/plain' : 'image/png', origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped', createdAt: now, updatedAt: now } } })
  })
  let finishParse!: () => void
  const waiting = new Promise<void>(resolve => { finishParse = resolve })
  await page.route('**/attachments/prepare', async route => {
    const ref = route.request().postDataJSON().attachments[0]
    if (ref.mediaObjectId === 'attachment-1') await waiting
    await route.fulfill({ json: { items: [{ ...ref, kind: ref.mediaObjectId === 'attachment-1' ? 'text' : 'image', contentHash: 'a'.repeat(64), byteSize: 10, mimeType: ref.mediaObjectId === 'attachment-1' ? 'text/plain' : 'image/png', ...(ref.mediaObjectId === 'attachment-1' ? { text: 'The extracted manuscript. A selectable paragraph.' } : {}) }] } })
  })
  await page.route('**/api/media-objects/attachment-2/content**', route => route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1EAAAAASUVORK5CYII=', 'base64') }))
  await page.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('The extracted manuscript. A selectable paragraph.') })
  await expect(page.getByText('Reading', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send revision', exact: true })).toBeDisabled()
  finishParse()
  await expect(page.getByText('Ready', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'notes.txt', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('A selectable paragraph.')
  const selected = await page.getByRole('dialog').getByText('The extracted manuscript. A selectable paragraph.', { exact: true }).evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); return selection.toString()
  })
  expect(selected).toContain('selectable paragraph')
  await page.keyboard.press('Escape')
  await page.locator('input[type=file]').setInputFiles({ name: 'scene.png', mimeType: 'image/png', buffer: Buffer.from('fixture') })
  const thumbnail = page.getByRole('button', { name: 'scene.png', exact: true })
  await expect(thumbnail).toBeVisible()
  const box = await thumbnail.boundingBox()
  await thumbnail.hover()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await thumbnail.boundingBox()).toEqual(box)
  await thumbnail.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByRole('dialog').getByRole('img')).toHaveJSProperty('naturalWidth', 1)
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('chat-attachments-mobile.png') })
  await page.getByRole('button', { name: 'Send revision', exact: true }).click()
  await expect(page.getByTestId('sent-attachments')).toContainText('attachment-1')
  await expect(page.getByTestId('sent-attachments')).toContainText('attachment-2')
  await expect(page.getByRole('button', { name: 'Remove notes.txt' })).toHaveCount(0)
})

test('a failed attachment stays removable and retries parsing without uploading a duplicate file', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  await setup(page, '?chat')
  let uploads = 0, parses = 0
  const now = '2026-09-05T00:00:00.000Z'
  await page.route('**/api/media-objects', route => { uploads++; return route.fulfill({ json: { item: {
    id: 'retry-file', accountId: 'account', kind: 'file', status: 'ready', bucket: 'test', storageKey: 'test', url: 'test', byteSize: 10, mimeType: 'text/plain', origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped', createdAt: now, updatedAt: now,
  } } }) })
  await page.route('**/attachments/prepare', route => {
    parses++
    return parses === 1 ? route.fulfill({ status: 503, json: { error: { code: 'TEMPORARY', message: 'Parser unavailable' } } })
      : route.fulfill({ json: { items: [{ mediaObjectId: 'retry-file', name: 'notes.txt', contentHash: 'a'.repeat(64), byteSize: 10, mimeType: 'text/plain', kind: 'text', text: 'Reference text' }] } })
  })
  await page.locator('textarea').fill('Keep this request')
  await page.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Reference text') })
  await expect(page.getByRole('alert')).toContainText('Parser unavailable')
  await expect(page.getByRole('button', { name: 'Send revision' })).toBeDisabled()
  await page.getByRole('button', { name: 'Retry attachment' }).click()
  await expect(page.getByText('Ready', { exact: true })).toBeVisible()
  expect(uploads).toBe(1)
  expect(parses).toBe(2)
  await expect(page.locator('textarea')).toHaveValue('Keep this request')
  await page.getByRole('button', { name: 'Remove notes.txt' }).click()
  await expect(page.getByRole('button', { name: 'notes.txt', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Send revision' })).toBeEnabled()
})

test('actual generation process is expanded while the reply is not yet available', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await setup(page, '?running')
  await expect(page.getByText(/读取 0 份文档/)).toBeVisible()
  await expect(page.getByText('正在生成第 1 集', { exact: true }).first()).toBeVisible()
  await expect(page.locator('[data-assistant-reply]')).toHaveCount(0)
  await expect(page.locator('textarea')).toBeDisabled()
  await page.getByTestId('finish-step').click()
  const process = page.locator('[data-script-work-process]')
  await expect(process).toHaveCount(1)
  await expect(process.getByRole('button', { name: /已完成：/ })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('[data-assistant-reply]')).toContainText('这次保留了她开门的动作')
  await expect(page.getByText(/本次生成：/)).toHaveCount(0)
})

for (const running of [false, true]) test(`only hovering the work process reveals its copy action: running=${running}`, async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  const requests = await setup(page, running ? '?running' : '')
  const process = page.locator('[data-script-work-process]')
  const copy = process.getByRole('button', { name: '复制工作过程', exact: true })
  await page.mouse.move(0, 0)
  await expect(copy).toHaveCSS('opacity', '0')
  await process.locator('button[aria-expanded]').hover()
  await expect(copy).toHaveCSS('opacity', '1')
  await copy.click()
  await expect(copy).toHaveAttribute('title', '工作过程已复制')
  const content = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
  expect(content).toMatchObject({ type: 'mina.script_workbench.work_log', scriptId: 'script-review-test',
    stepRuns: [{ id: 'step', status: running ? 'running' : 'succeeded' }], events: [{ id: 'event-1' }, { id: 'event-2' }], llmCalls: [] })
  expect(requests.filter(path => path.endsWith('/trace'))).toEqual(['/api/scripts/script-review-test/steps/step/trace'])
  await expect(page.getByRole('button', { name: /复制回复|Copy reply/ })).toHaveCount(running ? 0 : 1)
})

test('each conversation card compares its own draft, and history includes AI turns before document version two exists', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  const now = '2026-09-05T00:00:00.000Z'
  const unchanged = Array.from({ length: 82 }, (_, index) => `保留第 ${index + 1} 行`).join('\n')
  const first = `${unchanged}\n她留在屋里。`, second = `${unchanged}\n她推开门。`
  const drafts = [
    { id: 'proposal-old', accountId: 'account', documentId: 'doc', baseVersion: 1, proposedContent: first, status: 'rejected', decisions: {}, createdAt: now, updatedAt: now,
      revisions: [{ id: 'revision-old', before: '', after: first, changeKind: 'ai', authoredAt: now }] },
    { id: 'proposal', accountId: 'account', documentId: 'doc', baseVersion: 1, proposedContent: `${second}\n后来的手改`, status: 'pending', decisions: {}, createdAt: now, updatedAt: now,
      revisions: [{ id: 'revision-new', before: first, after: second, changeKind: 'ai', authoredAt: now },
        { id: 'revision-manual', before: second, after: `${second}\n后来的手改`, changeKind: 'manual', authoredAt: now }] },
  ]
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/proposals')) return route.fulfill({ json: { items: [...drafts].reverse().map(({ proposedContent: _, revisions, ...draft }) => ({ ...draft, revisions: revisions.map(({ before: _b, after: _a, ...revision }) => revision) })) } })
    if (path.includes('/proposals/')) return route.fulfill({ json: { item: drafts.find(draft => path.endsWith(`/${draft.id}`)) } })
    if (path.endsWith('/history')) return route.fulfill({ json: { items: [{ id: 'base', documentId: 'doc', version: 1, actorType: 'system', changeKind: 'created', authoredAt: now }] } })
    if (path.endsWith('/versions/1')) return route.fulfill({ json: { item: { id: 'base', documentId: 'doc', version: 1, content: '', actorType: 'system', changeKind: 'created', authoredAt: now } } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/ai-review/index.html')
  await expect(page.locator('[data-diff-summary]')).toContainText('+1 lines')
  await expect(page.locator('[data-diff-summary]')).toContainText('−1 lines')
  await page.getByRole('button', { name: /Review changes/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('This edit: before → after.')
  await expect(dialog).toContainText('她推开门。')
  await expect(dialog).not.toContainText('后来的手改')
  const turns = dialog.getByRole('button', { name: /AI conversation edit/ })
  await expect(turns).toHaveCount(2)
  await expect(dialog.getByRole('button', { name: /Manual edit/ })).toHaveCount(1)
  await page.screenshot({ path: test.info().outputPath('screenwriting-conversation-versions.png') })
  await turns.last().click()
  await expect(dialog).toContainText('她留在屋里。')
  await expect(dialog).not.toContainText('她推开门。')
  await dialog.getByRole('button', { name: /Manual edit/ }).click()
  await expect(dialog).toContainText('后来的手改')
})

test('saved history loads earlier pages, preserves loaded versions on failure and retries the same cursor', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  const now = '2026-09-05T00:00:00.000Z'
  let failEarlier = true
  const cursors: Array<string | null> = []
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/history')) {
      const cursor = url.searchParams.get('cursor'); cursors.push(cursor)
      if (cursor && failEarlier) return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'History unavailable' } } })
      return route.fulfill({ json: { items: [{ id: cursor ? 'v2' : 'v3', documentId: 'doc', version: cursor ? 2 : 3, actorType: 'human', changeKind: 'manual', authoredAt: now }], ...(!cursor ? { nextCursor: 'earlier/page+2' } : {}) } })
    }
    if (url.pathname.endsWith('/versions/2')) return route.fulfill({ json: { item: { id: 'v2', documentId: 'doc', version: 2, content: 'An earlier complete manuscript.', actorType: 'human', changeKind: 'manual', authoredAt: now } } })
    if (url.pathname.endsWith('/checkpoints')) return route.fulfill({ json: { headId: null, items: [] } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/ai-review/index.html?history')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: /^v3 / })).toBeVisible()
  await dialog.getByRole('button', { name: 'Load earlier versions' }).click()
  await expect(dialog.getByRole('button', { name: 'Could not load versions. Retry' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: /^v3 / })).toBeVisible()
  failEarlier = false
  await dialog.getByRole('button', { name: 'Could not load versions. Retry' }).click()
  await dialog.getByRole('button', { name: /^v2 / }).click()
  await expect(dialog.locator('[data-history-manuscript]')).toHaveText('An earlier complete manuscript.')
  expect(cursors).toEqual([null, 'earlier/page+2', 'earlier/page+2'])
})

test('version comparison uses the shared keyboard-accessible select on mobile', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  const at = '2026-09-22T12:24:00.000Z'
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    const versions = [1, 2].map(version => ({ id: `v${version}`, documentId: 'doc', version, actorType: 'human', changeKind: 'manual', authoredAt: at }))
    if (path.endsWith('/history')) return route.fulfill({ json: { items: versions } })
    if (path.endsWith('/versions/2')) return route.fulfill({ json: { item: { ...versions[1], content: 'A new ending.' } } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/ai-review/index.html?history')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /^v2 / }).click()
  await dialog.getByRole('button', { name: 'Changes', exact: true }).click()
  await expect(dialog.locator('select')).toHaveCount(0)
  const from = dialog.getByRole('combobox', { name: 'Compare from version' })
  await from.click()
  await page.getByRole('option', { name: 'v1', exact: true }).click()
  const to = dialog.getByRole('combobox', { name: 'Compare to version' })
  await to.focus()
  await page.keyboard.press('Space')
  await page.getByRole('option', { name: 'v2', exact: true }).click()
  await expect(to).toHaveText('v2')
  await expect(dialog).toContainText('A new ending.')
  await to.click()
  await page.screenshot({ path: testInfo.outputPath('version-select-mobile.png') })
  await page.keyboard.press('Escape')
  await expect(to).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('confirmed steps open immutable full text with partial selection, copy and download on desktop and mobile', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  const now = '2026-09-05T00:00:00.000Z'
  const text = '# 夏日的最后一封信\n\n她将信放在窗前。\n这是第二步确认时的结尾。\n\n- 保留**人物选择**\n- 保留结尾'
  const snapshot = { id: 'doc', docType: 'episode_screenplay', episodeId: null, title: '确认稿', version: 2, contentHash: 'a'.repeat(64), finalizedVersion: null }
  let failHistoricalRead = true
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path.includes('/checkpoints')) return fulfillCheckpointFixture(route, [{ id: 'confirmed', accountId: 'account', scriptId: 'script-review-test', stageRunId: 'stage', stage: 2, sequence: 2,
      kind: 'commit', parentId: null, stepRunId: 'old-step', restoredFromId: null, cursorFrom: 0, cursorTo: 0, ownedDocumentIds: ['doc'], beforeDocuments: [{ ...snapshot, version: 1 }], afterDocuments: [snapshot],
      resumeState: { step: 3, cursorFrom: 0, cursorTo: 0, status: 'running' }, label: { stageTitle: '大纲', stepTitle: '人物弧光', step: 2, finalized: false }, inputBaseline: { playbookVersionTag: 'v3', validationConfigId: null }, createdAt: now }])
    if (path.endsWith('/versions/2')) {
      if (failHistoricalRead) return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'History unavailable' } } })
      return route.fulfill({ json: { item: { id: 'v2', documentId: 'doc', version: 2, content: text, actorType: 'ai', changeKind: 'ai', authoredAt: now } } })
    }
    if (path.endsWith('/versions/1')) return route.fulfill({ json: { item: { id: 'v1', documentId: 'doc', version: 1, content: '初稿', actorType: 'system', changeKind: 'created', authoredAt: now } } })
    if (path.endsWith('/proposals/proposal')) return route.fulfill({ json: { item: { id: 'proposal', accountId: 'account', documentId: 'doc', baseVersion: 1, proposedContent: '她推开门。', status: 'pending', decisions: {}, createdAt: now, updatedAt: now } } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto('/src/test-harnesses/ai-review/index.html?history')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: /第 2 步 · 人物弧光/ })).toBeVisible()
  await dialog.getByRole('button', { name: /第 2 步 · 人物弧光/ }).click()
  const manuscript = dialog.locator('[data-history-manuscript]')
  await expect(dialog.getByText('历史稿件加载失败')).toBeVisible()
  await expect(manuscript).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '复制全文', exact: true })).toBeDisabled()
  failHistoricalRead = false
  await dialog.getByRole('button', { name: '重试', exact: true }).click()
  await expect(manuscript.getByRole('heading', { name: '夏日的最后一封信' })).toBeVisible()
  await expect(manuscript.locator('li')).toHaveCount(2)
  await expect(manuscript.locator('[data-streamdown="strong"]')).toHaveText('人物选择')
  await expect(manuscript).toHaveCSS('user-select', 'text')
  await manuscript.evaluate(element => {
    const node = element.querySelector('p')!.firstChild!, range = document.createRange()
    const start = node.textContent!.indexOf('她将信')
    range.setStart(node, start); range.setEnd(node, start + '她将信放在窗前。'.length)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
  })
  await page.keyboard.press('Control+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('她将信放在窗前。')
  await dialog.getByRole('button', { name: '复制全文', exact: true }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text)
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '下载稿件', exact: true }).click()
  expect((await download).suggestedFilename()).toContain('人物弧光')
  await page.screenshot({ path: 'test-results/script-history-desktop.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  await dialog.getByRole('button', { name: '返回修改列表' }).click()
  await dialog.getByRole('button', { name: /第 2 步 · 人物弧光/ }).click()
  await expect(manuscript).toBeVisible()
  await expect(dialog.getByRole('button', { name: '返回修改列表' })).toBeVisible()
  const bounds = await manuscript.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: 'test-results/script-history-mobile.png' })
})

for (const mobile of [false, true]) test(`sending a revision clears and locks the composer and shows a new process: mobile=${mobile}`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: mobile ? 390 : 1280, height: mobile ? 844 : 900 })
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await setup(page, '?chat&delayed-send&step-result')
  let finish!: () => void
  const waiting = new Promise<void>(resolve => { finish = resolve })
  await page.route('**/api/test/revision', async route => { await waiting; await route.fulfill({ json: {} }) })
  await expect(page.getByRole('button', { name: /创意诊断与受众共鸣.*查看更改/ })).toBeVisible()
  await expect(page.getByText('step_result', { exact: true })).toHaveCount(0)
  await page.locator('textarea').fill('不要写母亲生病，改成家庭重新相认。')
  await page.getByRole('button', { name: '发送修改意见', exact: true }).click()
  await expect(page.locator('textarea')).toHaveValue('')
  await expect(page.locator('textarea')).toBeDisabled()
  await expect(page.getByRole('button', { name: '添加附件', exact: true })).toBeDisabled()
  await expect(page.locator('[data-script-pending-message]')).toContainText('不要写母亲生病')
  const progress = page.locator('[data-script-current-progress]')
  await expect(progress).toContainText('AI 正在处理本轮修改')
  await expect(progress).toBeInViewport()
  const previous = page.locator('[data-script-work-process="step"]')
  await expect(previous.getByRole('button', { name: /已完成：/ })).toHaveAttribute('aria-expanded', 'false')
  await page.getByTestId('start-revision').click()
  await expect(page.locator('[data-script-pending-message]')).toHaveCount(0)
  await expect(page.locator('[data-script-work-process="revision-step"]')).toBeVisible()
  await expect(progress.locator('ol').getByText(/读取 0 份文档/)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('revision-running.png') })
  finish()
  await expect(page.locator('textarea')).toBeEnabled()
  await expect(page.locator('[data-assistant-reply]').last()).toContainText('本轮修改已完成')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('AI revision history shows the linked user request and reply with attachments', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await setup(page, '?step-result')
  const now = '2026-09-05T00:00:00.000Z'
  await page.route('**/api/scripts/script-review-test/steps/step/conversation', route => route.fulfill({ json: { items: [
    { id: 'original-user', accountId: 'account', sessionId: 'session', sequence: 80, kind: 'user_note', role: 'user', createdAt: now, body: { type: 'text', text: '保留人物关系，重写结尾。', attachments: [{ mediaObjectId: 'original-file', name: '故事素材.txt', kind: 'text', text: '原始参考内容', contentHash: 'a'.repeat(64), byteSize: 20, mimeType: 'text/plain' }] } },
    { id: 'original-reply', accountId: 'account', sessionId: 'session', sequence: 81, kind: 'step_report', role: 'agent', stepRunId: 'step', createdAt: now, body: { type: 'step_report', title: 'hidden', status: 'succeeded', moduleKeys: [], sections: [{ id: 'assistant_reply', title: '回复', content: '已保留人物关系，**结尾改为重逢**。' }] } },
  ] } }))
  await page.route('**/api/script-documents/doc/proposals?*', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/script-documents/doc/history?*', route => route.fulfill({ json: { items: [] } }))
  await page.route(url => url.pathname.includes('/checkpoints'), route => fulfillCheckpointFixture(route, []))
  await page.getByRole('button', { name: /查看更改/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '本轮对话', exact: true }).click()
  await expect(dialog.getByText('保留人物关系，重写结尾。', { exact: true })).toBeVisible()
  await expect(dialog.locator('[data-streamdown="strong"]')).toHaveText('结尾改为重逢')
  await expect(dialog.getByRole('button', { name: '故事素材.txt', exact: true })).toBeVisible()
})

for (const mobile of [false, true]) test(`batch undo defaults to saved, selects changes 1 3 6 and writes once: mobile=${mobile}`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: mobile ? 390 : 1280, height: mobile ? 844 : 900 })
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  const now = '2026-09-05T00:00:00.000Z'
  const before = Array.from({ length: 6 }, (_, i) => `Scene ${i + 1}\nold ${i + 1}\nunchanged ${i + 1}\n`).join('')
  const after = before.replaceAll('old', 'new'), current = after + 'Later author addition\n'
  let proposal = { id: 'proposal', accountId: 'account', documentId: 'doc', baseVersion: 1, proposedContent: current,
    status: 'pending', decisions: {}, sourceStepRunId: 'step', createdAt: now, updatedAt: now,
    revisions: [{ id: 'original', before, after, changeKind: 'ai', authoredAt: now }] }
  const requests: { path: string; input: any }[] = []
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/changes/preview') || path.endsWith('/changes/apply')) {
      const input = route.request().postDataJSON(); requests.push({ path, input })
      const result = reverseDocumentChange({ before, after, fromVersion: 1, toVersion: 2, current: proposal.proposedContent, ...input })
      const currentContent = proposal.proposedContent
      if (path.endsWith('/apply')) proposal = { ...proposal, proposedContent: result.content, updatedAt: '2026-09-05T00:00:01.000Z', revisions: [...proposal.revisions, { id: 'undo-batch', before: currentContent, after: result.content, changeKind: 'undo', authoredAt: now }] }
      return route.fulfill({ json: { ...result, currentContent, ...(path.endsWith('/apply') ? { proposal } : {}) } })
    }
    if (path.endsWith('/proposals')) return route.fulfill({ json: { items: [proposal] } })
    if (path.endsWith('/proposals/proposal')) return route.fulfill({ json: { item: proposal } })
    if (path.endsWith('/versions/1')) return route.fulfill({ json: { item: { id: 'v1', documentId: 'doc', version: 1, content: before, actorType: 'human', changeKind: 'created', authoredAt: now } } })
    if (path.endsWith('/checkpoints')) return route.fulfill({ json: { headId: null, items: [] } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/ai-review/index.html?step-result')
  await page.getByRole('button', { name: /Review changes/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /^Keep|^Accept|^Reject/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Select all changes', exact: true }).click()
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(6)
  await dialog.getByRole('button', { name: 'Clear selection', exact: true }).click()
  for (const number of [1, 3, 6]) await dialog.getByRole('checkbox', { name: `Undo change ${number}`, exact: true }).check()
  expect(requests).toHaveLength(0)
  expect(proposal.proposedContent).toBe(current)
  await expect(dialog.getByRole('button', { name: 'Undo 3 selected changes', exact: true })).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('batch-undo-selected.png') })
  await dialog.getByRole('button', { name: 'Undo 3 selected changes', exact: true }).click()
  await expect.poll(() => proposal.proposedContent).toBe(current.replace('new 1', 'old 1').replace('new 3', 'old 3').replace('new 6', 'old 6'))
  await expect(dialog).toContainText('Selected changes undone. Other text has been preserved.')
  expect(requests.filter(item => item.path.endsWith('/apply'))).toHaveLength(1)
  expect(requests[0]!.input.hunkIds).toHaveLength(3)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
