import { assetReferenceRevision } from '../packages/contracts/src/modules/story-assets/asset-production'
import { expect, test, type Page } from '@playwright/test'
import { asset, messages, now, revisedPrompt, storyboard, thread } from '../apps/web/src/test-harnesses/episode-production/fixtures'
import { parseStoryboardProtocol } from '../packages/contracts/src/modules/series/storyboard-protocol'

const harness = '/src/test-harnesses/episode-production/index.html'

for (const reviewStatus of ['completed', 'partial'] as const) {
test(`AI text review (${reviewStatus}) preserves choice and submits only selected findings without rendering`, async ({ page }) => {
  const activity: typeof messages = [{ ...messages[1]!, id: 'review-message', threadId: 'episode-thread', parts: [
    { type: 'document', protocol: 'storyboard', text: storyboard.content,
      landing: { kind: 'committed', documentId: storyboard.id, fromVersion: 0, toVersion: 1 } },
    { type: 'quality_review', subject: 'storyboard', status: reviewStatus, reviewId: 'qr_browser', scope: 'selection',
      inputFingerprint: 'a'.repeat(64), reviewedAt: now, summary: '有两项可供确认的文本建议。',
      targets: [{ id: 'sh_a1b2', label: '01 · 门口反应', fingerprint: 'b'.repeat(64) }, { id: 'sh_c3d4', label: '02 · 庭院全景', fingerprint: 'c'.repeat(64) }],
      findings: [
        { id: 'finding_1', targetIds: ['sh_a1b2'], severity: 'suggestion', confidence: 'medium', title: '确认是否保留台词',
          description: '这句台词可能被省略，也可能是有意留白。', evidence: [{ sourceId: 'script', quote: '明天见。' }], suggestion: '按创作意图确认是否补回台词。' },
        { id: 'finding_2', targetIds: ['sh_c3d4'], severity: 'suggestion', confidence: 'low', title: '确认停顿节奏',
          description: '此处可考虑增加停顿，不是硬性时长要求。', evidence: [{ sourceId: 'script', quote: '人物停顿。' }], suggestion: '可适当延长停顿或维持当前设计。' },
      ],
    },
  ] }]
  const state = await open(page, 'storyboard-chat', { activity })
  const card = page.locator(`[data-quality-review="${reviewStatus}"]`)
  if (reviewStatus === 'partial') await expect(card).toContainText('本次质检部分完成')
  await expect(card).toContainText('明天见。')
  await expect(card.getByRole('button', { name: '修复所选问题' })).toBeDisabled()
  expect(state.aiRequests).toHaveLength(0)
  await card.getByRole('button', { name: '全部忽略' }).click()
  await page.reload()
  await expect(card).toContainText('已忽略本次质检建议')
  expect(state.aiRequests).toHaveLength(0)
  await card.getByRole('button', { name: '重新查看' }).click()
  await card.getByRole('checkbox', { name: '确认停顿节奏' }).check()
  await expect(card.getByRole('checkbox', { name: '确认是否保留台词' })).not.toBeChecked()
  await page.screenshot({ path: `test-results/quality-review-${reviewStatus}-desktop.png` })
  await page.setViewportSize({ width: 390, height: 740 })
  expect(await card.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await card.getByRole('button', { name: '修复所选问题' }).click()
  await expect.poll(() => state.aiRequests.length).toBe(1)
  expect(state.aiRequests[0]).toMatchObject({ chainKey: 'writing.storyboard', runIntent: { mode: 'revise', targetIds: ['sh_c3d4'],
    qualityReview: { messageId: 'review-message', reviewId: 'qr_browser', findingIds: ['finding_2'] } } })
  await expect(card.getByRole('button', { name: '已提交修复' })).toBeDisabled()
  expect(state.writes.some(path => path.includes('/tasks'))).toBe(false)
  expect(state.errors).toEqual([])
})
}
test('a review still running after the reply shows progress, and a lost one says it did not finish', async ({ page }) => {
  const review = (id: string, deadlineAt: string) => ({ type: 'quality_review' as const, subject: 'storyboard' as const, status: 'pending' as const,
    reviewId: id, scope: 'selection' as const, inputFingerprint: 'a'.repeat(64), reviewedAt: now, deadlineAt, summary: '', findings: [],
    targets: [{ id: 'sh_a1b2', label: '01 · 门口反应', fingerprint: 'b'.repeat(64) }] })
  const activity: typeof messages = [{ ...messages[1]!, id: 'pending-review', threadId: 'episode-thread', parts: [
    { type: 'text', text: '分镜表已生成。' },
    review('qr_running', new Date(Date.now() + 10 * 60_000).toISOString()),
    review('qr_lost', new Date(Date.now() - 60_000).toISOString()),
  ] }]
  const state = await open(page, 'storyboard-chat', { activity })
  await expect(page.locator('[data-quality-review="pending"]')).toContainText('回复已保存，AI 正在后台质检')
  await expect(page.locator('[data-quality-review="unavailable"]')).toContainText('本次质检未完成')
  await page.screenshot({ path: 'test-results/quality-review-pending-desktop.png' })
  expect(state.aiRequests).toHaveLength(0)
  expect(state.errors).toEqual([])
})

test('one assets conversation names what each reply actually did', async ({ page }) => {
  const reply = (id: string, operation: string, work: string) => ({ ...messages[1]!, id, threadId: 'episode-thread', status: 'sent' as const,
    parts: [{ type: 'text' as const, text: `${work}完成。` }],
    runTimeline: { messageId: id, threadId: 'episode-thread', runId: `run-${id}`, updatedAt: now, steps: [
      { data: { chainKey: 'assets.extract', operation }, eventSequence: 1, sequence: 1, kind: 'compile' as const, state: 'complete' as const, startedAt: now, finishedAt: now, stepId: 'assets.intent.route' },
      { data: { chainKey: 'assets.extract' }, eventSequence: 2, sequence: 2, kind: 'apply' as const, state: 'complete' as const, startedAt: now, finishedAt: now, stepId: work },
    ] } })
  const state = await open(page, 'canvas-chat', { activity: [reply('extract', 'extract', 'extract.apply'), reply('curate', 'revise', 'curation.apply')] })
  await expect(page.getByText('工作过程 · 抽取资产', { exact: false })).toBeVisible()
  await expect(page.getByText('工作过程 · 修改资产', { exact: false })).toBeVisible()
  await page.screenshot({ path: 'test-results/asset-operation-labels.png' })
  expect(state.errors).toEqual([])
})

const referencePng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1kAAAAASUVORK5CYII='

const mockImageUpload = async (page: Page) => {
  await page.route('**/api/media-objects', route => route.fulfill({ json: { item: {
    id: 'uploaded-image', accountId: 'account', kind: 'image', status: 'ready', bucket: 'test', storageKey: 'reference.png',
    url: `data:image/png;base64,${referencePng}`, mimeType: 'image/png', byteSize: 68, origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped', createdAt: now, updatedAt: now,
  } } }))
  await page.route('**/api/media-objects/*/content*', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(referencePng, 'base64') }))
}

const pasteImage = async (target: ReturnType<Page['locator']>) => target.evaluate((element, png) => {
  const bytes = Uint8Array.from(atob(png), character => character.charCodeAt(0))
  const clipboardData = new DataTransfer()
  clipboardData.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
  element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
}, referencePng)

test('normalization completion and batch-scoped history do not feed an infinite timeline update loop', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.route((url) => url.pathname.startsWith('/api/'), route => route.fulfill({ json: { items:
    new URL(route.request().url()).pathname.endsWith('/threads')
      ? [{ id: 'script-thread', projectId: 'project', accountId: 'account', purpose: 'series_script', status: 'active', createdAt: now, updatedAt: now }]
      : [],
  } }))
  await page.goto(`${harness}?mode=normalization`)
  await expect(page.getByText('剧本规范化', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '完成规范化' }).click()
  await expect(page.getByText('第 1 批剧本规范化完成，可以继续检查剧本。', { exact: true })).toBeVisible()
  await expect(page.getByText('第 2 批剧本规范化完成，可以继续检查剧本。', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '查看第二批' }).click()
  await expect(page.getByText('第 2 批剧本规范化完成，可以继续检查剧本。', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '同步相同记录' }).click()
  await page.getByRole('button', { name: '查看第一批' }).click()
  await expect(page.getByText('第 1 批剧本规范化完成，可以继续检查剧本。', { exact: true })).toBeVisible()
  expect(errors).toEqual([])
})
const open = async (page: Page, mode: string, options: { assets?: typeof asset[]; document?: typeof storyboard | null; finalizeFails?: boolean; writing?: boolean; activity?: typeof messages; nodeActivity?: typeof messages; longSource?: boolean } = {}) => {
  const errors: string[] = []
  const writes: string[] = []
  const aiRequests: Record<string, any>[] = []
  let document = options.document === undefined ? structuredClone(storyboard) : options.document
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() === 'POST') writes.push(path)
    if (path.endsWith('/assets')) return route.fulfill({ json: { items: options.assets ?? [asset] } })
    if (path.endsWith('/story-documents')) {
      if (route.request().method() === 'POST') {
        document = { ...storyboard, ...route.request().postDataJSON() }
        return route.fulfill({ json: { item: document } })
      }
      return route.fulfill({ json: { items: document ? [document] : [] } })
    }
    if (path.endsWith('/story-documents/storyboard-doc') && route.request().method() === 'PUT') {
      const input = route.request().postDataJSON()
      if (input.expectedVersion !== document!.version) return route.fulfill({ status: 409, json: { error: { message: 'Version conflict' } } })
      const before = document!
      document = { ...before, content: input.content, version: before.version + 1 }
      const nodes: any[] = JSON.parse(await page.getByTestId('canvas-nodes').textContent() ?? '[]')
      const bindings: Record<string, { video: string; group?: string }> = JSON.parse(await page.getByTestId('canvas-bindings').textContent() ?? '{}')
      const oldShots = parseStoryboardProtocol(before.content).value
      const shots = parseStoryboardProtocol(document.content).value
      const shotOf = (node: any) => Object.entries(bindings).find(([key, binding]) => key.startsWith(`${document!.id}:`) && binding.video === node.id)?.[0].split(':')[1]
      const bound = nodes.filter(node => node.data.nodeType === 'video_generation' && shotOf(node))
      // Emulate the committed server snapshot; database tests exercise its transaction.
      const kept = nodes.filter(node => !bound.includes(node) || shots.some(shot => shot.shotId === shotOf(node)))
      const nextBindings = Object.fromEntries(Object.entries(bindings).filter(([key]) => shots.some(shot => key === `${document!.id}:${shot.shotId}`)))
      for (const shot of shots) {
        let video = bound.find(node => shotOf(node) === shot.shotId)
        if (!video && bound[0] && !oldShots.some(old => old.shotId === shot.shotId)) {
          video = structuredClone(bound[0])
          video.id = `shot_video_${document.id}_${shot.shotId}`
          video.data.config.origin = { kind: 'shot', documentId: document.id, shotId: shot.shotId }
          video.data.mediaSlots = {}
          kept.push(video)
          nextBindings[`${document.id}:${shot.shotId}`] = { video: video.id }
        }
        if (video && oldShots.find(old => old.shotId === shot.shotId)?.body !== shot.body) video.data.config.task.prompt = shot.body
        if (video && input.storyboardRevision?.nodeId === video.id) {
          video.data.config.task.prompt = input.storyboardRevision.prompt
          video.data.config.outputStale = true
        }
      }
      await page.evaluate(snapshot => window.dispatchEvent(new CustomEvent('test-server-canvas', { detail: snapshot })), { nodes: kept, edges: [], shotBindings: nextBindings })
      return route.fulfill({ json: { item: document } })
    }
    if (path.endsWith('/story-documents/storyboard-doc')) return route.fulfill({ json: { item: document } })
    if (path.endsWith('/finalize')) {
      if (options.finalizeFails) return route.fulfill({ status: 500, json: { error: { message: 'Finalize failed' } } })
      document = { ...document!, finalizedVersion: document!.version }
      return route.fulfill({ json: { item: document } })
    }
    if (path.endsWith('/threads')) return route.fulfill({ json: { items: [['canvas-chat', 'shot-workspace', 'shot-chat', 'storyboard-chat'].includes(mode) ? { ...thread, id: 'episode-thread', purpose: 'episode', nodeId: undefined } : thread] } })
    if (path.endsWith('/messages')) {
      if (route.request().method() === 'POST') {
        aiRequests.push(route.request().postDataJSON())
        return route.fulfill({ json: { item: { ...messages[0], parts: route.request().postDataJSON().parts } } })
      }
      return route.fulfill({ json: { items: path.includes('node-thread') ? options.nodeActivity ?? messages : options.activity ?? (options.writing ? [{
        ...messages[1], threadId: 'episode-thread', status: 'streaming', parts: [{ type: 'text', text: '正在生成分镜表…' }],
        runTimeline: { messageId: 'answer', threadId: 'episode-thread', runId: 'run', updatedAt: now, steps: [{
          data: { chainKey: 'writing.storyboard' }, eventSequence: 1, sequence: 1, kind: 'chain', state: 'running', startedAt: now, stepId: 'chain',
        }] },
      }] : []) } })
    }
    if (path.endsWith('/models')) return route.fulfill({ json: { items: [{ available: true, billingMode: 'platform_credit', kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', displayName: 'Seedance 2.0', capabilities: {} }] } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${harness}?mode=${mode}${options.longSource ? '&longSource=1' : ''}`)
  return { errors, writes, aiRequests, document: () => document }
}

test('unresolved video revision selects shots by label, retries, and submits stable IDs once', async ({ page }) => {
  const activity: typeof messages = [{ ...messages[1]!, id: 'selection', threadId: 'episode-thread', parts: [{
    type: 'run_confirmation', chainKey: 'production.storyboard_to_video', title: '选择要优化的镜头', selectTargets: true,
    affected: [
      { identityKey: 'sh_a1b2', label: '01 · 门口反应', summary: '人物转头看向门口。', reason: '同步更新分镜正文与视频提示词', handEdited: false, hasOutput: false },
      { identityKey: 'sh_c3d4', label: '02 · 庭院全景', summary: '月光下的庭院。', reason: '同步更新分镜正文与视频提示词', handEdited: false, hasOutput: false },
    ], documentTarget: { docType: 'storyboard', episodeId: 'episode', baseVersion: 1 }, confirmText: '优化镜头衔接',
    confirmImages: [{ type: 'image', mediaObjectId: 'grid-image', alt: '分镜宫格图' }],
    estimatedModelCalls: 0, staleAfterRun: 0, imagelessAssets: [], runIntent: { mode: 'revise' },
  }] }]
  const state = await open(page, 'shot-chat', { activity })
  const card = page.locator('section').filter({ hasText: '选择要优化的镜头' }).last()
  const submit = card.getByRole('button').last()
  await expect(submit).toBeDisabled()
  await card.getByRole('button', { name: '全选', exact: true }).click()
  await expect(card.getByRole('checkbox', { name: '01 · 门口反应' })).toBeChecked()
  await expect(card).toContainText('已选 2 / 2')
  await card.getByRole('button', { name: '取消全选', exact: true }).click()
  await expect(submit).toBeDisabled()
  await card.getByRole('checkbox', { name: '02 · 庭院全景' }).check()
  await expect(submit).toBeEnabled()
  await expect(card).not.toContainText('sh_c3d4')
  await page.screenshot({ path: 'test-results/shot-selection-desktop.png' })
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/shot-selection-mobile.png' })
  await page.route('**/threads/episode-thread/messages', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: '发送失败，请重试' } } }) : route.fallback())
  await submit.click()
  await expect(page.getByRole('alert')).toContainText('发送失败')
  await expect(card.getByRole('checkbox', { name: '02 · 庭院全景' })).toBeChecked()
  await page.unroute('**/threads/episode-thread/messages')
  await submit.click()
  await expect(card.getByRole('button', { name: '已提交', exact: true })).toBeDisabled()
  expect(state.aiRequests).toHaveLength(1)
  expect(state.aiRequests[0]).toMatchObject({ chainKey: 'production.storyboard_to_video',
    clientMessageId: expect.any(String), runIntent: { mode: 'revise', targetIds: ['sh_c3d4'] },
    documentTarget: { docType: 'storyboard', episodeId: 'episode', baseVersion: 1 },
    parts: [{ type: 'text', text: '优化镜头衔接' }, { type: 'image', mediaObjectId: 'grid-image', alt: '分镜宫格图' }],
  })
  expect(state.errors).toEqual([])
})

test('committed shot result shows prose and prompt and locates the existing video node', async ({ page }) => {
  const activity: typeof messages = [{ ...messages[1]!, id: 'revision', threadId: 'episode-thread', parts: [{
    type: 'document', protocol: 'storyboard', text: '#shot 1 [sh_a1b2] - 门口反应\nduration: 5s\n---\n人物转头看向门口。',
    landing: { kind: 'committed', documentId: storyboard.id, fromVersion: 1, toVersion: 2 },
    videoSync: { documentId: storyboard.id, workflowId: 'workflow', baseVersion: 1, planId: 'revision-plan',
      expectedBindings: [{ shotId: 'sh_a1b2', nodeId: 'shot-node' }], items: [{ key: 'shot-1', title: '门口反应', status: 'planned',
        identity: { kind: 'shot', documentId: storyboard.id, shotId: 'sh_a1b2' }, edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
        nodes: [{ key: 'video', title: '门口反应', nodeType: 'video_generation', prompt: '中景，人物缓慢转头。',
          taskDraft: { kind: 'video_generation', provider: 'dev', model: 'video', params: {}, prompt: '中景，人物缓慢转头。' }, mediaSlots: [], promptMentions: [] }],
      }] },
  }] }]
  const state = await open(page, 'shot-chat', { activity })
  await expect(page.getByText('正文与提示词已同步更新')).toBeVisible()
  const card = page.getByRole('region', { name: '镜头修改结果' })
  const cardWidth = await card.evaluate(el => ({ width: el.clientWidth, parent: el.parentElement!.clientWidth }))
  expect(cardWidth.width).toBeGreaterThanOrEqual(cardWidth.parent - 2)
  // Production posters are media references, not directly loadable image URLs.
  const setPoster = async (poster: { url: string; mediaObjectId?: string }) => page.evaluate(async poster => {
    const modulePath = '/src/features/workflow-canvas/media/media-preview-store.ts'
    const { useMediaPreviewStore } = await import(/* @vite-ignore */ modulePath)
    useMediaPreviewStore.getState().setNodePreview('shot-node', {
      poster: { id: 'poster', kind: 'image', role: 'poster', index: 0, ...poster }, resources: [],
    })
  }, poster)
  const posterRequests: string[] = []
  await page.route('**/api/media-objects/*/content*', route => {
    posterRequests.push(route.request().url())
    return new URL(route.request().url()).pathname.includes('/missing-poster/')
      ? route.fulfill({ status: 404, body: '' })
      : route.fulfill({ contentType: 'image/png', body: Buffer.from(referencePng, 'base64') })
  })
  await setPoster({ mediaObjectId: 'shot-poster', url: 's3://private-bucket/poster.png' })
  await expect(card.locator('img')).toHaveAttribute('src', /\/api\/media-objects\/shot-poster\/content$/)
  await expect.poll(() => card.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await setPoster({ url: 'mina://media/missing-poster' })
  await expect.poll(() => posterRequests.filter(url => url.includes('/missing-poster/')).length).toBe(3)
  await expect(card.locator('img')).toHaveCount(0)
  await expect(card.getByText('01', { exact: true })).toBeVisible()
  // A new resource must recover even after the previous image exhausted retries.
  await setPoster({ url: 'mina://media/replacement-poster' })
  await expect(card.locator('img')).toHaveAttribute('src', /\/api\/media-objects\/replacement-poster\/content$/)
  await expect.poll(() => card.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await card.getByRole('button', { name: '第 01 镜 · 门口反应', exact: true }).click()
  await expect(page.getByText('人物转头看向门口。', { exact: true })).toBeVisible()
  await card.getByRole('tab', { name: '视频提示词', exact: true }).click()
  await expect(page.getByText('中景，人物缓慢转头。', { exact: true })).toBeVisible()
  await expect(page.getByText('人物转头看向门口。', { exact: true })).not.toBeVisible()
  await card.getByRole('button', { name: '定位视频节点 · 第 01 镜', exact: true }).click()
  await expect(page.getByTestId('destination')).toHaveText('shot-node')
  await page.screenshot({ path: 'test-results/shot-result-desktop.png' })
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/shot-result-mobile.png' })
  expect(state.errors).toEqual([])
})

test('shots that did not compile are named with their reason and retried on their own', async ({ page }) => {
  const activity: typeof messages = [{ ...messages[1]!, id: 'partial', threadId: 'episode-thread', parts: [{
    type: 'document', protocol: 'storyboard', text: '#shot 1 [sh_a1b2] - 门口反应\nduration: 5s\n---\n人物转头看向门口。',
    landing: { kind: 'committed', documentId: storyboard.id, fromVersion: 1, toVersion: 1 },
    videoSync: { documentId: storyboard.id, workflowId: 'workflow', baseVersion: 1, planId: 'partial-plan', perShot: true,
      expectedBindings: [{ shotId: 'sh_a1b2', nodeId: 'shot-node' }], items: [{ key: 'shot-1', title: '门口反应', status: 'planned',
        identity: { kind: 'shot', documentId: storyboard.id, shotId: 'sh_a1b2' }, edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
        nodes: [{ key: 'video', title: '门口反应', nodeType: 'video_generation', prompt: '中景，人物缓慢转头。',
          taskDraft: { kind: 'video_generation', provider: 'dev', model: 'video', params: {}, prompt: '中景，人物缓慢转头。' }, mediaSlots: [], promptMentions: [] }],
      }] },
    videoFailures: [
      { shot: 7, shotId: 'sh_g7h8', reason: 'filtered', repairAttempts: 0, messageKey: 'chat_error_ai_output_filtered' },
      { shot: 8, shotId: 'sh_i9j0', reason: 'Prompt is required.', repairAttempts: 0, messageKey: 'chat_video_shot_compile_failed' },
      { shot: 9, shotId: 'sh_k1l2', reason: 'edited', repairAttempts: 0, messageKey: 'chat_video_shot_canvas_changed' },
    ],
  }] }]
  const state = await open(page, 'shot-chat', { activity })
  const card = page.getByRole('region', { name: '镜头修改结果' })
  // The landed shot is still listed; the ones left alone follow it, each with its own reason.
  await expect(card.getByRole('button', { name: '第 01 镜 · 门口反应', exact: true })).toBeVisible()
  const failures = card.getByTestId('shot-failures')
  await expect(card.getByText('已更新 1 / 4 镜')).toBeVisible()
  await expect(failures.getByText('3 镜未生成')).toBeVisible()
  await expect(failures.getByRole('listitem')).toHaveCount(3)
  await expect(failures.getByRole('listitem').nth(0)).toContainText('第 7 镜')
  await expect(failures.getByRole('listitem').nth(1)).toContainText('第 8 镜：这一镜的生成设置无法编译：Prompt is required.')
  await expect(failures.getByRole('listitem').nth(2)).toContainText('已保留你的修改')
  await expect(failures.getByText('filtered')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/shot-failures-desktop.png' })
  await failures.getByRole('button', { name: '重试失败项（3）' }).click()
  await expect(failures.getByText('已提交重试')).toBeVisible()
  await expect(failures.getByRole('button', { name: '重试失败项（3）' })).toHaveCount(0)
  expect(state.aiRequests).toHaveLength(1)
  expect(state.aiRequests[0]).toMatchObject({ chainKey: 'production.storyboard_to_video',
    documentTarget: { docType: 'storyboard', episodeId: 'episode' }, runIntent: { mode: 'fill_gaps', targetIds: ['sh_g7h8', 'sh_i9j0', 'sh_k1l2'] } })
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/shot-failures-mobile.png' })
  expect(state.errors).toEqual([])
})

test('six shot results stay compact and expand one readable panel on narrow screens', async ({ page }) => {
  const titles = ['候车大厅', '高铁站台', '陆淮工位', '初雪窗景', '摄影展厅', '展厅门口']
  const ids = titles.map((_, index) => `sh_${String(index + 1).padStart(4, '0')}`)
  const body = '柔和晨光穿过玻璃，人物转头望向门口。'.repeat(40)
  const resultPart = {
    type: 'document', protocol: 'storyboard',
    text: titles.map((title, index) => `#shot ${index + 1} [${ids[index]}] - ${title}\nduration: 14s\n---\n${body}`).join('\n\n'),
    landing: { kind: 'committed', documentId: storyboard.id, fromVersion: 1, toVersion: 2 },
    videoSync: { documentId: storyboard.id, workflowId: 'workflow', baseVersion: 1, planId: 'six-shots',
      expectedBindings: ids.map(shotId => ({ shotId })),
      items: titles.map((title, index) => ({ key: `shot-${index}`, title, status: 'planned',
        identity: { kind: 'shot', documentId: storyboard.id, shotId: ids[index] }, edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
        nodes: [{ key: `video-${index}`, title, nodeType: 'video_generation', prompt: body,
          taskDraft: { kind: 'video_generation', provider: 'dev', model: 'video', params: {}, prompt: body }, mediaSlots: [], promptMentions: [] }],
      })),
    },
  }
  const state = await open(page, 'shot-chat', { activity: [{ ...messages[1]!, id: 'six-results', threadId: 'episode-thread', parts: [resultPart] }] })
  const canvasNodes = JSON.parse(await page.getByTestId('canvas-nodes').textContent() ?? '[]')
  const template = canvasNodes.find((entry: any) => entry.data.nodeType === 'video_generation')
  await page.evaluate(snapshot => window.dispatchEvent(new CustomEvent('test-server-canvas', { detail: snapshot })), {
    nodes: [...canvasNodes.filter((entry: any) => entry.data.nodeType !== 'video_generation'), ...ids.map((shotId, index) => ({ ...template, id: `shot-node-${index}`,
      data: { ...template.data, config: { ...template.data.config, origin: { kind: 'shot', documentId: storyboard.id, shotId } } } }))], edges: [],
    shotBindings: Object.fromEntries(ids.map((shotId, index) => [`${storyboard.id}:${shotId}`, { video: `shot-node-${index}` }])),
  })
  const card = page.getByRole('region', { name: '镜头修改结果' })
  await expect(card.getByText('已新增视频节点', { exact: true })).toHaveCount(6)
  await expect(card.getByRole('tab')).toHaveCount(0)
  expect((await card.boundingBox())!.height).toBeLessThan(430)
  await page.screenshot({ path: 'test-results/shot-results-six-desktop.png' })
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/shot-results-six-mobile.png' })
  await card.getByRole('button', { name: '第 01 镜 · 候车大厅', exact: true }).click()
  await card.getByRole('button', { name: '第 02 镜 · 高铁站台', exact: true }).click()
  await expect(card.getByRole('button', { name: '第 01 镜 · 候车大厅', exact: true })).toHaveAttribute('aria-expanded', 'false')
  const panel = card.getByRole('tabpanel')
  await expect(panel).toHaveCount(1)
  const sizes = await panel.evaluate(el => ({ clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, widthOverflow: el.scrollWidth - el.clientWidth }))
  expect(sizes.scrollHeight).toBeGreaterThan(sizes.clientHeight)
  expect(sizes.clientHeight).toBeLessThanOrEqual(256)
  expect(sizes.widthOverflow).toBeLessThanOrEqual(1)
  const tabs = await card.getByRole('tablist').boundingBox()
  expect((await panel.boundingBox())!.y).toBeGreaterThan(tabs!.y + tabs!.height)
  await page.screenshot({ path: 'test-results/shot-results-six-expanded.png' })
  expect(state.errors).toEqual([])
})

for (const mode of ['storyboard', 'shot-rail']) {
  test(`manual shot in ${mode}: insert, edit source, create bound node, edit prompt without AI`, async ({ page }) => {
    const state = await open(page, mode)
    await page.getByRole('button', { name: '在末尾添加镜头', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('textbox', { name: '分镜正文', exact: true })).toBeVisible()
    await expect(dialog.getByRole('textbox', { name: '分镜正文', exact: true })).toHaveValue('')
    await expect(dialog.getByRole('textbox', { name: '分镜正文', exact: true })).toHaveAttribute('placeholder', /分镜正文/)
    await dialog.getByRole('textbox', { name: '镜头标题（可空）' }).fill('手工反应镜头')
    await dialog.getByRole('spinbutton', { name: '时长（秒）' }).fill('6')
    await dialog.getByRole('textbox', { name: '分镜正文', exact: true }).fill('人物转头，看向门口。')
    await dialog.getByRole('button', { name: /^保存(并打开视频设置|这一镜)$/ }).click()
    const shots = parseStoryboardProtocol(state.document()!.content).value
    expect(shots[1]).toMatchObject({ title: '手工反应镜头', duration: { kind: 'seconds', seconds: 6 } })
    const promptInput = dialog.getByRole('textbox', { name: '提示词', exact: true })
    await expect(promptInput).toBeVisible()
    await expect(promptInput).toHaveValue('人物转头，看向门口。')
    await expect(dialog.getByRole('button', { name: '生成本镜', exact: true }).last()).toBeEnabled()
    await promptInput.fill('中景，人物缓慢转头。')
    await expect(dialog.getByRole('button', { name: '生成本镜', exact: true }).last()).toBeEnabled()
    const nodes = () => page.getByTestId('canvas-nodes').textContent().then((value) => JSON.parse(value ?? '[]'))
    const bindings = () => page.getByTestId('canvas-bindings').textContent().then((value) => JSON.parse(value ?? '{}'))
    const boundVideo = async () => { const id = (await bindings())[`${state.document()!.id}:${shots[1]!.shotId}`]?.video; return (await nodes()).find((node: any) => node.id === id) }
    await expect.poll(async () => (await boundVideo())?.data.config.task.prompt).toBe('中景，人物缓慢转头。')
    const snapshot = await nodes()
    const video = await boundVideo()
    expect(snapshot.find((node: any) => node.id === video.parentId).data.nodeType).toBe('node_group')
    expect(state.aiRequests).toEqual([])
    await page.setViewportSize({ width: 390, height: 700 })
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: `test-results/manual-${mode}-mobile.png` })
    expect(state.errors).toEqual([])
  })
}

test('inserting shot 03 updates table ordinals and saves directly into video settings', async ({ page }) => {
  const content = [1, 2, 3, 4].map(index => `#shot ${index} [sh_000${index}]\nduration: 6s\n---\nOriginal shot ${index}.`).join('\n\n')
  const state = await open(page, 'shot-rail', { document: { ...storyboard, content } })
  await page.getByRole('button', { name: '第 2 镜的操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '在下方插入镜头', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: '分镜正文', exact: true }).fill('Inserted third shot.')
  await dialog.getByRole('button', { name: /^保存(并打开视频设置|这一镜)$/ }).click()
  await expect(dialog.getByRole('textbox', { name: '提示词', exact: true })).toHaveValue('Inserted third shot.')
  const shots = parseStoryboardProtocol(state.document()!.content).value
  expect(shots.map(shot => shot.index)).toEqual([1, 2, 3, 4, 5])
  expect(shots[2]?.body).toBe('Inserted third shot.')
  expect(shots[3]).toMatchObject({ shotId: 'sh_0003', index: 4 })
  expect(shots[4]).toMatchObject({ shotId: 'sh_0004', index: 5 })
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

test('saving existing storyboard text explains linked prompt synchronization', async ({ page }) => {
  const state = await open(page, 'shot-rail')
  await page.getByRole('button', { name: '第 1 镜的操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '编辑分镜正文', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('保存分镜正文，并同步已关联节点的提示词。已有视频保留，需要重新生成。')).toBeVisible()
  await dialog.getByRole('textbox', { name: '分镜正文', exact: true }).fill('只更新分镜正文。')
  await dialog.getByRole('button', { name: '保存这一镜', exact: true }).click()
  expect(state.document()!.content).toContain('只更新分镜正文。')
  await expect(dialog.getByRole('textbox', { name: '提示词', exact: true })).toHaveValue('只更新分镜正文。')
  expect(state.aiRequests).toEqual([])
})

test('AI storyboard edits open the video-stage chat and remain visible while streaming and after failure', async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('mina.series-studio.chat-layout')) localStorage.setItem('mina.series-studio.chat-layout', JSON.stringify({ open: false }))
  })
  const activity = [{ ...messages[1]!, id: 'writing-answer', threadId: 'episode-thread', status: 'streaming' as const,
    parts: [{ type: 'text' as const, text: '正在改写第 1 镜：人物转头看向门口。' }],
    runTimeline: { messageId: 'writing-answer', threadId: 'episode-thread', runId: 'write-shot', updatedAt: now,
      steps: [{ kind: 'chain' as const, state: 'running' as const, stepId: 'chain', eventSequence: 1, sequence: 1, startedAt: now, data: { chainKey: 'writing.storyboard' } }] },
  }]
  const state = await open(page, 'shot-workspace', { activity })
  await expect(page.getByText('正在改写第 1 镜：人物转头看向门口。', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '第 1 镜的操作', exact: true }).click()
  await page.getByRole('menuitem', { name: 'AI 改写分镜正文', exact: true }).click()
  const rewrite = page.getByRole('dialog', { name: 'AI 改写第 1 镜' })
  expect(state.aiRequests).toEqual([])
  await expect(rewrite.getByRole('button', { name: '开始改写', exact: true })).toBeDisabled()
  await rewrite.getByRole('textbox', { name: '修改要求', exact: true }).fill('保留对白，改为门口方向的近景。')
  await page.screenshot({ path: 'test-results/shot-rewrite-instructions-desktop.png' })
  await page.setViewportSize({ width: 390, height: 700 })
  await expect(rewrite.getByRole('button', { name: '开始改写', exact: true })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: 'test-results/shot-rewrite-instructions-mobile.png' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route('**/threads/episode-thread/messages', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: '发送失败，请重试' } } })
    : route.fallback())
  await rewrite.getByRole('button', { name: '开始改写', exact: true }).click()
  await expect(rewrite.getByRole('alert')).toContainText('发送失败')
  await expect(rewrite.getByRole('textbox', { name: '修改要求', exact: true })).toHaveValue('保留对白，改为门口方向的近景。')
  await page.unroute('**/threads/episode-thread/messages')
  await rewrite.getByRole('button', { name: '开始改写', exact: true }).click()
  await expect.poll(() => state.aiRequests.length).toBe(1)
  expect(state.aiRequests[0]).toMatchObject({ runIntent: { mode: 'revise', targetIds: ['sh_a1b2'] }, parts: [{ type: 'text', text: expect.stringContaining('保留对白，改为门口方向的近景。') }] })
  await expect(rewrite).toHaveCount(0)
  await expect(page.getByText('正在改写第 1 镜：人物转头看向门口。', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/shot-ai-progress-desktop.png' })
  await page.route('**/threads/episode-thread/messages*', route => route.fulfill({ json: { items: [{ ...activity[0], status: 'failed',
    parts: [{ type: 'text', text: '分镜正文改写失败，请重试。' }], runTimeline: { ...activity[0]!.runTimeline, steps: [{ ...activity[0]!.runTimeline.steps[0], state: 'failed' }] },
  }] } }))
  await page.reload()
  await expect(page.getByText('分镜正文改写失败，请重试。', { exact: true })).toBeVisible()
  expect(state.errors).toEqual([])
})

test('a first storyboard can be written manually without AI or asset confirmation', async ({ page }) => {
  const state = await open(page, 'storyboard', { document: null, assets: [] })
  await page.getByRole('button', { name: '在末尾添加镜头', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('textbox', { name: '分镜正文', exact: true })).toBeVisible()
  expect(parseStoryboardProtocol(state.document()!.content).value).toHaveLength(1)
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

test('failed saves retain the source draft and do not launch AI or remove canvas nodes', async ({ page }) => {
  const state = await open(page, 'storyboard')
  await page.getByRole('button', { name: '在末尾添加镜头', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: '分镜正文', exact: true }).fill('保留未保存内容')
  await page.route('**/api/story-documents/storyboard-doc', route => route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: '暂时无法保存' } } }))
  await dialog.getByRole('button', { name: '保存这一镜', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('暂时无法保存')
  await expect(dialog.getByRole('textbox', { name: '分镜正文', exact: true })).toHaveValue('保留未保存内容')
  expect(state.document()!.content).not.toContain('保留未保存内容')
  await page.unroute('**/api/story-documents/storyboard-doc')
  await dialog.getByRole('button', { name: '保存这一镜', exact: true }).click()
  await expect(dialog.getByText('保留未保存内容', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: '提示词', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.route('**/api/story-documents/storyboard-doc', route => route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: '暂时无法保存' } } }))
  await page.getByRole('button', { name: '第 1 镜的操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '删除镜头', exact: true }).click()
  const deletion = page.getByRole('alertdialog')
  await deletion.getByRole('button', { name: '删除', exact: true }).click()
  await expect(deletion.getByRole('alert')).toContainText('暂时无法保存')
  expect(parseStoryboardProtocol(state.document()!.content).value).toHaveLength(2)
  expect(JSON.parse(await page.getByTestId('canvas-nodes').textContent() ?? '[]').some((node: any) => node.id === 'shot-node')).toBe(true)
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

test('AI insertion waits for its placeholder to be saved and targets only that stable shot id', async ({ page }) => {
  const state = await open(page, 'storyboard')
  let release: (() => void) | undefined
  await page.route('**/api/story-documents/storyboard-doc', async route => {
    await new Promise<void>((resolve) => { release = resolve })
    return route.fallback()
  })
  await page.getByRole('button', { name: '第 1 镜的操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '在下方让 AI 补一镜', exact: true }).click()
  const rewrite = page.getByRole('dialog', { name: 'AI 改写第 2 镜' })
  expect(release).toBeUndefined()
  await rewrite.getByRole('textbox', { name: '修改要求', exact: true }).fill('补一个听到消息后的反应镜头。')
  await rewrite.getByRole('button', { name: '开始改写', exact: true }).click()
  await expect.poll(() => Boolean(release)).toBe(true)
  expect(state.aiRequests).toEqual([])
  release!()
  await expect.poll(() => state.aiRequests.length).toBe(1)
  const shotId = parseStoryboardProtocol(state.document()!.content).value[1]!.shotId
  expect(state.aiRequests[0]).toMatchObject({ runIntent: { mode: 'revise', targetIds: [shotId] } })
  expect(state.errors).toEqual([])
})

async function openAssetLibrary(page: Page, failMembership = false) {
  const assets: typeof asset.asset[] = []
  const membership = new Set<string>()
  let creates = 0
  let membershipFails = failMembership
  const state = await open(page, 'asset-library', { assets: [] })
  await page.route('**/api/projects/project/story-assets', route => {
    if (route.request().method() === 'POST') {
      creates += 1
      const created = { ...structuredClone(asset.asset), ...route.request().postDataJSON(), id: `manual-${creates}`, images: [] }
      assets.push(created)
      return route.fulfill({ json: { item: created } })
    }
    return route.fulfill({ json: { items: assets } })
  })
  await page.route('**/api/episodes/episode/assets', route => route.fulfill({ json: {
    items: assets.filter((item) => membership.has(item.id)).map((item) => ({ asset: item, source: 'manual' })),
  } }))
  await page.route('**/api/episodes/episode/assets/*', route => {
    if (membershipFails) return route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: '加入本集失败' } } })
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!
    if (route.request().method() === 'DELETE') membership.delete(id)
    else membership.add(id)
    return route.fulfill({ json: { success: true } })
  })
  await page.route('**/api/story-assets/*', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!
    const index = assets.findIndex((item) => item.id === id)
    if (route.request().method() === 'DELETE') {
      assets.splice(index, 1)
      membership.delete(id)
      return route.fulfill({ json: { success: true } })
    }
    assets[index] = { ...assets[index]!, ...route.request().postDataJSON() }
    return route.fulfill({ json: { item: assets[index] } })
  })
  await page.route('**/api/story-asset-variants/*', route => {
    assets[0]!.variants[0] = { ...assets[0]!.variants[0]!, ...route.request().postDataJSON() }
    return route.fulfill({ json: { item: assets[0] } })
  })
  await page.reload()
  return { ...state, assets, membership, creates: () => creates, recoverMembership: () => { membershipFails = false } }
}

test('episode assets can be created, renamed, edited, and deleted manually with immediate membership refresh', async ({ page }) => {
  const state = await openAssetLibrary(page)
  await expect(page.getByRole('link', { name: '管理全部资产' })).toHaveCount(0)
  await page.getByRole('button', { name: '新建资产', exact: true }).click()
  const create = page.getByRole('dialog', { name: '新建资产' })
  await create.getByPlaceholder('名称，例如：李华').fill('手工角色')
  await create.getByRole('button', { name: '创建', exact: true }).click()
  await expect(create).toHaveCount(0)
  await expect(page.getByRole('button', { name: '移出本集', exact: true })).toBeVisible()
  expect(state.membership.has(state.assets[0]!.id)).toBe(true)
  await page.getByRole('button', { name: '管理', exact: true }).click()
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click()
  const rename = page.getByRole('dialog', { name: '重命名资产' })
  await rename.getByRole('textbox').fill('新角色名')
  await rename.getByRole('button', { name: '重命名', exact: true }).click()
  await expect(rename).toHaveCount(0)
  // The detail is in the library panel; its header follows the rename.
  await expect(page.locator('aside').getByText('新角色名', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: '状态操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '编辑状态', exact: true }).click()
  const editState = page.getByRole('dialog', { name: '编辑状态' })
  await editState.getByRole('textbox', { name: '状态名称', exact: true }).fill('夜间造型')
  await editState.getByRole('textbox', { name: '状态描述', exact: true }).fill('黑色外套')
  await editState.getByRole('button', { name: '保存状态', exact: true }).click()
  await expect(editState).toHaveCount(0)
  await expect(page.getByRole('button', { name: /夜间造型/ })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await page.locator('aside').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/manual-assets-mobile.png' })
  await page.getByRole('button', { name: '管理', exact: true }).click()
  await page.getByRole('menuitem', { name: '删除资产', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '删除资产', exact: true }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /本集（0）/ })).toBeVisible()
  expect(state.assets).toEqual([])
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

test('failed episode membership keeps the created asset available for retry without duplicating it', async ({ page }) => {
  const state = await openAssetLibrary(page, true)
  await page.getByRole('button', { name: '新建资产', exact: true }).click()
  await page.getByRole('dialog').getByPlaceholder('名称，例如：李华').fill('保留资产')
  await page.getByRole('dialog').getByRole('button', { name: '创建', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '新建资产', exact: true })).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('加入本集失败')
  await expect(page.getByRole('button', { name: '加入本集', exact: true })).toBeVisible()
  state.recoverMembership()
  await page.getByRole('button', { name: '加入本集', exact: true }).click()
  await expect(page.getByRole('button', { name: '移出本集', exact: true })).toBeVisible()
  expect(state.creates()).toBe(1)
  expect(state.errors).toEqual([])
})

test('asset lists and merge choices can be searched by name and alias without leaving the workbench', async ({ page }) => {
  const state = await openAssetLibrary(page)
  for (const name of ['林岚', '林兰']) {
    await page.getByRole('button', { name: '新建资产', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '新建资产', exact: true })
    await dialog.getByPlaceholder('名称，例如：李华').fill(name)
    await dialog.getByPlaceholder('其他姓名、称谓或外号，用逗号分隔').fill(name === '林岚' ? '小岚' : '重复角色')
    await dialog.getByRole('button', { name: '创建', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    if (name === '林岚') await page.getByRole('button', { name: '返回资产列表', exact: true }).click()
  }
  const picker = page.getByRole('combobox', { name: '选择要合并到当前资产的重复项' })
  await picker.click()
  await page.getByRole('combobox', { name: '搜索资产', exact: true }).fill('小岚')
  await page.getByRole('option', { name: '林岚', exact: true }).click()
  await expect(picker).toContainText('林岚')
  await page.getByRole('button', { name: '返回资产列表', exact: true }).click()
  await page.getByRole('textbox', { name: '搜索资产', exact: true }).fill('小岚')
  await expect(page.locator('article')).toHaveCount(1)
  await expect(page.locator('article')).toContainText('林岚')
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

test('an asset remains in the episode when its optional reference upload fails', async ({ page }) => {
  const state = await openAssetLibrary(page)
  await page.route('**/api/media-objects', route => route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: '参考图上传失败' } } }))
  await page.getByRole('button', { name: '新建资产', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建资产', exact: true })
  await dialog.getByPlaceholder('名称，例如：李华').fill('带参考图的角色')
  await dialog.locator('input[type=file]').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1kAAAAASUVORK5CYII=', 'base64') })
  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('参考图上传失败')
  await expect(page.getByRole('button', { name: '添加图片', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '移出本集', exact: true })).toBeVisible()
  expect(state.creates()).toBe(1)
  expect(state.errors).toEqual([])
})

test('assets accept pasted images and create named states with generated keys and usable selectors', async ({ page }) => {
  const state = await openAssetLibrary(page)
  await mockImageUpload(page)
  const binds: Record<string, any>[] = []
  await page.route('**/api/story-assets/*/images', route => {
    const input = route.request().postDataJSON()
    binds.push(input)
    state.assets[0]!.images.push({ ...asset.asset.images[0]!, ...input, id: `image-${binds.length}`, storyAssetId: state.assets[0]!.id, refKey: `img_${binds.length}` })
    return route.fulfill({ json: { item: state.assets[0] } })
  })
  let variantInput: Record<string, any> | undefined
  await page.route('**/api/story-assets/*/variants', route => {
    variantInput = route.request().postDataJSON()
    state.assets[0]!.variants.push({ ...asset.asset.variants[0]!, ...variantInput, id: 'new-variant', refKey: 'var_rain', title: variantInput!.title, isDefault: false })
    return route.fulfill({ json: { item: state.assets[0] } })
  })
  await page.getByRole('button', { name: '新建资产', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建资产', exact: true })
  await dialog.getByPlaceholder('名称，例如：李华').fill('雨夜角色')
  await pasteImage(dialog)
  await expect(dialog.getByRole('img', { name: 'pasted.png' })).toBeVisible()
  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  await expect.poll(() => binds.length).toBe(1)
  await expect(dialog).toHaveCount(0)
  await pasteImage(page.locator('aside article').first())
  await expect.poll(() => binds.length).toBe(2)
  // The add tile is the upload target: hovering it is enough for Ctrl/⌘+V, nothing has to be focused first.
  const addTile = page.locator('article').getByRole('button', { name: '添加图片', exact: true })
  await expect(addTile).toContainText('点击或 Ctrl/⌘+V 粘贴')
  await addTile.hover()
  await pasteImage(page.locator('body'))
  await expect.poll(() => binds.length).toBe(3)
  // A clipboard carrying text pasted into a text field stays text.
  await page.getByRole('textbox', { name: '图片说明', exact: true }).evaluate(element => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([new Uint8Array([1])], 'copied.png', { type: 'image/png' }))
    clipboardData.setData('text/plain', '侧面')
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await page.waitForTimeout(300)
  expect(binds).toHaveLength(3)
  await page.screenshot({ path: 'test-results/asset-add-tile.png' })
  await page.getByRole('button', { name: '新增状态', exact: true }).click()
  const createState = page.getByRole('dialog', { name: '新增状态' })
  await expect(page.getByPlaceholder(/状态键/)).toHaveCount(0)
  await createState.getByRole('textbox', { name: '状态名称', exact: true }).fill('雨夜')
  await createState.getByRole('textbox', { name: '状态描述', exact: true }).fill('白衬衫和头发被雨淋湿。')
  await page.screenshot({ path: 'test-results/asset-create-state-desktop.png' })
  await page.setViewportSize({ width: 390, height: 700 })
  await expect(createState.getByRole('button', { name: '创建状态', exact: true })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: 'test-results/asset-create-state-mobile.png' })
  await createState.getByRole('button', { name: '创建状态', exact: true }).click()
  await expect(createState).toHaveCount(0)
  await expect.poll(() => variantInput?.stateKey).toMatch(/^state-[a-f0-9]{8}$/)
  expect(variantInput?.inheritsFromVariantId).toBe('variant')
  await page.getByRole('button', { name: '状态操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '编辑状态', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '编辑状态' }).getByText(/描述相对「现代装」/)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: /现代装.*默认/ }).click()
  await expect(page.locator('select:visible')).toHaveCount(0)
  await page.getByRole('combobox', { name: '移动图片到状态' }).click()
  await expect(page.getByRole('option', { name: '雨夜', exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/asset-state-selector-desktop.png' })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await page.locator('aside').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(state.errors).toEqual([])
})

for (const state of ['missing', 'empty', 'existing'] as const) test(`storyboard chat distinguishes initial generation and existing revision: ${state}`, async ({ page }) => {
  const opened = await open(page, 'storyboard-chat', { document: state === 'missing' ? null : { ...storyboard, ...(state === 'empty' ? { content: '' } : {}) } })
  await mockImageUpload(page)
  const panel = page.locator('aside')
  const input = panel.getByRole('textbox', { name: '智能体消息' })
  const text = '上面三张宫格图分别是本集的分镜宫格图，一个镜头 13-15秒，整体1-2分钟，完成生成完整分镜表'
  await panel.locator('input[type=file]').setInputFiles(Array.from({ length: 3 }, (_, index) => ({
    name: `宫格图${index + 1}.png`, mimeType: 'image/png', buffer: Buffer.from(referencePng, 'base64'),
  })))
  for (let index = 1; index <= 3; index++) await expect(panel.getByRole('button', { name: `宫格图${index}.png`, exact: true })).toBeVisible()
  await input.fill(text)
  await panel.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect.poll(() => opened.aiRequests.length).toBe(1)
  expect(opened.aiRequests[0]).toMatchObject({ chainKey: 'writing.storyboard',
    documentTarget: { docType: 'storyboard', episodeId: 'episode' }, runIntent: { mode: state === 'existing' ? 'revise' : 'generate' },
    parts: [{ type: 'text', text }, ...Array.from({ length: 3 }, (_, index) => ({ type: 'image', mediaObjectId: 'uploaded-image', alt: `宫格图${index + 1}.png` }))],
  })
  expect(opened.aiRequests[0]?.runIntent.targetIds).toBeUndefined()
  expect(opened.errors).toEqual([])
})

test('shot video chat uploads and pastes grid images and sends a bulk revision with the episode scope', async ({ page }) => {
  const state = await open(page, 'shot-chat')
  await mockImageUpload(page)
  const panel = page.locator('aside')
  const input = panel.getByRole('textbox')
  const fileInput = panel.locator('input[type=file]')
  await expect(fileInput).toHaveAttribute('accept', 'image/*')
  await fileInput.setInputFiles({ name: '分镜宫格图.png', mimeType: 'image/png', buffer: Buffer.from(referencePng, 'base64') })
  await expect(panel.getByRole('button', { name: '分镜宫格图.png', exact: true })).toBeVisible()
  await pasteImage(input)
  await expect(panel.getByRole('button', { name: 'pasted.png', exact: true })).toBeVisible()
  await input.fill('结合这张分镜宫格图对分镜视频节点全量做优化')
  await panel.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect.poll(() => state.aiRequests.length).toBe(1)
  expect(state.aiRequests[0]).toMatchObject({ chainKey: 'production.storyboard_to_video', runIntent: { mode: 'revise' },
    documentTarget: { docType: 'storyboard', episodeId: 'episode' }, parts: [
      { type: 'text', text: '结合这张分镜宫格图对分镜视频节点全量做优化' },
      { type: 'image', mediaObjectId: 'uploaded-image', alt: '分镜宫格图.png' },
      { type: 'image', mediaObjectId: 'uploaded-image', alt: 'pasted.png' },
    ] })
  await expect(input).toHaveValue('')
  expect(state.errors).toEqual([])
})

test('node prompt chat uploads and pastes images, previews them and retains failed submissions', async ({ page }) => {
  const state = await open(page, 'shot')
  await mockImageUpload(page)
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '优化提示词', exact: true }).click()
  const input = dialog.getByRole('textbox', { name: '给节点表单助手发消息' })
  const draftImage = dialog.getByRole('button', { name: 'pasted.png', exact: true }).and(dialog.locator('[data-slot=hover-card-trigger]'))
  await pasteImage(input)
  await expect(draftImage).toBeVisible()
  await draftImage.hover()
  const preview = page.locator('[data-slot=hover-card-content]')
  await expect(preview.getByRole('img')).toBeVisible()
  expect((await preview.boundingBox())!.width).toBeGreaterThan(250)
  await page.screenshot({ path: 'test-results/node-chat-image-preview.png' })
  await input.fill('参考图片优化光线')
  await page.route('**/api/chat/threads/node-thread/messages', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: '发送失败，请重试' } } }) : route.fallback())
  await dialog.getByRole('button', { name: '发送', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('发送失败')
  await expect(input).toHaveValue('参考图片优化光线')
  await expect(draftImage).toBeVisible()
  await page.unroute('**/api/chat/threads/node-thread/messages')
  await dialog.getByRole('button', { name: '发送', exact: true }).click()
  await expect.poll(() => state.aiRequests.length).toBe(1)
  expect(state.aiRequests[0]!.parts).toEqual([{ type: 'text', text: '参考图片优化光线' }, { type: 'image', mediaObjectId: 'uploaded-image', alt: 'pasted.png' }])
  await expect(input).toHaveValue('')
  expect(state.errors).toEqual([])
})

for (const mode of ['canvas-chat', 'shot'] as const) test(`${mode} document attachments parse, preview, retry and send without silently losing files`, async ({ page }) => {
  const state = await open(page, mode)
  if (mode === 'shot') await page.getByRole('button', { name: '优化提示词', exact: true }).click()
  const composer = mode === 'shot' ? page.getByRole('dialog').first() : page.locator('main')
  const fileInput = composer.locator('input[type=file]')
  const input = composer.getByRole('textbox', { name: mode === 'shot' ? '给节点表单助手发消息' : '智能体消息' })
  const send = composer.getByRole('button', { name: mode === 'shot' ? '发送' : '发送消息', exact: true })
  await expect(fileInput).toHaveAttribute('accept', /\.docx/)
  let uploads = 0, preparations = 0
  await page.route('**/api/media-objects', route => {
    uploads += 1
    return route.fulfill({ json: { item: {
      id: 'uploaded-document', accountId: 'account', kind: 'file', status: 'ready', bucket: 'test', storageKey: 'reference.docx',
      url: 'mina://media/uploaded-document', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', byteSize: 128, origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped', createdAt: now, updatedAt: now,
    } } })
  })
  let finishParsing: (() => void) | undefined
  const parsing = new Promise<void>(resolve => { finishParsing = resolve })
  const documentText = '保留窗外的灯笼。\n灯光从左侧进入。'
  await page.route('**/api/chat/threads/*/attachments/prepare', async route => {
    preparations += 1
    if (preparations === 1) {
      await parsing
      return route.fulfill({ status: 422, json: { error: { code: 'ATTACHMENT_PARSE_FAILED', message: '无法读取文件，请重试。' } } })
    }
    return route.fulfill({ json: { type: 'file', mediaObjectId: 'uploaded-document', name: 'reference.docx', extracted: { text: documentText } } })
  })
  await input.fill('根据附件优化')
  await fileInput.setInputFiles({ name: 'reference.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('fixture') })
  await expect(composer.getByText('正在提取文字…')).toBeVisible()
  await expect(send).toBeDisabled()
  await input.press(mode === 'shot' ? 'Control+Enter' : 'Enter')
  expect(state.aiRequests).toHaveLength(0)
  finishParsing!()
  await expect(composer.getByText('无法读取文件，请重试。')).toBeVisible()
  await expect(send).toBeDisabled()
  await composer.getByRole('button', { name: '重试解析' }).click()
  await expect(composer.getByText(`已提取 ${documentText.length} 字符`)).toBeVisible()
  expect(uploads).toBe(1)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await composer.getByRole('button', { name: '查看文字: reference.docx' }).click()
    const preview = page.getByRole('dialog', { name: 'reference.docx', exact: true })
    await expect(preview.getByText(documentText)).toBeVisible()
    expect(await preview.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: `test-results/${mode}-document-preview-${width}.png` })
    await page.keyboard.press('Escape')
  }
  await send.click()
  await expect.poll(() => state.aiRequests.length).toBe(1)
  expect(state.aiRequests[0]?.parts).toEqual([{ type: 'text', text: '根据附件优化' }, { type: 'file', mediaObjectId: 'uploaded-document', name: 'reference.docx' }])
  expect(state.errors).toEqual([])
})

test('long prompt conversations scroll and accepting a bound proposal updates both prose and prompt', async ({ page }) => {
  const state = await open(page, 'shot')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '优化提示词', exact: true }).click()
  const input = dialog.getByRole('textbox', { name: '给节点表单助手发消息' })
  const scroller = dialog.locator('[data-chat-scroll-viewport]')
  await expect(dialog.getByText('补充光影层次，保留当前模型与镜头节奏。')).toBeVisible()
  await expect(input).toBeInViewport()
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(500)
  await scroller.hover()
  await page.mouse.wheel(0, -1200)
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThan(await scroller.evaluate((el) => el.scrollHeight - el.clientHeight - 400))
  await expect(input).toBeInViewport()
  await dialog.getByRole('button', { name: '同时应用正文与提示词', exact: true }).click()
  await expect(page.getByTestId('prompt')).toHaveText(revisedPrompt)
  await expect(dialog.getByRole('textbox', { name: '提示词', exact: true })).toHaveValue(revisedPrompt)
  expect(state.document()?.content).toContain(revisedPrompt)
  await expect(dialog.getByText('正文与提示词已同步保存')).toBeVisible()
  await page.screenshot({ path: 'test-results/shot-assistant-desktop.png' })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: '优化提示词', exact: true })).toBeFocused()
  expect(state.errors).toEqual([])
})

test('short and narrow screens keep the conversation and input inside the dialog', async ({ page }) => {
  const { errors } = await open(page, 'shot')
  for (const size of [{ width: 1280, height: 600 }, { width: 768, height: 600 }, { width: 390, height: 700 }]) {
    await page.setViewportSize(size)
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: '优化提示词', exact: true }).click()
    const input = dialog.getByRole('textbox', { name: '给节点表单助手发消息' })
    await expect(input).toBeInViewport()
    const rect = (await dialog.boundingBox())!
    expect(rect.y).toBeGreaterThanOrEqual(0)
    expect(rect.y + rect.height).toBeLessThanOrEqual(size.height)
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await expect(dialog.getByRole('button', { name: '发送', exact: true })).toBeInViewport()
    if (size.width < 1024) {
      await page.screenshot({ path: `test-results/shot-assistant-${size.width}.png` })
      await dialog.getByRole('button', { name: '返回镜头编辑' }).click()
    } else await page.keyboard.press('Escape')
    await expect(dialog.getByRole('button', { name: '优化提示词', exact: true })).toBeInViewport()
  }
  expect(errors).toEqual([])
})

test('a failed joint save leaves both sides unchanged and retry commits them once', async ({ page }) => {
  const state = await open(page, 'shot')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '优化提示词', exact: true }).click()
  let attempts = 0
  await page.route('**/api/story-documents/storyboard-doc', route => {
    if (route.request().method() !== 'PUT') return route.fallback()
    attempts += 1
    return attempts === 1 ? route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: '联合保存失败' } } }) : route.fallback()
  })
  const apply = dialog.getByRole('button', { name: '同时应用正文与提示词', exact: true })
  await apply.click()
  await expect(dialog.getByRole('alert')).toContainText('联合保存失败')
  expect(state.document()?.version).toBe(1)
  await expect(page.getByTestId('prompt')).not.toHaveText(revisedPrompt)
  await expect(dialog.getByText('正文与提示词已同步保存')).toHaveCount(0)
  await apply.click()
  await expect(dialog.getByText('正文与提示词已同步保存')).toBeVisible()
  expect(attempts).toBe(2)
  expect(state.document()?.version).toBe(2)
  expect(state.document()?.content).toContain(revisedPrompt)
  await expect(page.getByTestId('prompt')).toHaveText(revisedPrompt)
  expect(state.errors).toEqual([])
})

test('a stale storyboard proposal is refused without changing the node', async ({ page }) => {
  const state = await open(page, 'shot', { document: { ...storyboard, version: 2 } })
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '优化提示词', exact: true }).click()
  await dialog.getByRole('button', { name: '同时应用正文与提示词', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('分镜或节点已变化')
  await expect(page.getByTestId('prompt')).not.toHaveText(revisedPrompt)
  expect(state.document()?.content).toBe(storyboard.content)
  expect(state.document()?.version).toBe(2)
  expect(state.errors).toEqual([])
})

test('legacy prompt-only suggestions cannot bypass a bound shot revision', async ({ page }) => {
  const legacy = structuredClone(messages)
  for (const message of legacy) for (const part of message.parts) if (part.type === 'node_form_proposal') delete part.storyboardRevision
  const state = await open(page, 'shot', { nodeActivity: legacy })
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '优化提示词', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '全部接受', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: '接受', exact: true })).toBeDisabled()
  expect(state.document()?.version).toBe(1)
  await expect(page.getByTestId('prompt')).not.toHaveText(revisedPrompt)
  expect(state.errors).toEqual([])
})

test('an independent video node still accepts a prompt-only suggestion', async ({ page }) => {
  const legacy = structuredClone(messages)
  for (const message of legacy) for (const part of message.parts) if (part.type === 'node_form_proposal') delete part.storyboardRevision
  const state = await open(page, 'shot&unbound=1', { nodeActivity: legacy })
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '优化提示词', exact: true }).click()
  await dialog.getByRole('button', { name: '全部接受', exact: true }).click()
  await expect(page.getByTestId('prompt')).toHaveText(revisedPrompt)
  expect(state.document()?.content).toBe(storyboard.content)
  expect(state.document()?.version).toBe(1)
  expect(state.errors).toEqual([])
})

test('shot editing uses the available height and opening the source preserves independent scrolling', async ({ page }) => {
  const { errors } = await open(page, 'shot', { longSource: true })
  const dialog = page.getByRole('dialog')
  const prompt = dialog.getByRole('textbox', { name: '提示词', exact: true })
  const toggle = dialog.getByRole('button', { name: '分镜原文', exact: true })
  await prompt.fill('长镜头提示词：人物缓慢转身，镜头平稳推进，保留场景细节。\n'.repeat(100))
  await dialog.getByRole('button', { name: '优化提示词', exact: true }).click()

  for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 600 }]) {
    await page.setViewportSize(size)
    await expect(toggle).toBeInViewport()
    const collapsedPromptHeight = (await prompt.boundingBox())!.height
    const editor = dialog.locator('.mina-wc-composer-card').locator('..')
    const editorBottom = await editor.evaluate(el => el.getBoundingClientRect().bottom)
    const toggleBottom = await toggle.evaluate(el => el.getBoundingClientRect().bottom)
    // The source is collapsed; it must not leave a reserved blank region.
    expect(editorBottom - toggleBottom).toBeLessThan(24)
    expect(collapsedPromptHeight).toBeGreaterThan(size.height * 0.4)
    await prompt.evaluate(el => { el.scrollTop = 120 })

    await toggle.click()
    const source = dialog.getByRole('region', { name: '分镜原文', exact: true })
    await expect(source).toBeInViewport()
    await expect.poll(() => source.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100)
    expect((await prompt.boundingBox())!.height).toBeLessThan(collapsedPromptHeight - 100)
    await expect(dialog.getByRole('textbox', { name: '给节点表单助手发消息' })).toBeInViewport()
    await expect.poll(() => prompt.evaluate(el => el.scrollTop)).toBe(120)
    const dialogTop = (await dialog.boundingBox())!.y
    await source.hover()
    await page.mouse.wheel(0, 350)
    await expect.poll(() => source.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    expect((await dialog.boundingBox())!.y).toBe(dialogTop)
    expect(await editor.evaluate(el => el.scrollTop)).toBe(0)
    await page.screenshot({ path: `test-results/shot-source-expanded-${size.height}.png` })

    await toggle.click()
    await expect(source).toHaveCount(0)
    await expect.poll(async () => (await prompt.boundingBox())!.height).toBeCloseTo(collapsedPromptHeight, 0)
    await page.screenshot({ path: `test-results/shot-editor-filled-${size.height}.png` })
  }
  await page.keyboard.press('Escape')
  // The regular, compact form still sizes to its content after leaving the split view.
  await expect.poll(async () => (await prompt.boundingBox())!.height).toBeLessThanOrEqual(220)
  expect(errors).toEqual([])
})

test('a completed reference set cannot start another workflow run', async ({ page }) => {
  const { errors, writes } = await open(page, 'assets-canvas')
  const action = page.getByRole('button', { name: '参考图已齐', exact: true })
  await expect(action).toBeVisible()
  await expect(action).toBeDisabled()
  await action.dispatchEvent('click')
  await expect(page.getByTestId('destination')).toHaveText('')
  expect(writes).toEqual([])
  expect(errors).toEqual([])
})

test('missing references explicitly request a plan for only the missing state', async ({ page }) => {
  const missing = structuredClone(asset)
  missing.asset.images = []
  const { errors } = await open(page, 'asset-library', { assets: [missing] })
  const plan = page.getByRole('button', { name: '规划缺失参考图', exact: true })
  await plan.hover()
  await expect(page.getByRole('tooltip')).toContainText('计划完成后，可在画布中开始生成')
  await plan.click()
  await expect(page.getByTestId('destination')).toHaveText('var_casual#identity_anchor')
  expect(errors).toEqual([])
})

test('existing references needing review open the asset review instead of generating again', async ({ page }) => {
  const outdated = structuredClone(asset)
  outdated.asset.images[0]!.profile = { sourceRevision: 'outdated', tags: [] }
  const { errors, writes } = await open(page, 'assets-canvas', { assets: [outdated] })
  const review = page.getByRole('button', { name: '检查资产与参考图', exact: true }).first()
  await expect(review).toBeVisible()
  await expect(page.getByRole('button', { name: '检查并补齐参考图', exact: true })).toHaveCount(0)
  await review.click()
  await expect(page.getByTestId('destination')).toHaveText('review-assets')
  expect(writes).toEqual([])
  expect(errors).toEqual([])
})

test('canvas composer wraps its contents without an empty strip below', async ({ page }) => {
  const { errors } = await open(page, 'canvas-chat')
  const input = page.getByRole('textbox', { name: '智能体消息', exact: true })
  const composer = page.locator('section').filter({ has: input }).last()
  // The composer wrapper adds only its 12px padding below the actual form.
  const wrapper = composer.locator('..')
  const gap = await wrapper.evaluate(element => {
    const child = element.firstElementChild!
    return element.getBoundingClientRect().bottom - child.getBoundingClientRect().bottom
  })
  expect(gap).toBeLessThanOrEqual(13)
  expect(errors).toEqual([])
})

test('assets need review even when all references exist; confirmation survives reload and expires on change', async ({ page }) => {
  const { errors } = await open(page, 'assets')
  await expect(page.getByText('参考图已齐，请检查后确认资产完成')).toBeVisible()
  await page.getByRole('button', { name: '下一步：制作分镜表' }).click()
  await expect(page.getByTestId('destination')).toHaveText('storyboard')
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('本集资产已确认，可以制作分镜表')).toBeVisible()
  await page.route('**/api/episodes/episode/assets', route => route.fulfill({ json: { items: [{ ...asset, asset: { ...asset.asset, updatedAt: '2026-09-09T01:00:00.000Z' } }] } }))
  await page.reload()
  await expect(page.getByText('资产有更新，请重新检查并确认')).toBeVisible()
  await page.screenshot({ path: 'test-results/assets-review.png' })
  expect(errors).toEqual([])
})

test('one next button asks before continuing with missing assets and preserves the confirmed choice', async ({ page }) => {
  const incomplete = { ...asset, asset: { ...asset.asset, images: [] } }
  const { errors, writes } = await open(page, 'assets&busy=1', { assets: [incomplete], document: null })
  const guide = page.getByTestId('assets-guide')
  const next = guide.getByRole('button', { name: '下一步：制作分镜表', exact: true })
  await expect(next).toHaveCount(1)
  await expect(next).toBeEnabled()
  await expect(guide.getByRole('button', { name: '强制确认资产并继续' })).toHaveCount(0)
  await expect(guide.getByRole('button', { name: '暂不确认，先去分镜表看看' })).toHaveCount(0)
  await expect(guide).toContainText('就绪 0/1')
  await next.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('资产没全部补齐，是否直接进入下一步？')
  await expect(page.getByTestId('destination')).toHaveText('')
  expect(await page.evaluate(() => localStorage.getItem('mina.series-studio.asset-reviews'))).toBeNull()
  await dialog.getByRole('button', { name: '返回检查' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(next).toBeFocused()
  await expect(page.getByTestId('destination')).toHaveText('')
  await next.click()
  await page.setViewportSize({ width: 390, height: 740 })
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/assets-incomplete-confirm-mobile.png' })
  await dialog.getByRole('button', { name: '直接进入下一步' }).click()
  await expect(page.getByTestId('destination')).toHaveText('storyboard')
  expect(writes).toHaveLength(0)
  await page.reload()
  await expect(guide.getByText('已强制确认，可继续制作')).toBeVisible()
  await expect(guide).toContainText('就绪 0/1')
  await expect(guide.getByRole('button', { name: '下一步：制作分镜表', exact: true })).toBeEnabled()
  await page.setViewportSize({ width: 390, height: 740 })
  expect(await guide.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/assets-force-confirm-mobile.png' })

  await page.goto(`${harness}?mode=storyboard`)
  await expect(page.getByRole('button', { name: '生成分镜表', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '生成分镜表', exact: true }).click()
  await expect.poll(() => writes.filter(path => path.endsWith('/messages')).length).toBe(1)

  await page.route('**/api/episodes/episode/assets', route => route.fulfill({ json: { items: [asset] } }))
  await page.goto(`${harness}?mode=assets`)
  await expect(guide.getByText('已强制确认，可继续制作')).toBeVisible()
  await expect(guide).toContainText('就绪 1/1')
  await guide.getByRole('button', { name: '撤销强制确认' }).click()
  await expect(guide.getByText('参考图已齐，请检查后确认资产完成')).toBeVisible()
  await guide.getByRole('button', { name: '下一步：制作分镜表' }).click()
  await page.reload()
  await expect(guide.getByText('本集资产已确认，可以制作分镜表')).toBeVisible()
  expect(errors).toEqual([])
})

test('confirming the missing-assets dialog supports empty episodes, stays scoped and can be revoked', async ({ page }) => {
  const { errors, writes } = await open(page, 'assets-canvas&emptyCanvas=1', { assets: [] })
  const guide = page.getByTestId('assets-guide')
  await guide.getByRole('button', { name: '下一步：制作分镜表' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '直接进入下一步' }).click()
  await expect(page.getByTestId('destination')).toHaveText('storyboard')
  await page.getByRole('button', { name: '切换集数' }).click()
  await expect(guide.getByRole('button', { name: '下一步：制作分镜表' })).toBeEnabled()
  await expect(guide.getByRole('button', { name: '撤销强制确认' })).toHaveCount(0)
  await page.getByRole('button', { name: '切换集数' }).click()
  await guide.getByRole('button', { name: '撤销强制确认' }).click()
  await page.reload()
  await expect(guide.getByRole('button', { name: '下一步：制作分镜表' })).toBeEnabled()
  await page.route('**/api/episodes/episode/assets', route => route.fulfill({ status: 503, json: { error: { message: 'Loading failed' } } }))
  await page.reload()
  await expect(guide.getByRole('alert')).toBeVisible()
  await expect(guide.getByRole('button', { name: '下一步：制作分镜表' })).toBeDisabled()
  expect(writes).toHaveLength(0)
  expect(errors).toEqual([])
})

test('a planned classroom view is suggested on its state and generates only that view', async ({ page }) => {
  const classroom = structuredClone(asset)
  classroom.asset.assetType = 'scene'
  classroom.asset.name = '高三教室'
  classroom.asset.refKey = 'scene_classroom'
  classroom.asset.variants[0]!.title = '课堂'
  classroom.asset.variants[0]!.productionContext = {
    population: { mode: 'extras', description: '学生按座位就坐' },
    references: [{ renderKey: 'blackboard', title: '黑板正面', description: '保留同班学生，面向黑板讲台。' }],
  }
  classroom.asset.images[0]!.profile = { renderKey: 'space_anchor', population: { mode: 'extras' }, tags: [] }
  const state = await open(page, 'asset-library', { assets: [classroom] })
  await page.route('**/api/projects/project/story-assets', route => route.fulfill({ json: { items: [classroom.asset] } }))
  await page.reload()
  // A planned extra view is a suggestion on its state, not a readiness gap in the rail.
  await expect(page.getByText('高三教室 · 课堂 · 黑板正面', { exact: true })).toHaveCount(0)
  await page.locator('article').getByRole('button', { name: /^查看 / }).first().click()
  await expect(page.getByRole('heading', { name: '建议补充', exact: true })).toBeVisible()
  await expect(page.getByText('保留同班学生，面向黑板讲台。', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '生成「黑板正面」', exact: true }).click()
  await expect(page.getByTestId('destination')).toHaveText('var_casual#blackboard')
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await page.locator('aside').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/classroom-reference-views.png' })
  expect(state.errors).toEqual([])
  expect(state.aiRequests).toEqual([])
})

test('empty assets explain the sequence and offer the same next-step entry', async ({ page }) => {
  await open(page, 'assets', { assets: [] })
  await expect(page.getByRole('list', { name: '推荐制作流程' })).toBeVisible()
  await expect(page.getByRole('button', { name: '下一步：制作分镜表' })).toBeEnabled()
  await page.getByRole('button', { name: '从本集剧本抽取资产' }).click()
  await expect(page.getByTestId('destination')).toHaveText('extract')
  await page.screenshot({ path: 'test-results/assets-empty.png' })
})

test('collapsing the asset guide frees the canvas and keeps live progress without reopening', async ({ page }) => {
  const { errors, writes } = await open(page, 'assets-canvas', { assets: [{ ...asset, asset: { ...asset.asset, images: [] } }] })
  const guide = page.getByTestId('assets-guide')
  await expect(guide.getByText('还有 1 个资产需要完善状态或参考图')).toBeVisible()
  await page.screenshot({ path: 'test-results/assets-guide-expanded.png' })
  await guide.getByRole('button', { name: '收起指引' }).click()
  await expect(guide.getByRole('status')).toHaveText('资产就绪 0/1')
  await expect(guide.getByRole('button', { name: '展开指引' })).toHaveAttribute('aria-expanded', 'false')
  expect((await guide.boundingBox())!.height).toBeLessThanOrEqual(44)
  await page.getByTestId('canvas-target').click()
  await expect(page.getByTestId('destination')).toHaveText('canvas')
  await page.screenshot({ path: 'test-results/assets-guide-collapsed.png' })

  await page.route('**/api/episodes/episode/assets', route => route.fulfill({ json: { items: [asset] } }))
  await page.getByRole('button', { name: '刷新资产状态' }).click()
  await expect(guide.getByRole('status')).toHaveText('参考图已齐，待确认')
  await page.getByRole('button', { name: '切换空画布' }).click()
  await expect(guide.getByRole('button', { name: '展开指引' })).toBeVisible()
  await page.reload()
  await expect(guide.getByRole('status')).toHaveText('参考图已齐，待确认')
  await expect(guide.getByRole('button', { name: '展开指引' })).toBeVisible()
  expect(writes).toHaveLength(0)

  await guide.getByRole('button', { name: '展开指引' }).click()
  await guide.getByRole('button', { name: '下一步：制作分镜表' }).click()
  await guide.getByRole('button', { name: '收起指引' }).click()
  await expect(guide.getByRole('status')).toHaveText('已确认，可制作分镜表')
  await page.route('**/api/episodes/episode/assets', route => route.fulfill({ json: { items: [{ ...asset, asset: { ...asset.asset, updatedAt: '2026-09-09T01:00:00.000Z' } }] } }))
  await page.getByRole('button', { name: '刷新资产状态' }).click()
  await expect(guide.getByRole('status')).toHaveText('资产已更新，待检查')
  await expect(guide.getByRole('button', { name: '展开指引' })).toBeVisible()

  await page.getByRole('button', { name: '切换集数' }).click()
  await expect(guide.getByRole('button', { name: '收起指引' })).toBeVisible()
  await page.getByRole('button', { name: '切换集数' }).click()
  await expect(guide.getByRole('button', { name: '展开指引' })).toBeVisible()
  expect(errors).toEqual([])
})

test('the empty canvas guide docks when collapsed and remains keyboard accessible on narrow screens', async ({ page }) => {
  const { errors } = await open(page, 'assets-canvas&emptyCanvas=1', { assets: [] })
  const guide = page.getByTestId('assets-guide')
  await expect(guide.getByRole('list', { name: '推荐制作流程' })).toBeVisible()
  await guide.getByRole('button', { name: '收起指引' }).focus()
  await page.keyboard.press('Enter')
  const expand = guide.getByRole('button', { name: '展开指引' })
  await expect(expand).toBeFocused()
  expect((await guide.boundingBox())!.y).toBeLessThan(160)
  await expect(guide.getByRole('status')).toHaveText('待抽取资产')
  await page.setViewportSize({ width: 390, height: 700 })
  await expect(expand).toBeInViewport()
  expect(await guide.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.keyboard.press('Space')
  const collapse = guide.getByRole('button', { name: '收起指引' })
  await expect(collapse).toBeFocused()
  await expect(collapse).toHaveAttribute('aria-expanded', 'true')
  await expect(collapse).toBeInViewport()
  await page.screenshot({ path: 'test-results/assets-guide-narrow.png' })
  await page.reload()
  await expect(guide.getByRole('button', { name: '收起指引' })).toBeVisible()
  expect(errors).toEqual([])
})

test('empty storyboard recommends assets first and a bypass needs an explicit choice', async ({ page }) => {
  const { writes, errors } = await open(page, 'storyboard', { assets: [], document: null })
  await expect(page.getByRole('button', { name: '生成分镜表', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '暂不确认资产，仍要生成分镜表' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('角色造型、场景和道具可能缺少统一依据')
  await page.getByRole('button', { name: '返回检查' }).click()
  expect(writes).toHaveLength(0)
  await page.getByRole('button', { name: '暂不确认资产，仍要生成分镜表' }).click()
  await page.getByRole('button', { name: '了解，仍要继续' }).click()
  await expect.poll(() => writes.filter(path => path.endsWith('/messages')).length).toBe(1)
  expect(errors).toEqual([])
})

test('planned shots still require explicit storyboard confirmation, without replanning', async ({ page }) => {
  const { writes, errors } = await open(page, 'storyboard')
  await page.getByRole('button', { name: '确认分镜表，进入视频制作' }).click()
  await expect(page.getByTestId('destination')).toHaveText('videos')
  expect(writes).toEqual(['/api/story-documents/storyboard-doc/finalize'])
  await expect(page.getByText('当前分镜表已确认')).toBeVisible()
  expect(errors).toEqual([])
})

test('continuing to video with no shot set up asks for the whole storyboard as an explicit action', async ({ page }) => {
  const state = await open(page, 'storyboard&unbound=1')
  await page.route(url => url.pathname.endsWith('/agent/compile-preflight'), route => route.fulfill({
    json: { estimatedModelCalls: 1, shotCount: 1, staleAfterRun: 0, imagelessAssets: [] } }))
  await page.getByRole('button', { name: '确认分镜表，进入视频制作' }).click()
  await expect.poll(() => state.aiRequests.length).toBe(1)
  // The scope travels with the action; the sentence is only what the conversation shows.
  expect(state.aiRequests[0]).toMatchObject({ chainKey: 'production.storyboard_to_video',
    documentTarget: { docType: 'storyboard', episodeId: 'episode' }, runIntent: { mode: 'compile_episode_videos' } })
  expect(state.errors).toEqual([])
})

test('confirming assets enables storyboard generation on the next stage', async ({ page }) => {
  const { writes } = await open(page, 'assets', { document: null })
  await page.getByRole('button', { name: '下一步：制作分镜表' }).click()
  await page.goto(`${harness}?mode=storyboard`)
  await expect(page.getByText('资产已确认，开始安排本集镜头')).toBeVisible()
  await page.getByRole('button', { name: '生成分镜表', exact: true }).click()
  await expect.poll(() => writes.filter(path => path.endsWith('/messages')).length).toBe(1)
})

test('unsaved storyboard edits prevent confirming a previous version', async ({ page }) => {
  const { errors, writes } = await open(page, 'storyboard', { document: { ...storyboard, finalizedVersion: 1 } })
  await page.getByRole('button', { name: '文本', exact: true }).click()
  const editor = page.locator('[contenteditable=true]').first()
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' add a close-up')
  await expect(page.getByText('还有未保存的修改，请先保存分镜表')).toBeVisible()
  await expect(page.getByRole('button', { name: '进入视频制作', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '表格', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '重新生成分镜表', exact: true })).toBeDisabled()
  expect(writes).toHaveLength(0)
  expect(errors).toEqual([])
})

test('a storyboard cleared and saved in the text editor can be generated again', async ({ page }) => {
  const state = await open(page, 'storyboard')
  await page.getByRole('button', { name: '文本', exact: true }).click()
  const editor = page.locator('[contenteditable=true]').first()
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Backspace')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => state.document()?.content.trim()).toBe('')
  const generate = page.getByRole('button', { name: '生成分镜表', exact: true })
  await expect(generate).toBeEnabled()
  await generate.click()
  await expect.poll(() => state.aiRequests.length).toBe(1)
  expect(state.aiRequests[0]).toMatchObject({ runIntent: { mode: 'generate' }, documentTarget: { docType: 'storyboard', episodeId: 'episode' } })
  expect(state.aiRequests[0]?.documentTarget.selection).toBeUndefined()
  await expect(page.getByRole('button', { name: '清理旧节点', exact: true })).toHaveCount(0)
  expect(state.errors).toEqual([])
})

test('a damaged storyboard offers whole-document repair and prevents planning or orphan cleanup', async ({ page }) => {
  const state = await open(page, 'storyboard', { document: { ...storyboard, content: storyboard.content.replace('#shot 1', '#shot one') } })
  await expect(page.getByRole('button', { name: '确认分镜表，进入视频制作', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '清理旧节点', exact: true })).toHaveCount(0)
  const repair = page.getByRole('button', { name: 'AI 修复分镜格式', exact: true })
  await expect(repair).toBeEnabled()
  await repair.click()
  await expect.poll(() => state.aiRequests.length).toBe(1)
  expect(state.aiRequests[0]).toMatchObject({ runIntent: { mode: 'revise' }, documentTarget: { docType: 'storyboard', episodeId: 'episode' } })
  expect(state.aiRequests[0]?.runIntent.targetIds).toBeUndefined()
  expect(state.aiRequests[0]?.documentTarget.selection).toBeUndefined()
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/storyboard-recovery-mobile.png' })
  expect(state.errors).toEqual([])
})

test('an in-progress storyboard cannot be confirmed or bypassed while it is changing', async ({ page }) => {
  await open(page, 'storyboard', { writing: true })
  await expect(page.getByRole('button', { name: '分镜表正在生成，请稍候再检查确认' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '暂不确认，先准备视频镜头' })).toBeDisabled()
})

test('video task preparation has its own status and never claims the confirmed storyboard is generating', async ({ page }) => {
  const { errors } = await open(page, 'storyboard', { document: { ...storyboard, finalizedVersion: 1 }, activity: [{
    ...messages[1]!, id: 'preparing', threadId: 'episode-thread', status: 'streaming', parts: [{ type: 'text', text: 'Preparing' }],
    runTimeline: { messageId: 'preparing', threadId: 'episode-thread', runId: 'run-video', updatedAt: now,
      steps: [{ kind: 'chain', state: 'running', data: { chainKey: 'production.storyboard_to_video' }, eventSequence: 1, sequence: 1, stepId: 'chain', startedAt: now }] },
  }] })
  await expect(page.getByRole('button', { name: '正在准备视频任务…' })).toBeDisabled()
  await expect(page.getByText('分镜表正在生成，请稍候再检查确认')).toHaveCount(0)
  await expect(page.getByText('正在根据分镜表整理各镜头的提示词和参考素材。准备完成后，到「分镜视频」开始生成视频。')).toBeVisible()
  await expect(page.getByText('视频状态', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/storyboard-preparing-video-tasks.png' })
  expect(errors).toEqual([])
})

test('an unidentified new chat request uses neutral progress copy', async ({ page }) => {
  await open(page, 'storyboard', { document: { ...storyboard, finalizedVersion: 1 }, activity: [{
    ...messages[0]!, role: 'assistant', status: 'streaming', threadId: 'episode-thread', parts: [{ type: 'text', text: 'Working' }],
  }] })
  await expect(page.getByRole('button', { name: '正在处理当前请求…' })).toBeDisabled()
  await expect(page.getByText('分镜表正在生成，请稍候再检查确认')).toHaveCount(0)
})

test('failed confirmation stays on the storyboard with a retryable error', async ({ page }) => {
  const { writes } = await open(page, 'storyboard', { finalizeFails: true })
  await page.getByRole('button', { name: '确认分镜表，进入视频制作' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByTestId('destination')).toBeEmpty()
  expect(writes).toHaveLength(1)
})

test('an edited storyboard returns video generation to the review step, with an explicit bypass', async ({ page }) => {
  await open(page, 'cut', { document: { ...storyboard, finalizedVersion: 1, version: 2, updatedAt: now } })
  await expect(page.getByRole('button', { name: /运行本组/ })).toBeDisabled()
  await page.getByRole('button', { name: '仍按当前镜头生成视频' }).click()
  await page.getByRole('button', { name: '了解，仍要继续' }).click()
  await expect(page.getByTestId('destination')).toHaveText('run-videos')
})


test('deleted episode usages can be repaired per scene without regenerating existing images', async ({ page }) => {
  const item = structuredClone(asset)
  const base = item.asset.variants[0]!
  base.title = '高中时期'
  item.asset.variants.push({ ...base, id: 'officer', refKey: 'var_officer', stateKey: 'officer', title: '工作时期', isDefault: false })
  item.asset.images[0]!.profile = { sourceRevision: 'old', description: '正面全身', tags: [] }
  item.asset.images.push({ ...item.asset.images[0]!, id: 'officer-image', refKey: 'img_officer', variantId: 'officer', profile: { tags: [] } })
  item.usages = [{ variantId: 'deleted-school', segmentKey: '1-2' }, { variantId: 'deleted-officer', segmentKey: '1-1' }]
  const state = await open(page, 'asset-library', { assets: [item] })
  const saved: unknown[] = []
  const imageUpdates: Record<string, any>[] = []
  await page.route('**/api/story-assets/*/images/*', route => {
    const input = route.request().postDataJSON()
    imageUpdates.push(input)
    const image = item.asset.images[0]!
    image.profile = { ...image.profile, ...input.profile, ...(input.confirmCurrentReference
      ? { sourceRevision: assetReferenceRevision(item.asset, base, 'identity_anchor') } : {}), tags: [] }
    image.updatedAt = new Date().toISOString()
    return route.fulfill({ json: { item: item.asset } })
  })
  await page.route('**/api/projects/project/story-assets', route => route.fulfill({ json: { items: [item.asset] } }))
  await page.route('**/api/episodes/episode/assets/*/usages', route => {
    item.usages = route.request().postDataJSON().usages
    saved.push(item.usages)
    return route.fulfill({ json: { success: true } })
  })
  await page.reload()
  await expect(page.getByText(/使用的状态已删除/)).toHaveCount(2)
  await expect(page.getByRole('button', { name: '规划缺失参考图', exact: true })).toHaveCount(0)
  await page.locator('article').getByRole('button', { name: /^查看 / }).first().click()
  const selectors = page.getByRole('combobox', { name: '本集使用的状态', exact: true })
  await selectors.nth(0).click()
  await page.getByRole('option', { name: '高中时期', exact: true }).click()
  await expect(page.getByRole('button', { name: '保存本集使用状态' })).toBeDisabled()
  await selectors.nth(1).click()
  await page.getByRole('option', { name: '工作时期', exact: true }).click()
  await page.getByRole('button', { name: '保存本集使用状态' }).click()
  await expect.poll(() => saved.length).toBe(1)
  expect(item.usages).toEqual([{ variantId: base.id, segmentKey: '1-2' }, { variantId: 'officer', segmentKey: '1-1' }])
  await expect(page.getByText(/已有图片，需要确认是否适用/)).toBeVisible()
  await expect(page.getByRole('button', { name: '确认此图仍符合当前状态' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '图片说明', exact: true })).toHaveValue('正面全身')
  await page.getByRole('textbox', { name: '图片说明', exact: true }).fill('正面全身，站姿')
  await page.getByRole('button', { name: '确认此图仍符合当前状态' }).click()
  await expect.poll(() => imageUpdates.length).toBe(1)
  expect(imageUpdates[0]).toMatchObject({ confirmCurrentReference: true, profile: { description: '正面全身，站姿' } })
  await expect(page.getByText(/已有图片，需要确认是否适用/)).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: '图片说明', exact: true })).toHaveValue('正面全身，站姿')
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await page.locator('aside').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/asset-state-repair-mobile.png' })
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

test('reference views share one state gallery and state deletion names its full scope', async ({ page }) => {
  const item = structuredClone(asset)
  const base = item.asset.variants[0]!
  base.productionContext = { references: [{ renderKey: 'side', title: '侧面参考图', description: '左侧全身' }] }
  item.asset.images.push({ ...item.asset.images[0]!, id: 'side-image', refKey: 'img_side', isPrimary: false,
    profile: { renderKey: 'side', description: '左侧全身', tags: [] } })
  item.asset.variants.push({ ...base, id: 'rain', refKey: 'var_rain', stateKey: 'rain', title: '雨夜', isDefault: false, productionContext: {} })
  item.asset.images.push({ ...item.asset.images[0]!, id: 'rain-image', refKey: 'img_rain', variantId: 'rain' })
  const state = await open(page, 'asset-library', { assets: [item] })
  await page.route('**/api/projects/project/story-assets', route => route.fulfill({ json: { items: [item.asset] } }))
  await page.reload()
  await page.locator('article').getByRole('button', { name: /^查看 / }).first().click()
  await expect(page.getByRole('heading', { name: '状态（2）', exact: true })).toBeVisible()
  // One place decides the episode's states: without usage records the default state is used, and says so.
  await expect(page.getByText('还没有登记，本集使用默认状态「现代装」。', { exact: true })).toBeVisible()
  await expect(page.getByText('本集默认状态', { exact: true })).toHaveCount(0)
  // Every view of a state is one gallery; views are never a separate choice.
  await expect(page.getByRole('heading', { name: '图片（2）', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '侧面参考图', exact: true })).toHaveCount(0)
  // AI picks images from their descriptions, so an undescribed image asks for one.
  await expect(page.getByText('未写说明', { exact: true })).toHaveCount(1)
  const missingDescription = page.getByText('还没有说明。', { exact: false })
  await expect(missingDescription).toBeVisible()
  await page.getByRole('button', { name: / · 2$/ }).click()
  await expect(missingDescription).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: '图片说明', exact: true })).toHaveValue('左侧全身')
  await page.screenshot({ path: 'test-results/asset-state-gallery-desktop.png' })
  await page.getByRole('button', { name: '状态操作', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: '删除状态', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '雨夜', exact: true }).click()
  await page.getByRole('button', { name: '状态操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '删除状态', exact: true }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('删除状态「雨夜」将同时移除该状态的 1 张图片绑定')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  expect(item.asset.variants).toHaveLength(2)
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

const openUsageEditor = async (page: Page) => {
  await page.locator('article').getByRole('button', { name: /^查看 / }).first().click()
  return page.getByRole('region', { name: '本集使用的状态', exact: true })
}
const chooseUsageScope = async (page: Page, row: ReturnType<Page['getByRole']>, name: string) => {
  await row.getByRole('combobox', { name: '使用范围', exact: true }).click()
  await page.getByRole('option', { name, exact: true }).click()
}

test('manual episode usages save scenes, stable shots and episode-wide states and survive reload', async ({ page }) => {
  const item = structuredClone(asset)
  const state = await open(page, 'asset-library', { assets: [item] })
  const saved: unknown[] = []
  await page.route('**/api/episodes/episode/assets/*/usages', route => {
    item.usages = route.request().postDataJSON().usages
    saved.push(item.usages)
    return route.fulfill({ json: { success: true } })
  })
  const editor = await openUsageEditor(page)
  const save = editor.getByRole('button', { name: '保存本集使用状态' })
  const add = editor.getByRole('button', { name: '添加使用状态' })
  await add.click()
  const first = editor.getByRole('group', { name: '使用记录 1', exact: true })
  await chooseUsageScope(page, first, '指定场次')
  await expect(save).toBeDisabled()
  await first.getByRole('combobox', { name: '场次', exact: true }).fill('  教室·夜 / 回忆  ')
  await add.click()
  const second = editor.getByRole('group', { name: '使用记录 2', exact: true })
  await chooseUsageScope(page, second, '指定镜头')
  await expect(save).toBeDisabled()
  await second.getByRole('combobox', { name: '镜头', exact: true }).click()
  await page.getByRole('option', { name: /^第 1 镜/ }).click()
  await expect(second).not.toContainText('sh_a1b2')
  await add.click()
  await expect(editor.getByRole('group', { name: '使用记录 3', exact: true })).toContainText('本集通用')
  await save.click()
  await expect.poll(() => saved.length).toBe(1)
  expect(item.usages).toEqual([
    { variantId: 'variant', segmentKey: '教室·夜 / 回忆' },
    { variantId: 'variant', shotId: 'sh_a1b2' },
    { variantId: 'variant' },
  ])
  await page.reload()
  const restored = await openUsageEditor(page)
  await expect(restored.getByRole('combobox', { name: '场次', exact: true })).toHaveValue('教室·夜 / 回忆')
  await expect(restored.getByRole('combobox', { name: '镜头', exact: true })).toContainText('第 1 镜')
  await expect(restored.getByRole('button', { name: '保存本集使用状态' })).toBeDisabled()
  await page.setViewportSize({ width: 390, height: 800 })
  expect(await restored.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await restored.getByRole('group', { name: '使用记录 1', exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'test-results/asset-usage-scopes-mobile.png' })
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

test('editing usage scope clears old targets while preserving untouched AI records and handles duplicates', async ({ page }) => {
  const item = structuredClone(asset)
  item.usages = [
    { variantId: 'variant', segmentKey: '1-1', evidence: { excerpt: '原场次的动作。' }, renderKeys: ['identity_anchor'] },
    { variantId: 'variant', segmentKey: '1-2', shotId: 'sh_a1b2', evidence: { excerpt: '当前镜头的动作。' }, renderKeys: ['side'] },
  ]
  const state = await open(page, 'asset-library', { assets: [item] })
  const saved: unknown[] = []
  let failSave = true
  await page.route('**/api/episodes/episode/assets/*/usages', route => {
    if (failSave) return route.fulfill({ status: 503, json: { error: { message: '保存失败，请重试' } } })
    item.usages = route.request().postDataJSON().usages
    saved.push(item.usages)
    return route.fulfill({ json: { success: true } })
  })
  const editor = await openUsageEditor(page)
  const save = editor.getByRole('button', { name: '保存本集使用状态' })
  const first = editor.getByRole('group', { name: '使用记录 1', exact: true })
  const second = editor.getByRole('group', { name: '使用记录 2', exact: true })
  await expect(first.getByRole('combobox', { name: '场次', exact: true })).toHaveValue('1-1')
  await expect(editor.locator('datalist option')).toHaveCount(2)
  await expect(second.getByRole('combobox', { name: '使用范围', exact: true })).toContainText('指定镜头')
  await first.getByRole('combobox', { name: '场次', exact: true }).fill('1-3')
  await expect(first).not.toContainText('原场次的动作。')
  await save.click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(first.getByRole('combobox', { name: '场次', exact: true })).toHaveValue('1-3')
  failSave = false
  await save.click()
  await expect.poll(() => saved.length).toBe(1)
  expect(item.usages).toEqual([
    { variantId: 'variant', segmentKey: '1-3' },
    { variantId: 'variant', segmentKey: '1-2', shotId: 'sh_a1b2', evidence: { excerpt: '当前镜头的动作。' }, renderKeys: ['side'] },
  ])
  // General and scene scopes cannot carry the previous shot's hidden binding.
  await chooseUsageScope(page, second, '本集通用')
  await expect(second).not.toContainText('当前镜头的动作。')
  await chooseUsageScope(page, first, '本集通用')
  await expect(editor.getByRole('alert')).toContainText('重复登记')
  await expect(save).toBeDisabled()
  await chooseUsageScope(page, first, '指定场次')
  await first.getByRole('combobox', { name: '场次', exact: true }).fill('1-4')
  await second.getByRole('button', { name: '移除此使用' }).click()
  await expect(first.getByRole('combobox', { name: '场次', exact: true })).toHaveValue('1-4')
  await save.click()
  await expect.poll(() => saved.length).toBe(2)
  expect(item.usages).toEqual([{ variantId: 'variant', segmentKey: '1-4' }])
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

test('usage shot selection recovers loading errors and preserves unavailable existing shot bindings', async ({ page }) => {
  const item = structuredClone(asset)
  item.usages = [{ variantId: 'variant', shotId: 'sh_gone', evidence: { excerpt: '旧镜头依据' } }]
  const state = await open(page, 'asset-library', { assets: [item] })
  let failRead = true
  await page.route('**/api/story-documents?*', route => failRead
    ? route.fulfill({ status: 503, json: { error: { message: '暂时不可用' } } })
    : route.fulfill({ json: { items: [storyboard] } }))
  const saved: unknown[] = []
  await page.route('**/api/episodes/episode/assets/*/usages', route => {
    item.usages = route.request().postDataJSON().usages
    saved.push(item.usages)
    return route.fulfill({ json: { success: true } })
  })
  await page.reload()
  const editor = await openUsageEditor(page)
  await expect(editor.getByRole('alert')).toContainText('暂时无法读取分镜')
  await expect(editor.getByRole('combobox', { name: '镜头', exact: true })).toBeDisabled()
  await expect(editor).toContainText('旧镜头依据')
  failRead = false
  await editor.getByRole('button', { name: '重试', exact: true }).click()
  await expect(editor).toContainText('当前分镜表未找到原镜头，记录已保留')
  await expect(editor.getByRole('button', { name: '保存本集使用状态' })).toBeDisabled()
  await editor.getByRole('combobox', { name: '镜头', exact: true }).click()
  await page.getByRole('option', { name: /^第 1 镜/ }).click()
  await editor.getByRole('button', { name: '保存本集使用状态' }).click()
  await expect.poll(() => saved.length).toBe(1)
  expect(item.usages).toEqual([{ variantId: 'variant', shotId: 'sh_a1b2' }])
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

test('episode usages can be assigned to scenes before a storyboard exists', async ({ page }) => {
  const state = await open(page, 'asset-library', { document: null })
  const editor = await openUsageEditor(page)
  await editor.getByRole('button', { name: '添加使用状态' }).click()
  const row = editor.getByRole('group', { name: '使用记录 1', exact: true })
  await chooseUsageScope(page, row, '指定镜头')
  await expect(row).toContainText('暂无可选镜头')
  await expect(editor.getByRole('button', { name: '保存本集使用状态' })).toBeDisabled()
  await chooseUsageScope(page, row, '指定场次')
  await row.getByRole('combobox', { name: '场次', exact: true }).fill('1-2')
  await expect(editor.getByRole('button', { name: '保存本集使用状态' })).toBeEnabled()
  expect(state.errors).toEqual([])
})

test('the free-canvas asset board shows only asset, states and images, keeps voice references, and hides internal keys', async ({ page }) => {
  const item = structuredClone(asset)
  item.asset.variants.push({ ...item.asset.variants[0]!, id: 'rain', refKey: 'var_rain', stateKey: 'rain', title: '雨夜', isDefault: false, description: '白衬衫被雨淋湿' })
  item.asset.voices = [{ id: 'voice', storyAssetId: item.asset.id, mediaObjectId: 'voice-media', refKey: 'voice_lin', isPrimary: true, createdAt: now, updatedAt: now }]
  const state = await open(page, 'story-board', { assets: [item] })
  await page.route('**/api/projects/project/story-assets', route => route.fulfill({ json: { items: [item.asset] } }))
  await page.reload()
  await expect(page.locator('article').first()).not.toContainText('@char')
  await page.getByRole('button', { name: '管理', exact: true }).first().click()
  // The same state editor as the production workbench: states, images, a primary — no state key, no ref codes.
  await expect(page.getByRole('heading', { name: '状态（2）', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '图片（1）', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '添加图片', exact: true })).toBeVisible()
  await expect(page.getByText(/状态键/)).toHaveCount(0)
  await expect(page.getByText(/@var_|@char_/)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '音色参考', exact: true })).toBeVisible()
  await expect(page.getByText('音色 1', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '新增状态', exact: true }).click()
  const createState = page.getByRole('dialog', { name: '新增状态' })
  await expect(createState.getByRole('textbox', { name: '状态名称', exact: true })).toBeVisible()
  await expect(createState.getByPlaceholder(/状态键/)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '雨夜', exact: true }).click()
  await expect(page.getByText('白衬衫被雨淋湿', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/free-canvas-asset-board.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 760 })
  expect(await page.locator('article').first().evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(state.aiRequests).toEqual([])
  expect(state.errors).toEqual([])
})

for (const stage of ['assets', 'cut'] as const) {
test(`episode ${stage} navigation and actions wrap within a resized panel without overlap`, async ({ page }) => {
  const state = await open(page, 'stage-layout', { document: { ...storyboard, finalizedVersion: 1 } })
  const panel = page.getByTestId('episode-stage-panel')
  const nav = page.getByTestId('episode-stage-nav')
  const bar = page.getByTestId('episode-canvas-stage-bar')
  if (stage === 'cut') await nav.getByRole('button', { name: '分镜视频', exact: true }).click()
  await expect(bar).toBeVisible()

  // The viewport stays wide: resizing the middle panel must drive the layout.
  for (const width of [1200, 800, 760, 600, 420, 320, 900, 1200]) {
    await panel.evaluate((element, width) => { element.style.width = `${width}px` }, width)
    const navigation = (await nav.boundingBox())!
    const tabs = (await page.getByTestId('episode-stage-tabs').boundingBox())!
    const actions = (await bar.boundingBox())!
    expect(navigation.width).toBeLessThanOrEqual(width - 24)
    expect(actions.width).toBeLessThanOrEqual(width - 24)
    expect(actions.y - navigation.y - navigation.height).toBeGreaterThanOrEqual(12)
    if (width >= 760) expect(navigation.height).toBeLessThanOrEqual(42)
    else {
      expect(tabs.y).toBeGreaterThanOrEqual(navigation.y + 30)
      expect(navigation.width).toBe(width - 24)
    }

    for (const root of [nav, bar]) {
      const layout = await root.evaluate(element => {
        const bounds = element.getBoundingClientRect()
        const controls = [...element.querySelectorAll('button, a')].map(control => {
          const rect = control.getBoundingClientRect()
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
        })
        return { overflow: element.scrollWidth - element.clientWidth,
          contained: controls.every(rect => rect.left >= bounds.left && rect.right <= bounds.right + 1
            && rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1),
          overlapping: controls.some((a, index) => controls.slice(index + 1).some(b =>
            Math.min(a.right, b.right) > Math.max(a.left, b.left)
            && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top))),
        }
      })
      expect(layout).toEqual({ overflow: 0, contained: true, overlapping: false })
    }
    await expect(nav.locator('[aria-current="step"]')).toHaveText(stage === 'assets' ? '资产' : '分镜视频')
    if (width === 320 || width === 420 || width === 1200) {
      await panel.screenshot({ path: `test-results/episode-${stage}-navigation-${width}.png` })
    }
  }

  await panel.evaluate(element => { element.style.width = '320px' })
  if (stage === 'assets') {
    await bar.getByRole('button', { name: '从本集剧本抽取资产', exact: true }).click()
    await expect(page.getByTestId('destination')).toHaveText('extract')
  } else {
    await bar.getByRole('button', { name: /运行本组/ }).click()
    await expect(page.getByTestId('destination')).toHaveText('run-videos')
  }
  // The full-height overlay must still let pointer events through to the canvas.
  await page.getByTestId('canvas-target').click()
  await expect(page.getByTestId('destination')).toHaveText('canvas')
  await nav.getByRole('button', { name: '分镜表', exact: true }).click()
  const document = (await page.getByTestId('stage-document').boundingBox())!
  const navigation = (await nav.boundingBox())!
  expect(document.y - navigation.y - navigation.height).toBeGreaterThanOrEqual(12)
  expect(state.errors).toEqual([])
})
}

test('episode navigation adapts to the title width and canvas actions wrap individually', async ({ page }) => {
  const { errors } = await open(page, 'stage-layout', { document: { ...storyboard, finalizedVersion: 1 } })
  const panel = page.getByTestId('episode-stage-panel')
  const nav = page.getByTestId('episode-stage-nav')
  const bar = page.getByTestId('episode-canvas-stage-bar')
  await panel.evaluate(element => { element.style.width = '600px' })
  await expect(nav).toHaveAttribute('data-wrapped', 'true')
  expect((await nav.boundingBox())!.width).toBe(576)
  await panel.screenshot({ path: 'test-results/episode-long-title-600.png' })

  await page.goto(`${harness}?mode=stage-layout&shortTitle=1`)
  await panel.evaluate(element => { element.style.width = '600px' })
  await expect(nav).toHaveAttribute('data-wrapped', 'false')
  expect((await nav.boundingBox())!.height).toBeLessThanOrEqual(42)
  await nav.getByRole('button', { name: '分镜视频', exact: true }).click()
  await expect(bar).toBeVisible()
  for (const width of [600, 560]) {
    await panel.evaluate((element, width) => { element.style.width = `${width}px` }, width)
    expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(42)
    await panel.screenshot({ path: `test-results/episode-navigation-adaptive-${width}.png` })
  }
  await panel.evaluate(element => { element.style.width = '420px' })
  const library = (await bar.getByRole('button', { name: '镜头列表', exact: true }).boundingBox())!
  const tidy = (await bar.getByRole('button', { name: '整理本组', exact: true }).boundingBox())!
  expect(tidy.y).toBe(library.y)
  await panel.screenshot({ path: 'test-results/episode-navigation-adaptive-420.png' })
  expect(errors).toEqual([])
})

test('the closed conversation launcher shares the responsive header without covering navigation', async ({ page }) => {
  const state = await open(page, 'stage-layout&closedChat=1')
  const panel = page.getByTestId('episode-stage-panel')
  const nav = page.getByTestId('episode-stage-nav')
  const launcher = page.getByRole('button', { name: '对话', exact: true })
  await expect(launcher).toBeVisible()
  for (const width of [1200, 760, 420, 320]) {
    await panel.evaluate((element, width) => { element.style.width = `${width}px` }, width)
    const navigation = (await nav.boundingBox())!
    const chat = (await launcher.boundingBox())!
    const actions = (await page.getByTestId('episode-canvas-stage-bar').boundingBox())!
    expect(chat.x >= navigation.x + navigation.width || chat.y >= navigation.y + navigation.height).toBe(true)
    expect(chat.x + chat.width).toBeLessThanOrEqual(width - 12)
    expect(actions.y).toBeGreaterThanOrEqual(Math.max(chat.y + chat.height, navigation.y + navigation.height) + 12)
    await expect(nav.getByRole('button', { name: '分镜视频', exact: true })).toBeInViewport()
  }
  await launcher.focus()
  await page.keyboard.press('Enter')
  await expect(launcher).toHaveCount(0)
  await expect(nav.getByRole('button', { name: '资产', exact: true })).toHaveAttribute('aria-current', 'step')
  expect(state.errors).toEqual([])
})

test('the episode bar shows canvas sync state and opens sharing on the canvas stages only', async ({ page }) => {
  for (const sync of ['synced', 'connecting', 'disconnected'] as const) {
    await open(page, `stage-nav&sync=${sync}`)
    const status = page.getByTestId('episode-sync-status')
    await expect(status).toHaveAttribute('data-status', sync)
    await expect(status).toHaveAccessibleName(sync === 'synced' ? '已同步' : sync === 'connecting' ? '同步中' : '离线')
    await page.locator('nav').first().screenshot({ path: `temp/episode-nav-${sync}.png` })
  }
  await page.getByRole('button', { name: '分享与协作' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')

  await open(page, 'stage-nav&sync=synced&stage=storyboard')
  await expect(page.getByTestId('episode-sync-status')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '分享与协作' })).toHaveCount(0)
})

test('asset catalog groups identities, reveals references on demand and fits desktop and mobile', async ({ page }) => {
  const hero = structuredClone(asset)
  hero.asset.images = []
  const scene = structuredClone(asset)
  scene.asset.id = 'classroom'
  scene.storyAssetId = 'classroom'
  scene.asset.refKey = 'scene_classroom'
  scene.asset.name = '教室'
  scene.asset.assetType = 'scene'
  scene.asset.images = []
  scene.asset.variants[0] = { ...scene.asset.variants[0]!, id: 'classroom-base', storyAssetId: 'classroom', refKey: 'var_classroom-base', stateKey: 'base', title: '上课时',
    productionContext: { population: { mode: 'subjects', description: '学生在座', subjects: [{ assetRef: hero.asset.refKey, stateKey: 'casual' }] }, references: [
      { kind: 'spatial', renderKey: 'space_anchor', title: '教室空间', description: '门窗与桌椅布局，学生在座' },
      { kind: 'composition', renderKey: 'seated', title: '人物落座构图', description: '林枫坐在窗边', population: { mode: 'subjects', subjects: [{ assetRef: hero.asset.refKey, stateKey: 'casual' }] } },
    ] } }
  const prop = structuredClone(asset)
  prop.asset.id = 'pen'; prop.storyAssetId = 'pen'; prop.asset.refKey = 'prop_pen'; prop.asset.name = '钢笔'; prop.asset.assetType = 'prop'; prop.asset.images = []
  prop.asset.variants[0] = { ...prop.asset.variants[0]!, id: 'pen-base', storyAssetId: 'pen', refKey: 'var_pen-base', stateKey: 'base', title: '完好' }
  const items = [hero, scene, prop]
  const state = await open(page, 'asset-catalog', { assets: items })
  await page.route('**/api/projects/project/story-assets', route => route.fulfill({ json: { items: items.map(item => item.asset) } }))
  await page.reload()
  for (const label of ['人物', '场景', '道具']) await expect(page.getByRole('group', { name: '资产类型' }).getByRole('button', { name: new RegExp(label) })).toBeVisible()
  await expect(page.getByText('教室', { exact: true })).toBeVisible()
  await expect(page.locator('article')).toHaveCount(3)
  await page.getByRole('group', { name: '资产类型' }).getByRole('button', { name: /场景/ }).click()
  await expect(page.locator('article')).toHaveCount(1)
  await page.getByRole('button', { name: '全部类型', exact: true }).click()
  // The library floats beside the canvas; neither replaces the other.
  await expect(page.getByTestId('generation-graph')).toBeVisible()
  await page.screenshot({ path: 'test-results/asset-catalog-desktop.png' })
  const libraryToggle = page.getByRole('button', { name: '资产库', exact: true })
  await expect(libraryToggle).toHaveAttribute('aria-pressed', 'true')
  await libraryToggle.click()
  await expect(page.locator('article')).toHaveCount(0)
  await expect(page.getByTestId('generation-graph')).toBeVisible()
  await libraryToggle.click()
  await page.getByRole('button', { name: '查看 教室', exact: true }).click()
  // The detail opens in the panel, not over the canvas.
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('generation-graph')).toBeVisible()
  // What a generation uses sits beside its button: a suggested view is drawn over its own state's
  // image and says plainly that a missing one is prepared first. An asset image never draws in a
  // named character (a legacy composition's people are ignored). The plain spatial main image says nothing.
  const suggestion = page.locator('aside').getByText('人物落座构图', { exact: true }).locator('..')
  await expect(suggestion).toContainText('上课时 还没有图，生成时会先补上')
  await expect(suggestion).not.toContainText('林枫 · 现代装')
  await expect(page.locator('aside').getByText(/^基于：/)).toHaveCount(0)
  await page.screenshot({ path: 'test-results/asset-references-desktop.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.locator('aside').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: 'test-results/asset-references-mobile.png' })
  await page.getByRole('button', { name: '返回资产列表', exact: true }).click()
  await expect(page.getByRole('button', { name: '查看 教室', exact: true })).toBeFocused()
  await page.getByRole('textbox', { name: '搜索资产', exact: true }).fill('教室')
  await expect(page.locator('article')).toHaveCount(1)
  await page.screenshot({ path: 'test-results/asset-catalog-mobile.png' })
  expect(state.errors).toEqual([])
  expect(state.aiRequests).toHaveLength(0)
  expect(state.writes.filter(path => path.includes('/tasks'))).toHaveLength(0)
})
