import { computeDocumentDiff } from '../packages/contracts/src/modules/diff/document-diff'
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import type { ChatMessage, ChatThread, RunIntent } from '../packages/contracts/src/modules/chat/chat.schemas'
import type { ScriptBatch } from '../packages/contracts/src/modules/series/script-batch.schemas'
import type { StudioOperation, StudioOverview } from '../packages/contracts/src/modules/series/studio.schemas'
import type { StyleLibraryItem } from '@mina/contracts/modules/style-library'

const now = '2026-09-13T12:00:00.000Z'
const scene = `
1-1 日 / 内 旧书店
△甲走进门。窗外刚下过雨，店门上的铜铃轻轻响了一声。
乙把摊开的旧地图收起来，给桌对面的空椅子让出位置。
甲：那封信，你还留着吗？
乙：我以为你今天不会来了。
△甲从湿透的外套里取出一张照片。照片背面的字迹，已经被雨水洇开。
甲：车站要拆了。我想，在那之前，我们应该再去一次。
乙看着照片，手指停在右下角那个被划掉的日期上。
乙（轻声）：这一次，我们不要走散。

1-2 傍晚 / 外 河堤
△两人沿河岸慢慢走着。远处旧车站的广播断断续续，听不清说了什么。
甲停下来，从口袋里拿出那封折了很多次的信。
甲：我一直没有打开。
乙：为什么？
甲：因为我怕，看完以后，就没有理由再回来。
△乙没有接话。她看着水面，把手里的伞合上。
乙：现在，你回来了。
△甲抬起头。最后一班列车的灯，正从桥下缓缓驶过。
`
const batches = (): ScriptBatch[] => [2, 3, 2].map((count, index) => {
  const start = [1, 3, 6][index]!
  return { id: `batch_${index + 1}`, accountId: 'account_1', projectId: 'project_1', batchIndex: index + 1, label: `第 ${index + 1} 批剧本`,
    status: 'ready', startEpisodeNumber: start, endEpisodeNumber: start + count - 1, analysisVersion: 1, createdAt: now, updatedAt: now,
    outline: [{ anchor: `第${start}集`, level: 'episode', title: '相逢' }], summary: { reviewRequired: true, changeSummary: '已按现有边界整理分集。', splittingRules: '', continuityNotes: [], storySummary: '门口相逢。', episodes: Array.from({ length: count }, (_, i) => ({ episodeNumber: start + i, title: `相逢 ${start + i}`, synopsis: '两人交谈。' })) },
    document: { id: `doc_${index + 1}`, batchId: `batch_${index + 1}`, accountId: 'account_1', scope: { id: 'project_1', type: 'project' }, docType: 'script_batch', format: 'screenplay', title: `第 ${index + 1} 批剧本`, version: 1, createdAt: now, updatedAt: now,
      content: Array.from({ length: count }, (_, i) => `第${start + i}集\n\n甲：这是第 ${index + 1} 批的正文。\n乙：请坐。\n${scene}`).join('\n\n') } }
})

const modelCatalog = { items: [
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { size: '2048x2048' }, displayName: 'Seedream 5.0', kind: 'image_generation', model: 'seedream', provider: 'volcengine',
    fields: [{ key: 'size', label: 'Size', kind: 'select', section: 'basic', options: [{ label: '2048x2048', value: '2048x2048' }, { label: '2560x1440', value: '2560x1440' }] }] },
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { ratio: '16:9', resolution: '720p', durationSeconds: 5 }, displayName: 'Seedance 2.0', kind: 'video_generation', model: 'seedance', provider: 'volcengine',
    fields: [{ key: 'resolution', label: 'Resolution', kind: 'select', section: 'basic', options: [{ label: '720p', value: '720p' }, { label: '1080p', value: '1080p' }] },
      { key: 'ratio', label: 'Ratio', kind: 'select', section: 'basic', options: [{ label: '16:9', value: '16:9' }, { label: '9:16', value: '9:16' }] },
      { key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 15, step: 1 }] },
  { available: true, billingMode: 'byok', capabilities: {}, defaults: { aspectRatio: '9:16', resolution: '1080p', durationSeconds: 8 }, displayName: 'Veo 3.1', kind: 'video_generation', model: 'veo', provider: 'google',
    fields: [{ key: 'resolution', label: 'Resolution', kind: 'select', section: 'basic', options: [{ label: '720p', value: '720p' }, { label: '1080p', value: '1080p' }] },
      { key: 'aspectRatio', label: 'Ratio', kind: 'select', section: 'basic', options: [{ label: '16:9', value: '16:9' }, { label: '9:16', value: '9:16' }] },
      { key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', options: [{ label: '4', value: '4' }, { label: '8', value: '8' }] }] },
] }
const accountDefaults = {
  imageDefaults: { providerName: 'volcengine', model: 'seedream', size: '2048x2048', params: { size: '2048x2048' } },
  imageSource: 'account',
  videoDefaults: { providerName: 'volcengine', model: 'seedance', aspectRatio: '16:9', resolution: '720p', defaultDurationSeconds: 5, characterImageFallback: false, params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' } },
  videoSource: 'account',
}

async function open(page: Page, initial: 'empty' | 'ready' | 'complete' | 'running' | 'live' | 'styled' = 'ready', failure?: { code: string; domainCode?: string }) {
  let data = initial === 'empty' ? [] : batches()
  let operations: StudioOperation[] = []
  let bound = initial === 'styled'
  let styleProfile = { id: 'style_1', accountId: 'account_1', scope: { type: 'project', id: 'project_1' }, summary: '自然电影感', image: { prompt: 'Soft daylight' }, video: { prompt: 'Slow camera' }, referenceNotes: [], createdAt: now, updatedAt: now, version: 1 }
  const styleMessages: ChatMessage[] = []
  const selectionThreads: ChatThread[] = []
  const selectionMessages = new Map<string, ChatMessage[]>()
  const selectionRequests: { threadId: string; runIntent: RunIntent }[] = []
  let selectionRewriteCount = 0
  const styleHistory: unknown[] = []
  const snapshot = () => ({ summary: styleProfile.summary, image: { ...styleProfile.image }, video: { ...styleProfile.video }, referenceNotes: [...styleProfile.referenceNotes] })
  const saveStyle = (patch: Partial<typeof styleProfile>, actor = 'human', changed = ['summary']) => {
    const before = snapshot();
    if (!styleHistory.length) styleHistory.push({ id: 'style_baseline', profileId: 'style_1', version: styleProfile.version, actor: 'system', baseline: true, after: before, changed: [], createdAt: now })
    styleProfile = { ...styleProfile, ...patch, version: styleProfile.version + 1 }
    styleHistory.unshift({ id: `sr_${styleProfile.version}`, profileId: 'style_1', version: styleProfile.version, actor, before, after: snapshot(), changed, createdAt: now })
  }
  const messages: ChatMessage[] = batches().flatMap((batch, i) => [
    { id: `user_${i}`, accountId: 'account_1', threadId: 'script_thread', role: 'user' as const, status: 'sent' as const, parts: [{ type: 'text' as const, text: `请规范${batch.label}，保留台词和现有分集。` }], orderIndex: i * 2, createdAt: now, updatedAt: now },
    { id: `assistant_${i}`, accountId: 'account_1', threadId: 'script_thread', role: 'assistant' as const, status: 'sent' as const, parts: [{ type: 'document' as const, protocol: 'markdown' as const, text: batch.document.content, batch: { id: batch.id, index: batch.batchIndex, label: batch.label, summary: batch.summary }, landing: { kind: 'committed' as const, batchId: batch.id, documentId: batch.document.id, fromVersion: 0, toVersion: 1 } }], orderIndex: i * 2 + 1, createdAt: now, updatedAt: now },
  ])
  if (initial === 'complete') messages.push({ id: 'completed_breakdown', accountId: 'account_1', threadId: 'script_thread', role: 'assistant', status: 'sent', orderIndex: 6, createdAt: now, updatedAt: now,
    parts: [{ type: 'text', text: '分集完成：新建 2 集，已有 0 集保持不变。' }],
    runTimeline: { messageId: 'completed_breakdown', runId: 'done_run', threadId: 'script_thread', updatedAt: now, steps: [
      { stepId: 'document.prepare', kind: 'chain', state: 'complete', sequence: 1, eventSequence: 1, startedAt: now, data: { documentOperation: 'breakdown', batchId: 'batch_1' } },
      { stepId: 'breakdown.apply', kind: 'apply', state: 'complete', sequence: 2, eventSequence: 2, startedAt: now },
      // How a non-admin receives a model step: no prompts or model, but what it cost.
      { stepId: 'chain.generate', kind: 'llm', state: 'complete', sequence: 3, eventSequence: 3, startedAt: now, data: { detailsVisible: false, totalTokens: 18_432, inputTokens: 15_000, outputTokens: 3_432 } },
    ] },
  })
  const running = initial === 'running' || initial === 'live' ? { id: 'run_2', threadId: 'script_thread', messageId: 'message_2', kind: 'normalize' as const, status: 'running' as const, attempt: 1, startedAt: new Date(Date.now() - (initial === 'live' ? 12_000 : 1148_000)).toISOString(), deadlineAt: new Date(Date.now() + (initial === 'live' ? 588_000 : -548_000)).toISOString(), lastHeartbeatAt: new Date().toISOString() } : undefined
  if (running) operations = [{ id: 'durable_op', projectId: 'project_1', threadId: 'script_thread', kind: 'normalize', state: 'running', createdAt: now, updatedAt: now, items: [{ index: 0, batchId: 'batch_2', label: '第 2 批剧本', state: 'running', attempt: 0, runId: running.id, messageId: running.messageId }, { index: 1, batchId: 'batch_3', label: '第 3 批剧本', state: 'queued', attempt: 0 }] }]
  if (failure) operations = [{ id: 'failed_connection_op', projectId: 'project_1', threadId: 'script_thread', kind: 'normalize', state: 'failed', createdAt: now, updatedAt: now,
    items: [{ index: 0, batchId: 'batch_1', label: '第 1 批剧本', state: 'failed', attempt: 0, errorCode: failure.code, errorMessage: 'Platform AI credentials are disabled.',
      ...(failure.domainCode ? { runId: 'failed_connection_run' } : {}) }] }]
  if (initial === 'live' && running) messages.push({ id: running.messageId, accountId: 'account_1', threadId: 'script_thread', role: 'assistant', status: 'streaming', parts: [{ type: 'text', text: '' }], orderIndex: 6, createdAt: running.startedAt, updatedAt: running.lastHeartbeatAt,
    runTimeline: { messageId: running.messageId, runId: running.id, threadId: 'script_thread', updatedAt: running.lastHeartbeatAt, steps: [
      { stepId: 'document.prepare', kind: 'chain', state: 'complete', sequence: 1, eventSequence: 1, startedAt: running.startedAt, data: { documentOperation: 'split_draft', batchId: 'batch_2' } },
      { stepId: 'chain.generate', kind: 'llm', state: 'running', sequence: 2, eventSequence: 2, startedAt: running.startedAt, data: { chainKey: 'writing.episode_plan' } },
    ] } })
  const requests: unknown[] = [], errors: string[] = [], comparisons: { from: number; to: number; id: string }[] = []
  if (initial === 'complete' || initial === 'styled') data = data.map(batch => ({ ...batch, status: 'locked', lockedAt: now }))
  const episodes = () => data.filter(batch => batch.status === 'locked').flatMap(batch => batch.summary!.episodes.map(episode => ({
    ...episode, accountId: 'account_1', projectId: 'project_1', id: `episode_${episode.episodeNumber}`, scriptBatchId: batch.id,
    workflowId: `canvas_${episode.episodeNumber}`, createdAt: now, updatedAt: now, hasScript: true, hasStoryboard: false, assetCount: 0,
  })))
  const overview = (): StudioOverview => ({ projectId: 'project_1', episodeCount: episodes().length, hasUsableScript: data.some(batch => batch.status !== 'draft'), styleBound: bound,
    canBindStyle: episodes().length > 0, canProduce: episodes().length > 0 && bound, operations,
    batches: data.map(batch => ({ id: batch.id, batchIndex: batch.batchIndex, label: batch.label, status: batch.status,
      contentVersion: batch.document.version, analysisVersion: batch.analysisVersion, analysisCurrent: batch.status !== 'draft',
      startEpisodeNumber: batch.startEpisodeNumber, endEpisodeNumber: batch.endEpisodeNumber, episodeCount: batch.summary?.episodes.length ?? 0,
      ...(running && batch.id === 'batch_2' ? { run: running } : {}),
      ...(initial === 'live' && batch.id === 'batch_3' ? { run: { ...running!, id: 'old_failed_run', messageId: 'old_failed_message', status: 'failed' as const } } : {}),
      ...(failure?.domainCode && batch.id === 'batch_1' ? { run: { id: 'failed_connection_run', threadId: 'script_thread', messageId: 'failed_connection_message',
        kind: 'normalize' as const, status: 'failed' as const, attempt: 1, lastHeartbeatAt: now, errorCode: 'CHAT_OPERATION_FAILED', errorMessage: 'Private raw failure', errorParams: { domainCode: failure.domainCode } } } : {}),
      createdEpisodeCount: batch.status === 'locked' ? batch.summary!.episodes.length : 0, conflictingBatchIds: [], canBreakdown: batch.status === 'ready' })) })
  page.on('pageerror', error => errors.push(error.message))
  let generationLayer: { imageDefaults: unknown; videoDefaults: unknown } = { imageDefaults: null, videoDefaults: null }
  const layerRequests: { imageDefaults: unknown; videoDefaults: unknown }[] = []
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url()), path = url.pathname
    if (path.endsWith('/studio')) return route.fulfill({ json: { item: overview() } })
    if (path.endsWith('/tasks/models')) return route.fulfill({ json: modelCatalog })
    if (path.endsWith('/generation-profile/layer')) {
      if (route.request().method() === 'PUT') {
        const { imageDefaults, videoDefaults } = route.request().postDataJSON()
        generationLayer = { imageDefaults, videoDefaults }
        layerRequests.push(generationLayer)
      }
      return route.fulfill({ json: { item: { scope: { type: 'project', id: 'project_1' }, ...generationLayer }, inherited: accountDefaults } })
    }
    if (path.endsWith('/confirmation')) {
      const id = path.split('/batches/')[1]!.split('/')[0]!, batch = data.find(item => item.id === id)!
      if (route.request().method() === 'POST') {
        requests.push({ kind: 'confirm', batchIds: [id], ...route.request().postDataJSON() })
        data = data.map(item => item.id === id ? { ...item, status: 'locked', lockedAt: now, document: { ...item.document, version: item.document.version + 1 }, analysisVersion: item.document.version + 1, summary: { ...item.summary!, confirmedDraftVersion: item.document.version } } : item)
        return route.fulfill({ json: { item: overview() } })
      }
      return route.fulfill({ json: { item: { projectId: 'project_1', batchId: id, version: batch.document.version, episodeCount: batch.summary!.episodes.length, fingerprint: 'current', blockers: [], canApply: true, batches: data.map(item => ({ batchId: item.id, label: item.label, batchIndex: item.batchIndex, beforeStart: item.startEpisodeNumber, beforeEnd: item.endEpisodeNumber, afterStart: item.startEpisodeNumber, afterEnd: item.endEpisodeNumber, contentVersion: item.document.version, createdEpisodeCount: 0, changesExistingEpisodes: false })) } } })
    }
    // Batch rows carry no body; the split result reads the current body by id.
    const bodyId = route.request().method() === 'GET' ? /^\/api\/story-documents\/([^/]+)$/.exec(path)?.[1] : undefined
    if (bodyId) return route.fulfill({ json: { item: data.find(item => item.document.id === bodyId)!.document } })
    if (path.includes('/story-documents/')) {
      const id = path.split('/story-documents/')[1]!.split('/')[0]!, batch = data.find(item => item.document.id === id)!
      const commit = (version: number) => ({ id: `${id}_v${version}`, documentId: id, version, isCurrent: version === batch.document.version, actorType: 'ai', changeKind: 'ai', authoredAt: now })
      if (path.endsWith('/history')) return route.fulfill({ json: { items: Array.from({ length: batch.document.version }, (_, index) => commit(batch.document.version - index)) } })
      if (path.includes('/versions/')) return route.fulfill({ json: { item: { ...commit(Number(path.split('/versions/')[1])), content: batch.document.content } } })
      if (path.endsWith('/diff')) {
        const from = Number(url.searchParams.get('fromVersion')), to = Number(url.searchParams.get('toVersion'))
        comparisons.push({ id, from, to })
        return route.fulfill({ json: { item: { ...computeDocumentDiff({ before: from ? '第1集\n甲：原文。' : '', after: '第1集\n甲：原文。\n\n第2集\n乙：分集调整后的下一场。', fromVersion: from, toVersion: to }), format: 'screenplay' } } })
      }
    }
    if (path.endsWith('/script-batches')) return route.fulfill({ json: { items: data } })
    if (path.endsWith('/episodes')) return route.fulfill({ json: { items: episodes() } })
    if (path.endsWith('/style-profile/history')) return route.fulfill({ json: { items: styleHistory.length ? styleHistory : bound ? [{ id: 'style_baseline', profileId: 'style_1', version: styleProfile.version, actor: 'system', baseline: true, after: snapshot(), changed: [], createdAt: now }] : [] } })
    if (path.endsWith('/style-profile')) {
      if (route.request().method() === 'PUT') {
        const input = route.request().postDataJSON()
        if (input.expectedVersion !== styleProfile.version) return route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'Style version changed' } } })
        saveStyle(input)
      }
      return route.fulfill({ json: { item: bound ? styleProfile : null } })
    }
    if (path.endsWith('/threads')) {
      if (route.request().method() === 'POST') {
        const input = route.request().postDataJSON()
        const thread: ChatThread = { id: `style_selection_${selectionThreads.length + 1}`, accountId: 'account_1', projectId: input.projectId, purpose: input.purpose, status: 'active', createdAt: now, updatedAt: now }
        selectionThreads.push(thread); selectionMessages.set(thread.id, [])
        return route.fulfill({ status: 201, json: { item: thread } })
      }
      if (url.searchParams.get('purpose') === 'document_selection') return route.fulfill({ json: { items: selectionThreads } })
      return route.fulfill({ json: { items: [{ id: url.searchParams.get('purpose') === 'series_style' ? 'style_thread' : 'script_thread', accountId: 'account_1', projectId: 'project_1', purpose: url.searchParams.get('purpose') ?? 'series_script', status: 'active', createdAt: now, updatedAt: now }] } })
    }
    if (path.endsWith('/operations') && route.request().method() === 'POST') {
      const input = route.request().postDataJSON(); requests.push(input)
      if (input.kind === 'import') {
        const imported = batches()[0]!
        data = [{ ...imported, document: { ...imported.document, content: input.segments[0] } }]
      } else if (input.kind === 'normalize' && input.plan.revisionInstruction) {
        const batch = data.find(item => item.id === input.batchIds[0])!, previous = batch.document.version
        batch.document = { ...batch.document, version: previous + 1 }
        batch.analysisVersion = batch.document.version
        batch.summary = { ...batch.summary!, changeSummary: '已按场次重新整理，正文保持原文。', splittingRules: input.plan.revisionInstruction }
        messages.push({ id: `redo_user_${messages.length}`, accountId: 'account_1', threadId: 'script_thread', role: 'user', status: 'sent', parts: [{ type: 'text', text: input.plan.revisionInstruction }], orderIndex: messages.length, createdAt: now, updatedAt: now })
        messages.push({ id: `redo_ai_${messages.length}`, accountId: 'account_1', threadId: 'script_thread', role: 'assistant', status: 'sent', parts: [{ type: 'document', protocol: 'markdown', text: batch.document.content, batch: { id: batch.id, index: batch.batchIndex, label: batch.label, summary: batch.summary }, landing: { kind: 'committed', batchId: batch.id, documentId: batch.document.id, fromVersion: previous, toVersion: batch.document.version } }], orderIndex: messages.length, createdAt: now, updatedAt: now })
      } else if (input.kind === 'breakdown') data = data.map(batch => input.batchIds.includes(batch.id) ? { ...batch, status: 'locked', lockedAt: now } : batch)
      const op: StudioOperation = { id: `operation_${requests.length}`, projectId: 'project_1', threadId: 'script_thread', kind: input.kind, state: 'succeeded', createdAt: now, updatedAt: now,
        items: (input.batchIds ?? ['batch_1']).map((id: string, index: number) => ({ index, batchId: id, label: data.find(batch => batch.id === id)!.label, state: 'succeeded', attempt: 0 })) }
      operations = [op, ...operations]
      return route.fulfill({ status: 201, json: { item: op } })
    }
    const threadId = path.match(/\/threads\/([^/]+)\//)?.[1] ?? ''
    if (path.endsWith('/messages') && route.request().method() === 'GET') return route.fulfill({ json: { items: selectionMessages.get(threadId) ?? (path.includes('script_thread') && initial !== 'empty' ? messages : path.includes('style_thread') ? styleMessages : []) } })
    if (path.endsWith('/messages') && route.request().method() === 'POST' && (path.includes('style_thread') || selectionMessages.has(threadId))) {
      bound = true
      const input = route.request().postDataJSON(), from = styleProfile.version
      const transcript = selectionMessages.get(threadId) ?? styleMessages
      const user: ChatMessage = { id: `${threadId}_user_${transcript.length}`, accountId: 'account_1', threadId, role: 'user', status: 'sent', parts: input.parts, orderIndex: transcript.length, createdAt: now, updatedAt: now }
      transcript.push(user)
      const selection = input.runIntent?.mode === 'style_selection' ? input.runIntent : undefined
      if (selection) selectionRequests.push({ threadId, runIntent: selection })
      if (selection?.action === 'rewrite') {
        if (selection.version !== from || styleProfile.summary.slice(selection.start, selection.end) !== selection.text) return route.fulfill({ status: 409, json: { error: { code: 'STYLE_SELECTION_STALE', message: 'Stale selection' } } })
        const replacement = ++selectionRewriteCount === 1 ? '克制的胶片电影感' : '硬派美漫'
        saveStyle({ summary: styleProfile.summary.slice(0, selection.start) + replacement + styleProfile.summary.slice(selection.end) }, 'ai')
      }
      else if (!selection) saveStyle({ summary: styleProfile.summary + '，柔和光线' }, 'ai')
      transcript.push({ ...user, id: `${threadId}_answer_${transcript.length}`, role: 'assistant', orderIndex: transcript.length, parts: [{ type: 'text', text: selection?.action === 'discuss' ? '可以加强画面层次，同时保留自然光。' : '已调整整体风格，保留其他设定。' }, ...(selection?.action === 'discuss' ? [] : [{ type: 'style_change' as const, profileId: 'style_1', fromVersion: from, toVersion: styleProfile.version, changed: ['summary' as const] }])] })
      return route.fulfill({ json: { item: user } })
    }
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/studio-workbench/index.html')
  await expect(page.getByRole('button', { name: '1. 剧本分集', exact: true })).toBeVisible({ timeout: 20_000 })
  return { requests, errors, comparisons, layerRequests, selectionRequests, selectionThreads, saveStyle }
}

for (const width of [1440, 390]) test(`studio connection recovery preserves source and opens settings separately at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 960 })
  const state = await open(page, 'ready', { code: 'AI_SYSTEM_CREDENTIALS_DISABLED' })
  if (width < 600) await page.getByRole('tab', { name: 'AI 对话', exact: true }).click()
  const progress = page.getByTestId('studio-split-progress')
  await expect(progress.getByRole('alert')).toContainText('平台 AI 服务暂不可用')
  await expect(progress.getByText('Platform AI credentials are disabled.', { exact: true })).toHaveCount(0)
  await expect(progress.getByText('原稿已保存，可离开后继续查看', { exact: true })).toBeVisible()
  const settings = progress.getByRole('link', { name: '前往配置连接' })
  await expect(settings).toHaveAttribute('href', '/account/ai-credentials')
  await expect(settings).toHaveAttribute('target', '_blank')
  const input = page.getByTestId('studio-conversation-pane').getByRole('textbox')
  await input.fill('按场次分集，保留这条修改要求')
  await page.context().route('**/account/ai-credentials', route => route.fulfill({ contentType: 'text/html', body: '<p>Connection settings</p>' }))
  const [popup] = await Promise.all([page.waitForEvent('popup'), settings.click()])
  await popup.waitForLoadState()
  await popup.close()
  await expect(input).toHaveValue('按场次分集，保留这条修改要求')
  await expect(progress).toBeVisible()
  expect(state.requests).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await page.screenshot({ path: `temp/studio-connection-recovery-${width}.png`, fullPage: true })
  await page.reload()
  if (width < 600) await page.getByRole('tab', { name: 'AI 对话', exact: true }).click()
  await expect(progress.getByRole('link', { name: '前往配置连接' })).toBeVisible()
  await expect(progress.getByRole('alert')).toContainText('平台 AI 服务暂不可用')
  expect(state.errors).toEqual([])
})

test('studio restores a wrapped background connection failure with a localized recovery action', async ({ page }) => {
  const state = await open(page, 'ready', { code: 'CHAT_OPERATION_FAILED', domainCode: 'AI_CREDENTIAL_INVALID' })
  const progress = page.getByTestId('studio-split-progress')
  await expect(progress.getByRole('alert')).toContainText('当前连接验证未通过')
  await expect(progress.getByRole('link', { name: '前往配置连接' })).toBeVisible()
  await expect(progress.getByText('Private raw failure')).toHaveCount(0)
  await page.reload()
  await expect(progress.getByRole('alert')).toContainText('当前连接验证未通过')
  expect(state.errors).toEqual([])
})

test('studio localizes an immediate connection refusal and retains the submitted instructions', async ({ page }) => {
  const state = await open(page)
  await page.route('**/api/projects/project_1/studio/operations', route => route.fulfill({ status: 503, json: { error: { code: 'AI_SYSTEM_CREDENTIALS_DISABLED', message: 'Platform AI credentials are disabled.' } } }))
  const conversation = page.getByTestId('studio-conversation-pane')
  const input = conversation.getByRole('textbox')
  await input.fill('保留原文，按场次分集')
  await input.press('Control+Enter')
  await expect(page.getByRole('alert')).toContainText('平台 AI 服务暂不可用')
  await expect(page.getByRole('link', { name: '前往配置连接' })).toBeVisible()
  await expect(input).toHaveValue('保留原文，按场次分集')
  expect(state.errors).toEqual([])
})

test('a historical studio chat connection failure provides current guidance and a settings link', async ({ page }) => {
  const state = await open(page, 'styled')
  await page.route('**/api/chat/threads/style_thread/messages*', route => route.fulfill({ json: { items: [{
    id: 'connection_refusal', accountId: 'account_1', threadId: 'style_thread', role: 'assistant', status: 'sent', orderIndex: 0, createdAt: now, updatedAt: now,
    parts: [{ type: 'error', code: 'CHAT_OPERATION_FAILED', messageKey: 'chat_error_operation_failed', message: 'Platform AI credentials are disabled.', params: { domainCode: 'AI_SYSTEM_CREDENTIALS_DISABLED' } }],
  }] } }))
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const conversation = page.getByTestId('studio-conversation-pane')
  await expect(conversation.getByRole('alert')).toContainText('平台 AI 服务暂不可用')
  await expect(conversation.getByRole('link', { name: '前往配置连接' })).toHaveAttribute('target', '_blank')
  await expect(conversation.getByText('Platform AI credentials are disabled.', { exact: true })).toHaveCount(0)
  expect(state.errors).toEqual([])
})

test('a new user can see every next step from normalization through production', async ({ page }) => {
  const state = await open(page)
  await expect(page.getByRole('button', { name: '3. 风格绑定', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '4. 剧集制作', exact: true })).toBeDisabled()
  await expect(page.getByTestId('studio-primary-action')).toHaveCount(0)
  await expect(page.getByTestId('studio-confirm-split')).toBeVisible()
  await page.getByTestId('studio-confirm-split').click()
  await expect(page.getByTestId('studio-primary-action')).toHaveText('查看下一个待处理批次')
  await page.getByTestId('studio-primary-action').click()
  await expect(page.getByTestId('studio-primary-action')).toHaveCount(0)
  await expect(page.getByTestId('studio-confirm-split')).toBeVisible()
  await page.getByTestId('studio-confirm-split').click()
  await expect(page.getByTestId('studio-primary-action')).toHaveText('查看下一个待处理批次')
  await page.getByTestId('studio-primary-action').click()
  await expect(page.getByTestId('studio-primary-action')).toHaveCount(0)
  await expect(page.getByTestId('studio-confirm-split')).toBeVisible()
  await page.getByTestId('studio-confirm-split').click()
  await expect(page.getByTestId('studio-primary-action')).toHaveText('下一步：模型偏好')
  await page.getByTestId('studio-primary-action').click()
  await expect(page.getByRole('button', { name: '2. 模型偏好', exact: true })).toHaveAttribute('aria-current', 'step')
  await expect(page.getByTestId('studio-primary-action')).toHaveText('下一步：风格绑定')
  await page.getByTestId('studio-primary-action').click()
  await page.getByRole('button', { name: '生成项目风格', exact: true }).click()
  await expect(page.getByTestId('studio-primary-action')).toBeEnabled()
  await page.getByTestId('studio-primary-action').click()
  await expect(page.getByRole('button', { name: '4. 剧集制作', exact: true })).toHaveAttribute('aria-current', 'step')
  expect(state.requests).toMatchObject([{ kind: 'confirm', batchIds: ['batch_1'] }, { kind: 'confirm', batchIds: ['batch_2'] }, { kind: 'confirm', batchIds: ['batch_3'] }])
  expect(state.errors).toEqual([])
})

for (const currentVersion of [2, 4]) {
test(`a normalized screenplay at v${currentVersion} compares its preserved source with the current manuscript`, async ({ page }) => {
  const state = await open(page)
  const batch = batches()[0]!
  const prefix = '分集梗概\n这是导入时保留的参考说明。\n\n剧本正文\n'
  const original = prefix + batch.document.content
  const current = { ...batch, document: { ...batch.document, version: currentVersion }, summary: { ...batch.summary!,
    sourceLayout: { sourceVersion: 1, bodyStart: prefix.length, bodyEnd: original.length, sourceLength: original.length } } }
  await page.route('**/api/projects/project_1/script-batches', route => route.fulfill({ json: { items: [current, ...batches().slice(1)] } }))
  await page.route('**/api/story-documents/doc_1', route => route.fulfill({ json: { item: current.document } }))
  await page.route('**/api/story-documents/doc_1/versions/1', route => route.fulfill({ json: { item: {
    id: 'doc_1_v1', documentId: 'doc_1', version: 1, content: original, isCurrent: false, actorType: 'human', changeKind: 'manual', authoredAt: now,
  } } }))
  await page.route('**/api/story-documents/doc_1/history*', route => route.fulfill({ json: { items: Array.from({ length: currentVersion }, (_, index) => ({
    id: `doc_1_v${currentVersion - index}`, documentId: 'doc_1', version: currentVersion - index,
    isCurrent: index === 0, actorType: index === currentVersion - 1 ? 'human' : 'ai', changeKind: 'manual', authoredAt: now,
  })) } }))
  await page.reload()
  await expect(page.getByTestId('studio-script-source')).not.toContainText('导入时保留的参考说明')
  await page.getByRole('button', { name: '原始材料', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('这是导入时保留的参考说明。')
  await expect(dialog.getByRole('combobox', { name: '已保存版本', exact: true })).toHaveText('v1')
  await dialog.getByRole('button', { name: '查看修改', exact: true }).click()
  await expect.poll(() => state.comparisons).toContainEqual({ id: 'doc_1', from: 1, to: currentVersion })
  await expect(dialog.locator('svg.animate-spin')).toHaveCount(0)
  await expect(dialog.getByRole('combobox', { name: '修改前版本', exact: true })).toHaveText('v1')
  await expect(dialog.getByRole('combobox', { name: '修改后版本', exact: true })).toHaveText(`v${currentVersion}`)
  await expect(dialog.getByRole('alert')).toHaveCount(0)

  // Reading the original remains independent of the comparison's destination.
  await dialog.getByRole('button', { name: '查看正文', exact: true }).click()
  await expect(dialog).toContainText('这是导入时保留的参考说明。')
  await dialog.getByRole('button', { name: '历史', exact: true }).click()
  await dialog.getByRole('button', { name: /v1.*用户/ }).click()
  await expect.poll(() => state.comparisons).toContainEqual({ id: 'doc_1', from: 0, to: 1 })
  await expect(dialog.getByRole('combobox', { name: '修改前版本', exact: true })).toHaveText('空白')
  await expect(dialog.getByRole('combobox', { name: '修改后版本', exact: true })).toHaveText('v1')
  await expect(dialog.locator('svg.animate-spin')).toHaveCount(0)
  expect(state.errors).toEqual([])
})
}

for (const fromVersion of [1, 2]) {
test(`an invalid v${fromVersion} to v1 comparison shows a recoverable state instead of spinning forever`, async ({ page }) => {
  const state = await open(page)
  await page.getByRole('button', { name: '对比本轮调整', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('combobox', { name: '修改后版本', exact: true })).toHaveText('v1')
  await expect.poll(() => state.comparisons).toContainEqual({ id: 'doc_1', from: 0, to: 1 })
  await expect(dialog.locator('svg.animate-spin')).toHaveCount(0)
  const comparisons = state.comparisons.length
  // Exercise the same deep-link store used by document headers and chat cards.
  await page.evaluate(async (fromVersion) => {
    const moduleUrl = '/src/features/series-studio/store/document-review.ts'
    const { useDocumentReviewStore } = await import(moduleUrl)
    useDocumentReviewStore.getState().open({ documentId: 'doc_1', view: 'changes', fromVersion, toVersion: 1 })
  }, fromVersion)
  await expect(dialog.getByRole('status')).toHaveText('请选择两个不同的版本，且修改后版本应晚于修改前版本。')
  await expect(dialog.locator('svg.animate-spin')).toHaveCount(0)
  expect(state.comparisons).toHaveLength(comparisons)
  await dialog.getByRole('combobox', { name: '修改前版本', exact: true }).click()
  await page.getByRole('option', { name: '空白', exact: true }).click()
  await expect(dialog.getByRole('status')).toHaveCount(0)
  await expect(dialog.getByRole('combobox', { name: '修改后版本', exact: true })).toHaveText('v1')
  await expect(dialog.locator('svg.animate-spin')).toHaveCount(0)
  expect(state.errors).toEqual([])
})
}

test('splitting batch two first keeps the selection and avoids the completed-batches empty selector', async ({ page }) => {
  const state = await open(page)
  const list = page.getByRole('navigation', { name: '剧本批次' })
  await list.getByRole('button', { name: /第 2 批剧本/ }).click()
  await expect(page.getByTestId('studio-primary-action')).toHaveCount(0)
  await expect(page.getByTestId('studio-confirm-split')).toBeVisible()
  await page.getByTestId('studio-confirm-split').click()
  await expect(list.getByRole('button', { name: /第 2 批剧本/ })).toHaveAttribute('aria-current', 'true')
  await expect(list.getByRole('button', { name: /第 2 批剧本/ })).toContainText('已确认 3 集')
  await expect(page.getByTestId('studio-conversation-pane').getByRole('button', { name: '查看正文', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('studio-conversation-pane').locator('pre')).toHaveCount(0)
  await list.getByRole('button', { name: /第 1 批剧本/ }).click()
  await page.getByTestId('studio-confirm-split').click()
  await list.getByRole('button', { name: /第 3 批剧本/ }).click()
  await page.getByTestId('studio-confirm-split').click()
  await expect(page.getByTestId('studio-primary-action')).toHaveText('下一步：模型偏好')
  await expect(page.getByTestId('studio-split-draft-card')).toHaveCount(1)
  await list.getByRole('button', { name: /第 2 批剧本/ }).click()
  await expect(list.getByRole('button', { name: /第 2 批剧本/ })).toContainText('已确认 3 集')
  await expect(page.getByRole('combobox')).toHaveCount(0)
  await expect(page.getByText('先导入剧本', { exact: true })).toHaveCount(0)
  expect(state.requests).toMatchObject([{ batchIds: ['batch_2'] }, { batchIds: ['batch_1'] }, { batchIds: ['batch_3'] }])
  expect(state.errors).toEqual([])
})

test('the primary action and batch navigation remain visible on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await open(page, 'complete')
  const primary = page.getByTestId('studio-primary-action')
  await expect(primary).toHaveText('下一步：模型偏好')
  const box = (await primary.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390); expect(box.y + box.height).toBeLessThanOrEqual(844)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  const result = (await page.getByTestId('studio-result-pane').boundingBox())!
  const tabs = (await page.getByRole('tablist', { name: '工作区视图' }).boundingBox())!
  expect(result.width).toBeGreaterThanOrEqual(360)
  expect(result.y).toBeGreaterThan(tabs.y + tabs.height)
  await expect(page.locator('[data-slate-editor]').first()).toContainText('甲：这是第 1 批的正文。', { timeout: 20_000 })
  await page.screenshot({ path: 'output/studio-workbench-mobile.png', fullPage: true })
  expect(state.errors).toEqual([])
})


test('a long-running batch remains identifiable after reload and does not follow the selected batch', async ({ page }) => {
  const state = await open(page, 'running')
  await page.getByRole('navigation', { name: '剧本批次' }).getByRole('button', { name: /第 2 批剧本/ }).click()
  await expect(page.getByText('本批已到处理时限', { exact: false })).toBeVisible()
  await expect(page.getByText('已处理 600 秒', { exact: true })).toBeVisible()
  const list = page.getByRole('navigation', { name: '剧本批次' })
  await list.getByRole('button', { name: /第 3 批剧本/ }).click()
  await expect(page.getByText('正在处理第 2 批剧本', { exact: true })).not.toBeVisible()
  await page.reload()
  await list.getByRole('button', { name: /第 2 批剧本/ }).click()
  await expect(page.getByTestId('studio-conversation-pane').getByText('处理已超时', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '停止后续批次', exact: true })).toBeVisible()
  expect(state.requests).toEqual([])
  expect(state.errors).toEqual([])
})

test('script conversation and result stay side by side with a single heading and scoped batch history', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const state = await open(page)
  const conversation = page.getByTestId('studio-conversation-pane'), result = page.getByTestId('studio-result-pane')
  await expect(conversation).toBeVisible(); await expect(result).toBeVisible()
  await expect(page.getByText('分集对话', { exact: true })).toHaveCount(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const left = (await conversation.boundingBox())!, right = (await result.boundingBox())!
  expect(left.x + left.width).toBeLessThanOrEqual(right.x + 1)
  expect(Math.abs(left.y - right.y)).toBeLessThan(2)
  expect(left.y).toBeLessThan(110)
  expect((await page.getByRole('navigation', { name: '剧本批次' }).boundingBox())!.height).toBeLessThanOrEqual(48)
  const firstMessage = conversation.getByText('请规范第 1 批剧本，保留台词和现有分集。', { exact: true })
  await expect(firstMessage).toBeVisible()
  expect((await firstMessage.boundingBox())!.y - left.y).toBeLessThan(150)
  await expect(result.locator('[data-slate-editor]').first()).toContainText('甲：这是第 1 批的正文。', { timeout: 20_000 })
  await expect(result.locator('[data-slate-editor]').first()).toHaveAttribute('contenteditable', 'false')
  await page.screenshot({ path: 'output/studio-workbench-desktop.png', fullPage: true })
  await page.getByRole('button', { name: '项目操作', exact: true }).click()
  // Clearing is scoped to the stage it is opened from.
  const reset = page.getByRole('menuitem', { name: '清除剧本与分集', exact: true })
  await expect(reset).toBeVisible()
  expect((await reset.boundingBox())!.height).toBeLessThan(40)
  await page.keyboard.press('Escape')
  await page.getByRole('navigation', { name: '剧本批次' }).getByRole('button', { name: /第 2 批剧本/ }).click()
  await expect(conversation.getByText('请规范第 2 批剧本，保留台词和现有分集。', { exact: true })).toBeVisible()
  await expect(firstMessage).toHaveCount(0)
  await expect(result.locator('[data-slate-editor]').first()).toContainText('甲：这是第 2 批的正文。')
  expect(state.errors).toEqual([])
})

test('completed batches keep compact document cards and show completion instead of an active reading phase', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const state = await open(page, 'complete')
  const conversation = page.getByTestId('studio-conversation-pane')
  await expect(conversation.getByText('分集已完成', { exact: true })).toBeVisible()
  await expect(conversation.getByText('读取现稿', { exact: true })).toHaveCount(0)
  await expect(conversation.locator('pre')).toHaveCount(0)
  await expect(conversation.getByRole('button', { name: '对比本轮调整', exact: true })).toBeVisible()
  await expect(page.locator('[data-slate-editor]').first()).toContainText('甲：这是第 1 批的正文。', { timeout: 20_000 })
  await page.screenshot({ path: 'output/studio-workbench-complete.png', fullPage: true })
  expect(state.errors).toEqual([])
})

test('the conversation tells every author what a turn cost, without revealing how it was produced', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const state = await open(page, 'complete')
  const usage = page.getByTestId('studio-conversation-pane').locator('[data-token-usage]')
  await expect(usage).toHaveText('18.4k tokens')
  await usage.hover()
  await expect(page.getByRole('tooltip')).toContainText('输入 15.0k · 输出 3.4k')
  await page.screenshot({ path: 'temp/ai-call-resilience/studio-token-usage.png' })
  expect(state.errors).toEqual([])
})

test('mobile view switching keeps the conversation draft and opens artifacts in the result view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await open(page)
  const chatTab = page.getByRole('tab', { name: 'AI 对话', exact: true })
  const resultTab = page.getByRole('tab', { name: '剧本正文', exact: true })
  await expect(resultTab).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: '打开分集对话', exact: true }).click()
  await expect(chatTab).toHaveAttribute('aria-selected', 'true')
  const conversation = page.getByTestId('studio-conversation-pane')
  const input = conversation.getByRole('textbox')
  await input.fill('把开场节奏放慢一些')
  await page.screenshot({ path: 'output/studio-workbench-mobile-chat.png', fullPage: true })
  await resultTab.click(); await chatTab.click()
  await expect(input).toHaveValue('把开场节奏放慢一些')
  await chatTab.press('ArrowRight')
  await expect(resultTab).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: '打开分集对话', exact: true }).click()
  await expect(chatTab).toHaveAttribute('aria-selected', 'true')
  await conversation.getByRole('button', { name: '阅读分集稿', exact: true }).click()
  await expect(resultTab).toHaveAttribute('aria-selected', 'true')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(state.errors).toEqual([])
})

test('style conversation and editable profile share the same layout and preserve mobile drafts', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const state = await open(page, 'styled')
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const conversation = page.getByTestId('studio-conversation-pane'), result = page.getByTestId('studio-result-pane')
  await expect(conversation).toBeVisible(); await expect(result).toBeVisible()
  await expect(page.getByText('风格对话', { exact: true })).toHaveCount(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const left = (await conversation.boundingBox())!, right = (await result.boundingBox())!
  expect(left.x + left.width).toBeLessThanOrEqual(right.x + 1)
  const summary = result.getByRole('textbox').first()
  await expect(summary).toHaveValue('自然电影感')
  await summary.fill('低饱和暖色，柔和自然光')
  await expect(result.getByText(/已自动保存/)).toBeVisible()
  await conversation.getByRole('textbox').fill('保留人物肤色，减少背景饱和度')
  await page.screenshot({ path: 'output/studio-style-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('tab', { name: '风格方案', exact: true })).toHaveAttribute('aria-selected', 'true')
  expect((await result.boundingBox())!.width).toBeGreaterThanOrEqual(360)
  await expect(summary).toHaveValue('低饱和暖色，柔和自然光')
  await page.screenshot({ path: 'output/studio-style-mobile.png', fullPage: true })
  await page.getByRole('tab', { name: 'AI 对话', exact: true }).click()
  await expect(conversation.getByRole('textbox')).toHaveValue('保留人物肤色，减少背景饱和度')
  await page.getByRole('tab', { name: '风格方案', exact: true }).click()
  await expect(summary).toHaveValue('低饱和暖色，柔和自然光')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(state.errors).toEqual([])
})

test('the first import has a single primary entry and submits all long-script segments together', async ({ page }) => {
  const state = await open(page, 'empty')
  const primary = page.getByTestId('studio-primary-action')
  await expect(primary).toHaveText('导入剧本')
  await expect(page.getByRole('button', { name: '导入剧本', exact: true })).toHaveCount(1)
  await primary.click()
  const dialog = page.getByRole('dialog')
  const source = Array.from({ length: 100 }, (_, i) => `第${i + 1}集\n${'甲：门开了，欢迎你。\n'.repeat(100)}`).join('\n')
  await dialog.getByRole('textbox', { name: '' }).first().evaluate((element, value) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  }, source)
  await dialog.getByRole('button', { name: '导入并分集', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(state.requests).toHaveLength(1)
  const input = state.requests[0] as { kind: string; segments: string[] }
  expect(input).toMatchObject({ reviewRequired: true }); expect(input.kind).toBe('import'); expect(input.segments.length).toBeGreaterThan(1)
  expect(input.segments.join('')).toBe(source)
  expect(state.errors).toEqual([])
})

test('an empty production puts its one action in the empty state and a blocked next step leads back to the script', async ({ page }) => {
  const state = await open(page, 'empty')
  // The import is offered where the empty state is read, not in the corner of the action bar.
  await expect(page.getByTestId('studio-result-pane').getByTestId('studio-primary-action')).toHaveText('导入剧本')
  await expect(page.getByTestId('studio-action-bar').getByRole('button')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '项目操作', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '2. 模型偏好', exact: true }).click()
  // Nothing to clear on model preferences, and the way forward is named instead of greyed out.
  await expect(page.getByRole('button', { name: '项目操作', exact: true })).toHaveCount(0)
  const next = page.getByTestId('studio-primary-action')
  await expect(next).toHaveText('先完成剧本分集')
  await expect(next).toBeEnabled()
  await next.click()
  await expect(page.getByRole('button', { name: '1. 剧本分集', exact: true })).toHaveAttribute('aria-current', 'step')
  expect(state.errors).toEqual([])
})

test('a script delivered from the script workbench opens the import with that script and its whole range chosen', async ({ page }) => {
  const state = await open(page, 'empty')
  let source: unknown
  await page.route('**/api/scripts?**', route => route.fulfill({ json: { items: [{
    accountId: 'account_1', batchSize: 5, createdAt: now, id: 'script_done', locale: 'zh-Hans',
    status: 'completed', title: '夏日回信', totalEpisodes: 12, updatedAt: now,
  }] } }))
  await page.route('**/api/projects/project_1/script-batches', route => {
    if (route.request().method() !== 'POST') return route.fallback()
    source = route.request().postDataJSON().source
    return route.fulfill({ status: 201, json: { item: batches()[0] } })
  })
  await page.route('**/api/projects/project_1/studio/operations', route => route.fulfill({ status: 201, json: { item: { id: 'delivered_operation', projectId: 'project_1', threadId: 'script_thread', kind: 'normalize',
    state: 'queued', createdAt: now, updatedAt: now, items: [{ index: 0, batchId: 'batch_1', label: '第 1 批剧本', state: 'queued', attempt: 0 }] } } }))
  await page.goto('/src/test-harnesses/studio-workbench/index.html?script=script_done')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('tab', { name: /从剧本工作台导入/ })).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 })
  await expect(dialog.getByRole('combobox')).toContainText('夏日回信')
  // Only the range is left to decide; left alone, it is the whole script.
  await dialog.getByRole('button', { name: '导入并分集', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(source).toMatchObject({ kind: 'script', scriptId: 'script_done', from: 1, to: 12 })
  expect(state.errors).toEqual([])
})

test('retrying a library import after queue submission fails reuses the saved batch and operation', async ({ page }) => {
  await open(page, 'empty')
  let created = 0
  const submissions: { clientOperationId: string; batchIds: string[] }[] = []
  await page.route('**/api/scripts?**', route => route.fulfill({ json: { items: [{
    accountId: 'account_1', batchSize: 5, createdAt: now, id: 'script_done', locale: 'zh-Hans',
    status: 'completed', title: '夏日回信', totalEpisodes: 12, updatedAt: now,
  }] } }))
  await page.route('**/api/projects/project_1/script-batches', route => {
    if (route.request().method() !== 'POST') return route.fallback()
    created++
    return route.fulfill({ status: 201, json: { item: batches()[0] } })
  })
  await page.route('**/api/projects/project_1/studio/operations', route => {
    submissions.push(route.request().postDataJSON())
    if (submissions.length === 1) return route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: 'Queue unavailable' } } })
    return route.fulfill({ status: 201, json: { item: { id: 'retried_operation', projectId: 'project_1', threadId: 'script_thread', kind: 'normalize',
      state: 'queued', createdAt: now, updatedAt: now, items: [{ index: 0, batchId: 'batch_1', label: '第 1 批剧本', state: 'queued', attempt: 0 }] } } })
  })
  await page.getByTestId('studio-primary-action').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('tab', { name: /从剧本工作台导入/ }).click()
  await dialog.getByRole('combobox').click()
  await page.getByRole('option', { name: /夏日回信/ }).click()
  await dialog.getByRole('button', { name: '导入并分集', exact: true }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByRole('button', { name: '导入并分集', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(created).toBe(1)
  expect(submissions).toHaveLength(2)
  expect(submissions[1]).toEqual(submissions[0])
  expect(submissions[0]?.batchIds).toEqual(['batch_1'])
})


test('style selection keeps an isolated popup open through discussion, consecutive rewrites, changes and reopening', async ({ page }) => {
  const state = await open(page, 'styled')
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const result = page.getByTestId('studio-result-pane'), summary = result.getByRole('textbox').first()
  await summary.fill('自然电影感，低饱和')
  await summary.press('Home')
  for (let i = 0; i < 5; i++) await summary.press('Shift+ArrowRight')
  await page.getByRole('toolbar', { name: '选区操作' }).getByRole('button', { name: '讨论选区', exact: true }).click()
  const popup = page.getByTestId('style-selection-dialog')
  await expect(popup.getByTestId('style-selection-context')).toBeVisible()
  await expect(popup).toHaveRole('dialog')
  await expect(page.getByTestId('style-selection-toolbar')).toHaveCount(0)
  await expect(result).toBeVisible()
  await popup.getByRole('textbox').fill('这部分还有什么建议？')
  await popup.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(popup.getByText('可以加强画面层次，同时保留自然光。')).toBeVisible()
  await expect(summary).toHaveValue('自然电影感，低饱和')
  await popup.getByRole('button', { name: '改写选区', exact: true }).click()
  await popup.getByRole('textbox').fill('按刚才讨论调整选区')
  await popup.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(summary).toHaveValue('克制的胶片电影感，低饱和')
  await expect(popup.getByTestId('style-selection-context')).toContainText('克制的胶片电影感')
  await expect(popup.getByTestId('style-selection-context')).toBeVisible()
  await expect(popup.getByText('可以加强画面层次，同时保留自然光。')).toBeVisible()
  await popup.getByRole('button', { name: '查看本次变更', exact: true }).click()
  const history = page.getByRole('dialog').filter({ hasText: '风格版本历史' })
  await expect(history).toBeVisible()
  await expect(history.getByText('v2 → v3', { exact: true })).toBeVisible()
  await expect(history.getByText('克制的胶片电影感，低饱和', { exact: false }).first()).toBeVisible()
  await page.screenshot({ path: 'output/studio-style-selection-history.png', fullPage: true })
  await page.keyboard.press('Escape')
  await expect(history).toHaveCount(0)
  await expect(popup).toBeVisible()
  await popup.getByRole('textbox').fill('再改为硬派美漫')
  await popup.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(summary).toHaveValue('硬派美漫，低饱和')
  await expect(popup.getByTestId('style-change-card')).toHaveCount(2)
  await expect(popup.getByTestId('style-selection-context')).toContainText('硬派美漫')
  await expect(page.getByTestId('studio-conversation-pane')).not.toContainText('这部分还有什么建议？')
  expect(state.selectionThreads).toHaveLength(1)
  expect(state.selectionRequests).toMatchObject([
    { threadId: 'style_selection_1', runIntent: { action: 'discuss', text: '自然电影感', version: 2 } },
    { threadId: 'style_selection_1', runIntent: { action: 'rewrite', text: '自然电影感', version: 2 } },
    { threadId: 'style_selection_1', runIntent: { action: 'rewrite', text: '克制的胶片电影感', end: 8, version: 3 } },
  ])
  await popup.getByRole('button', { name: '关闭智能体对话', exact: true }).click()
  await summary.focus(); await summary.press('Home')
  for (let i = 0; i < 4; i++) await summary.press('Shift+ArrowRight')
  await page.getByTestId('style-selection-toolbar').getByRole('button', { name: '讨论选区', exact: true }).click()
  await expect(popup.getByText('这部分还有什么建议？')).toBeVisible()
  expect(state.selectionThreads).toHaveLength(1)
  await popup.getByRole('button', { name: '关闭智能体对话', exact: true }).click()
  const image = result.locator('textarea[data-style-field="imagePrompt"]')
  await image.focus(); await image.press('Control+a')
  await page.getByTestId('style-selection-toolbar').getByRole('button', { name: '讨论选区', exact: true }).click()
  await expect(popup.getByTestId('style-selection-context')).toContainText('Soft daylight')
  await expect(popup.getByText('这部分还有什么建议？')).toHaveCount(0)
  await expect.poll(() => state.selectionThreads.length).toBe(2)
  expect(state.errors).toEqual([])
})

test('style generation uses its own progress and disables production entry while updating an existing profile', async ({ page }) => {
  const state = await open(page, 'styled')
  await page.route('**/api/chat/threads/style_thread/messages*', route => route.fulfill({ json: { items: [{
    id: 'style_running', accountId: 'account_1', threadId: 'style_thread', role: 'assistant', status: 'streaming', parts: [{ type: 'text', text: '' }], orderIndex: 1, createdAt: now, updatedAt: now,
    runTimeline: { messageId: 'style_running', runId: 'style_run', threadId: 'style_thread', updatedAt: now, steps: [{ stepId: 'style.generate', kind: 'llm', state: 'running', sequence: 1, eventSequence: 1, startedAt: now, data: { chainKey: 'style.bind' } }] },
  }] } }))
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  await expect(page.getByTestId('studio-primary-action')).toHaveText('正在生成项目风格')
  await expect(page.getByTestId('studio-primary-action')).toBeDisabled()
  await expect(page.getByTestId('studio-conversation-pane').getByText('整理风格', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('正在识别分集边界，等待模型响应')).toHaveCount(0)
  await expect(page.getByTestId('studio-result-pane').getByRole('textbox').first()).toBeDisabled()
  expect(state.errors).toEqual([])
})

test('the script outline scrolls within the manuscript while keeping the batch and conversation in place', async ({ page }) => {
  const state = await open(page)
  const source = page.getByTestId('studio-script-source')
  await expect(source.locator('[data-slate-editor]')).toBeVisible()
  const scroll = source.locator('.overflow-y-auto').first()
  await scroll.evaluate(element => { element.scrollTop = element.scrollHeight })
  expect(await scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(50)
  await page.getByRole('button', { name: '分集安排', exact: true }).click()
  await page.getByTestId('studio-split-outline').getByRole('button', { name: '相逢', exact: true }).click()
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeLessThan(20)
  await expect(source.locator('[data-slate-editor]')).toBeVisible()
  await expect(page.getByTestId('studio-confirm-split')).toBeVisible()
  expect(state.requests).toEqual([])
  expect(state.errors).toEqual([])
})


test('a conversation adjustment reprocesses only the selected batch and only the latest result can be confirmed', async ({ page }) => {
  const state = await open(page)
  await page.getByRole('navigation', { name: '剧本批次' }).getByRole('button', { name: /第 2 批剧本/ }).click()
  const conversation = page.getByTestId('studio-conversation-pane')
  await conversation.getByRole('textbox').fill('按场次重新分集')
  await conversation.getByRole('button', { name: '发送分集调整', exact: true }).click()
  await expect(conversation.getByText('已按场次重新整理，正文保持原文。')).toBeVisible()
  await expect(conversation.getByText('已有更新版本')).toBeVisible()
  await expect(conversation.locator('[data-result-state="superseded"]')).not.toContainText('待确认')
  await expect(conversation.getByTestId('studio-confirm-split')).toHaveCount(1)
  await expect(conversation.getByTestId('studio-split-draft-card').last()).toHaveAttribute('data-split-version', '2')
  expect(state.requests[0]).toMatchObject({ kind: 'normalize', batchIds: ['batch_2'], plan: { revisionInstruction: '按场次重新分集' } })
  await conversation.getByTestId('studio-confirm-split').click()
  expect(state.requests[1]).toMatchObject({ kind: 'confirm', batchIds: ['batch_2'], expectedVersion: 2 })
  await expect(conversation.getByTestId('studio-split-draft-card')).toHaveCount(2)
  await expect(conversation.locator('[data-result-state="confirmed"]')).toHaveCount(1)
  await expect(conversation.locator('[data-result-state="confirmed"]')).toHaveAttribute('data-split-version', '2')
  await expect(conversation.getByTestId('studio-confirm-split')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: '剧本批次' }).getByRole('button', { name: /第 1 批剧本/ })).toContainText('待确认分集')
  expect(state.errors).toEqual([])
})

test('leaving the style stage flushes the current manual edit before opening production', async ({ page }) => {
  const state = await open(page, 'styled')
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const summary = page.getByTestId('studio-result-pane').getByRole('textbox').first()
  await summary.fill('临走前的最后一次修改')
  await page.getByTestId('studio-primary-action').click()
  await expect(page.getByRole('button', { name: '4. 剧集制作', exact: true })).toHaveAttribute('aria-current', 'step')
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  await expect(summary).toHaveValue('临走前的最后一次修改')
  expect(state.errors).toEqual([])
})


test('sending while a previous style autosave is pending saves the newest edit against the returned version', async ({ page }) => {
  const state = await open(page, 'styled')
  const saves: { expectedVersion: number; summary: string }[] = []
  let release: (() => void) | undefined
  await page.route('**/api/agent/style-profile?**', async route => {
    if (route.request().method() !== 'PUT') return route.fallback()
    saves.push(route.request().postDataJSON())
    if (saves.length === 1) await new Promise<void>(resolve => { release = resolve })
    return route.fallback()
  })
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const summary = page.getByTestId('studio-result-pane').getByRole('textbox').first()
  const conversation = page.getByTestId('studio-conversation-pane')
  await summary.fill('自然电影感，第一处修改')
  await expect.poll(() => Boolean(release)).toBe(true)
  await summary.fill('自然电影感，保留最新修改')
  await conversation.getByRole('textbox').fill('在当前设定基础上增加柔和光线')
  await conversation.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(conversation.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled()
  release!()
  await expect(summary).toHaveValue('自然电影感，保留最新修改，柔和光线')
  expect(saves).toMatchObject([
    { expectedVersion: 1, summary: '自然电影感，第一处修改' },
    { expectedVersion: 2, summary: '自然电影感，保留最新修改' },
  ])
  expect(saves).toHaveLength(2)
  await expect(conversation.getByRole('alert')).toHaveCount(0)
  await expect(conversation.getByTestId('style-change-card')).toContainText('v3 → v4')
  expect(state.errors).toEqual([])
})


test('style chat keeps reference uploads and preserves the next prompt typed while sending', async ({ page }) => {
  const state = await open(page, 'styled')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8BYAAAAASUVORK5CYII='
  let submitted: { parts: unknown[] } | undefined, release: (() => void) | undefined
  await page.route('**/api/media-objects', route => route.fulfill({ json: { item: {
    id: 'reference_1', accountId: 'account_1', kind: 'image', status: 'ready', bucket: 'test', storageKey: 'reference.png',
    url: `data:image/png;base64,${png}`, mimeType: 'image/png', byteSize: 68, origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped', createdAt: now, updatedAt: now,
  } } }))
  await page.route('**/api/media-objects/reference_1/content*', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }))
  await page.route('**/api/chat/threads/style_thread/messages', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    submitted = route.request().postDataJSON()
    await new Promise<void>(resolve => { release = resolve })
    return route.fallback()
  })
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const conversation = page.getByTestId('studio-conversation-pane'), input = conversation.getByRole('textbox')
  await input.fill('参考这张图的光线')
  await conversation.locator('input[type="file"]').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  const send = conversation.getByRole('button', { name: '发送消息', exact: true })
  await expect(send).toBeEnabled()
  await input.fill('风格说明和画面细节。\n'.repeat(100))
  for (const viewport of [{ width: 1440, height: 800 }, { width: 390, height: 700 }]) {
    await page.setViewportSize(viewport)
    if (viewport.width < 500) await page.getByRole('tab', { name: 'AI 对话', exact: true }).click()
    await expect(send).toBeInViewport({ ratio: 1 })
    expect((await input.boundingBox())!.height).toBeLessThanOrEqual(161)
    expect(await input.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await conversation.getByRole('button', { name: 'reference.png', exact: true }).hover()
    await expect(page.locator('[data-slot=hover-card-content]').getByRole('img')).toBeVisible()
    await page.screenshot({ path: `test-results/style-long-composer-${viewport.width}.png` })
  }
  await input.fill('参考这张图的光线')
  await send.click()
  await expect.poll(() => Boolean(release)).toBe(true)
  expect(submitted?.parts).toEqual([{ type: 'text', text: '参考这张图的光线' }, { type: 'image', mediaObjectId: 'reference_1', alt: 'reference.png' }])
  await input.fill('接下来调整镜头运动')
  release!()
  await expect(conversation.getByTestId('style-change-card')).toBeVisible()
  await expect(input).toHaveValue('接下来调整镜头运动')
  const messageImage = conversation.getByRole('button', { name: 'reference.png', exact: true })
  await messageImage.hover()
  await page.mouse.wheel(0, -100)
  await page.waitForTimeout(350)
  await expect(page.locator('[data-slot=hover-card-content]')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await messageImage.click()
  await expect(page.getByRole('dialog').getByRole('img', { name: 'reference.png' })).toBeVisible()
  await page.getByRole('button', { name: '关闭媒体查看器', exact: true }).click()
  await expect(messageImage).toBeFocused()
  await messageImage.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(state.errors).toEqual([])
})


test('style selection tools dismiss on collapse and blur and a closed context does not leave a floating button', async ({ page }) => {
  await open(page, 'styled')
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const summary = page.locator('textarea[data-style-field="summary"]'), toolbar = page.getByTestId('style-selection-toolbar')
  await summary.focus(); await summary.press('Control+a')
  await expect(toolbar).toBeVisible()
  await summary.press('ArrowRight')
  await expect(toolbar).toHaveCount(0)
  await summary.press('Control+a')
  await expect(toolbar).toBeVisible()
  await page.getByTestId('studio-conversation-pane').getByRole('textbox').click()
  await expect(toolbar).toHaveCount(0)
  await summary.focus(); await summary.press('Control+a')
  await toolbar.getByRole('button', { name: '改写选区', exact: true }).click()
  await expect(page.getByTestId('style-selection-context')).toBeVisible()
  await expect(toolbar).toHaveCount(0)
  await page.getByTestId('style-selection-dialog').getByRole('button', { name: '关闭智能体对话', exact: true }).click()
  await expect(page.getByTestId('style-selection-context')).toHaveCount(0)
  await expect(toolbar).toHaveCount(0)
  await expect(page.getByTestId('style-selection-trigger')).toHaveCount(0)
})

test('formatted and combined style views edit the same content under fixed headings and copy the canonical document', async ({ page }) => {
  const state = await open(page, 'styled')
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { document.documentElement.dataset.copiedStyle = text } } }))
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const result = page.getByTestId('studio-result-pane')
  await result.locator('textarea[data-style-field="summary"]').fill('低饱和暖色，保留自然肤色。')
  await result.getByRole('button', { name: '合并文本', exact: true }).click()
  await expect(result.getByTestId('style-document-editor')).toHaveAttribute('data-view', 'combined')
  await expect(result.locator('textarea[data-style-field="summary"]')).toHaveValue('低饱和暖色，保留自然肤色。')
  const image = result.locator('textarea[data-style-field="imagePrompt"]')
  await image.focus(); await image.press('Control+a'); await image.fill('柔和自然光。\n保留材质纹理。')
  await expect(result.getByRole('heading', { name: '## 项目风格', exact: true })).toBeVisible()
  await expect(result.getByRole('heading', { name: '## 画面风格', exact: true })).toBeVisible()
  await result.getByRole('button', { name: '复制全文', exact: true }).click()
  const copied = await page.evaluate(() => document.documentElement.dataset.copiedStyle)
  expect(copied).toContain('## 项目风格\n\n低饱和暖色，保留自然肤色。')
  expect(copied).toContain('## 画面风格\n\n柔和自然光。\n保留材质纹理。')
  expect(copied).toContain('## 镜头与动态\n\nSlow camera')
  await result.getByRole('button', { name: '格式化', exact: true }).click()
  await expect(image).toHaveValue('柔和自然光。\n保留材质纹理。')
  await expect(result.locator('textarea')).toHaveCount(6)
  expect(await result.locator('h3').evaluateAll(headings => headings.every(heading => !(heading as HTMLElement).isContentEditable))).toBe(true)
  await page.screenshot({ path: 'output/studio-style-formatted-v2.png', fullPage: true })
  await result.getByRole('button', { name: '合并文本', exact: true }).click()
  await page.screenshot({ path: 'output/studio-style-combined-v2.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(result.getByRole('button', { name: '合并文本', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(state.errors).toEqual([])
})

test('an existing style without earlier revisions has an honest readable baseline and subsequent full-text diffs', async ({ page }) => {
  const state = await open(page, 'styled')
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  await page.getByRole('button', { name: '风格版本历史', exact: true }).click()
  const history = page.getByRole('dialog').filter({ hasText: '风格版本历史' })
  await expect(history.getByText('v1 · 当前保存版本', { exact: true })).toBeVisible()
  await expect(history.getByTestId('style-history-text')).toContainText('## 项目风格')
  await expect(history.getByTestId('style-history-text')).toContainText('自然电影感')
  await expect(history.getByText(/更早的对话未记录前后快照/)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('textarea[data-style-field="summary"]').fill('克制电影感')
  await expect(page.getByTestId('studio-result-pane').getByText('已自动保存', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '风格版本历史', exact: true }).click()
  await expect(history.getByText('v1 → v2', { exact: true })).toBeVisible()
  await expect(history.getByText('自然电影感', { exact: false }).first()).toBeVisible()
  await expect(history.getByText('克制电影感', { exact: false }).first()).toBeVisible()
  await history.getByRole('button', { name: '完整文本', exact: true }).click()
  await expect(history.getByTestId('style-history-text')).toContainText('## 画面风格')
  await expect(history.getByTestId('style-history-text')).toContainText('Soft daylight')
  expect(state.errors).toEqual([])
})

test('long existing styles keep the previous whole-style response out of the selection popup', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const state = await open(page, 'styled')
  const summary = '基调为日式热血动漫，赛璐璐上色与能量特效结合。主色以冷蓝与钢灰为基础，辅以金色高光；保留自然肤色、暗部层次与材质纹理。'
  const image = '干净黑线与轻描边，冷蓝与钢灰主色。日景硬光，室内中性柔光；夜景冷色边光，保留空间层次。构图强调低角度威压与明确焦点，角色和场景信息清晰。'
  await page.route('**/api/agent/style-profile?**', route => route.fulfill({ json: { item: { id: 'style_1', accountId: 'account_1', scope: { type: 'project', id: 'project_1' }, summary: summary.repeat(3), image: { prompt: image.repeat(3), negativePrompt: '避免写实照片、过曝、塑料肤质和压缩噪点。' }, video: { prompt: '镜头与人物运动相互配合，保持曝光与白平衡稳定。低角度镜头强化威压，动作中只保留少量运动模糊。'.repeat(4), negativePrompt: '避免闪烁、面部漂移与服饰变化。' }, referenceNotes: ['参考原稿的统一色彩与材质。'], version: 1, createdAt: now, updatedAt: now } } }))
  await page.route('**/api/chat/threads/style_thread/messages*', route => route.fulfill({ json: { items: [{ id: 'legacy_style_answer', accountId: 'account_1', threadId: 'style_thread', role: 'assistant', status: 'sent', orderIndex: 1, createdAt: now, updatedAt: now, parts: [{ type: 'text', text: `风格概述：${summary.repeat(3)}\n图像风格\n\`\`\`text\n${image.repeat(3)}\n\`\`\`` }] }] } }))
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  await expect(page.getByTestId('style-legacy-response')).toBeVisible()
  await expect(page.getByTestId('style-legacy-response')).not.toHaveAttribute('open')
  const field = page.locator('textarea[data-style-field="summary"]')
  await expect(field).toHaveValue(summary.repeat(3))
  await page.screenshot({ path: 'output/studio-style-long-formatted.png', fullPage: true })
  await field.focus(); await field.press('Home'); await field.press('Shift+End')
  await expect(page.getByTestId('style-selection-toolbar')).toBeVisible()
  await page.screenshot({ path: 'output/studio-style-selection-toolbar.png', fullPage: true })
  await page.getByTestId('style-selection-toolbar').getByRole('button', { name: '讨论选区', exact: true }).click()
  await expect(page.getByTestId('style-selection-context')).toBeVisible()
  await expect(page.getByTestId('style-selection-dialog')).toBeVisible()
  await expect(page.getByTestId('style-selection-dialog').getByTestId('style-legacy-response')).toHaveCount(0)
  await expect(page.getByTestId('style-legacy-response')).toHaveCount(1)
  await page.screenshot({ path: 'output/studio-style-selection-popup.png', fullPage: true })
  expect(state.errors).toEqual([])
})

test('ending the selection context while a request is pending does not reopen it when the reply arrives', async ({ page }) => {
  const state = await open(page, 'styled')
  let release: (() => void) | undefined
  await page.route('**/api/chat/threads/style_selection_*/messages', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    await new Promise<void>(resolve => { release = resolve })
    return route.fallback()
  })
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const summary = page.locator('textarea[data-style-field="summary"]')
  await summary.focus(); await summary.press('Control+a')
  await page.getByTestId('style-selection-toolbar').getByRole('button', { name: '讨论选区', exact: true }).click()
  const conversation = page.getByTestId('style-selection-dialog')
  await conversation.getByRole('textbox').fill('这个方向如何？')
  await conversation.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect.poll(() => Boolean(release)).toBe(true)
  await conversation.getByRole('button', { name: '关闭智能体对话', exact: true }).click()
  release!()
  await expect(page.getByTestId('studio-conversation-pane').getByText('可以加强画面层次，同时保留自然光。')).toHaveCount(0)
  await expect(page.getByTestId('style-selection-context')).toHaveCount(0)
  await expect(page.getByTestId('style-selection-toolbar')).toHaveCount(0)
  await expect(page.getByTestId('studio-primary-action')).toBeEnabled()
  await summary.focus(); await summary.press('Control+a')
  await page.getByTestId('style-selection-toolbar').getByRole('button', { name: '讨论选区', exact: true }).click()
  await expect(conversation.getByText('可以加强画面层次，同时保留自然光。')).toBeVisible()
  expect(state.errors).toEqual([])
})

test('a style selection keeps production locked until its streamed rewrite settles, even with the popup closed', async ({ page }) => {
  const state = await open(page, 'styled')
  let socket: WebSocketRoute | undefined
  let transcript: ChatMessage[] = []
  await page.routeWebSocket('**/api/chat/threads/style_selection_*/events', value => { socket = value })
  await page.route('**/api/chat/threads/style_selection_*/messages*', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: transcript } })
    const user: ChatMessage = { id: 'stream_user', accountId: 'account_1', threadId: 'style_selection_1', role: 'user', status: 'sent', parts: route.request().postDataJSON().parts, orderIndex: 0, createdAt: now, updatedAt: now }
    transcript = [user, { ...user, id: 'stream_answer', role: 'assistant', status: 'streaming', parts: [{ type: 'text', text: '' }], orderIndex: 1 }]
    return route.fulfill({ json: { item: user } })
  })
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const summary = page.locator('textarea[data-style-field="summary"]'), popup = page.getByTestId('style-selection-dialog')
  await summary.focus(); await summary.press('Control+a')
  await page.getByTestId('style-selection-toolbar').getByRole('button', { name: '改写选区', exact: true }).click()
  await popup.getByRole('textbox').fill('改为硬派美漫')
  await popup.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(popup.getByRole('textbox')).toHaveValue('')
  await expect(popup.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled()
  await expect(summary).toBeDisabled()
  await popup.getByRole('button', { name: '关闭智能体对话', exact: true }).click()
  await expect(page.getByTestId('studio-primary-action')).toBeDisabled()
  await expect(page.getByRole('button', { name: '4. 剧集制作', exact: true })).toBeDisabled()
  state.saveStyle({ summary: '硬派美漫' }, 'ai')
  transcript[1] = { ...transcript[1]!, status: 'sent', parts: [{ type: 'text', text: '已改为硬派美漫。' }, { type: 'style_change', profileId: 'style_1', fromVersion: 1, toVersion: 2, changed: ['summary'] }] }
  await expect.poll(() => Boolean(socket)).toBe(true)
  socket!.send(JSON.stringify({ id: 'selection_finished', type: 'chat.message.updated', threadId: 'style_selection_1', createdAt: now, message: transcript[1] }))
  await expect(summary).toHaveValue('硬派美漫')
  await expect(popup).toHaveCount(0)
  await expect(page.getByTestId('studio-primary-action')).toBeEnabled()
  await expect(page.getByRole('button', { name: '4. 剧集制作', exact: true })).toBeEnabled()
  await summary.focus(); await summary.press('Control+a')
  await page.getByTestId('style-selection-toolbar').getByRole('button', { name: '讨论选区', exact: true }).click()
  await expect(popup.getByText('已改为硬派美漫。')).toBeVisible()
  await expect(popup.getByRole('button', { name: '查看本次变更', exact: true })).toBeVisible()
  expect(state.selectionThreads).toHaveLength(1)
  expect(state.errors).toEqual([])
})

test('the mobile style popup stays in the viewport and retries its own failed thread creation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await open(page, 'styled')
  let attempts = 0
  await page.route('**/api/chat/threads', route => {
    if (route.request().method() === 'POST' && route.request().postDataJSON().purpose === 'document_selection' && ++attempts === 1) {
      return route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', message: '暂时无法创建选区对话' } } })
    }
    return route.fallback()
  })
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const summary = page.locator('textarea[data-style-field="summary"]'), popup = page.getByTestId('style-selection-dialog')
  await summary.focus(); await summary.press('Control+a')
  await page.getByTestId('style-selection-toolbar').getByRole('button', { name: '讨论选区', exact: true }).click()
  await popup.getByRole('textbox').fill('如何突出美漫质感？')
  await expect(popup.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled()
  await popup.getByRole('button', { name: '重试', exact: true }).click()
  await expect(popup.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled()
  const box = (await popup.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  expect(box.y + box.height).toBeLessThanOrEqual(844)
  await popup.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(popup.getByText('可以加强画面层次，同时保留自然光。')).toBeVisible()
  await expect(summary).toHaveValue('自然电影感')
  expect(state.selectionThreads).toHaveLength(1)
  expect(state.selectionRequests[0]).toMatchObject({ threadId: 'style_selection_1', runIntent: { action: 'discuss' } })
  await page.screenshot({ path: 'output/studio-style-selection-mobile.png', fullPage: true })
  expect(state.errors).toEqual([])
})

test('confirmation updates one result card even when numbering creates a new document version, including reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const state = await open(page)
  const list = page.getByRole('navigation', { name: '剧本批次' })
  const cards = page.getByTestId('studio-split-draft-card')
  await list.getByRole('button', { name: /第 2 批剧本/ }).click()
  await expect(cards).toHaveCount(1)
  await page.getByTestId('studio-confirm-split').click()
  await expect(cards).toHaveCount(1)
  await expect(cards).toHaveAttribute('data-result-state', 'confirmed')
  await expect(cards).toHaveAttribute('data-split-version', '1')
  await expect(page.getByTestId('studio-result-pane').getByText('v2', { exact: true })).toBeVisible()
  await page.reload()
  await list.getByRole('button', { name: /第 2 批剧本/ }).click()
  await expect(cards).toHaveCount(1)
  await expect(cards).toHaveAttribute('data-result-state', 'confirmed')
  await expect(page.getByTestId('studio-confirm-split')).toHaveCount(0)
  await expect(page.getByTestId('studio-script-source').locator('[data-slate-editor]')).toContainText('甲：这是第 2 批的正文。')
  await page.screenshot({ path: 'output/studio-split-confirmed-v2.png', fullPage: true })
  expect(state.requests).toHaveLength(1)
  expect(state.errors).toEqual([])
})

test('live split progress uses one vertical timeline and queued batches do not inherit another run', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const state = await open(page, 'live')
  const list = page.getByRole('navigation', { name: '剧本批次' })
  await list.getByRole('button', { name: /第 2 批剧本/ }).click()
  const progress = page.getByTestId('studio-split-progress')
  await expect(progress).toHaveCount(1)
  await expect(page.getByTestId('studio-conversation-pane').getByText('请规范第 2 批剧本，保留台词和现有分集。', { exact: true })).toBeVisible()
  await expect(progress.getByRole('listitem').filter({ hasText: '识别分集边界' })).toHaveAttribute('aria-current', 'step')
  const rows = progress.getByRole('list', { name: '处理进度' }).getByRole('listitem')
  const bounds = await Promise.all(Array.from({ length: 4 }, (_, index) => rows.nth(index).boundingBox()))
  for (let i = 1; i < bounds.length; i++) {
    expect(bounds[i]!.y).toBeGreaterThan(bounds[i - 1]!.y)
    expect(bounds[i]!.x).toBe(bounds[0]!.x)
  }
  await expect(page.getByTestId('studio-action-bar').getByRole('button', { name: /正在处理/ })).toHaveCount(0)
  await expect(progress.getByText('处理详情', { exact: false })).toHaveCount(0)
  await page.screenshot({ path: 'output/studio-split-timeline-v2.png', fullPage: true })
  await list.getByRole('button', { name: /第 3 批剧本/ }).click()
  await expect(progress.locator('header').getByText('等待处理', { exact: true })).toBeVisible()
  await expect(list.getByRole('button', { name: /第 3 批剧本/ })).toContainText('等待处理')
  await expect(progress.locator('[aria-current="step"]')).toHaveCount(0)
  await expect(progress.getByText(/已处理.*秒/)).toHaveCount(0)
  expect(state.errors).toEqual([])
})

test('comparing a confirmed AI turn opens its own before/after diff, not the later confirmation version', async ({ page }) => {
  const state = await open(page)
  await page.getByTestId('studio-confirm-split').click()
  await page.getByTestId('studio-split-draft-card').getByRole('button', { name: '对比本轮调整', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: '修改前版本' })).toHaveAttribute('data-value', '0')
  await expect(dialog.getByRole('combobox', { name: '修改后版本' })).toHaveAttribute('data-value', '1')
  await expect(dialog.getByText('乙：分集调整后的下一场。', { exact: false }).first()).toBeVisible()
  expect(state.comparisons.at(-1)).toEqual({ id: 'doc_1', from: 0, to: 1 })
  expect(state.errors).toEqual([])
})

test('a historical model_not_found chat failure links to account model preferences', async ({ page }) => {
  const state = await open(page, 'styled')
  await page.route('**/api/chat/threads/style_thread/messages*', route => route.fulfill({ json: { items: [{
    id: 'missing_model_reply', accountId: 'account_1', threadId: 'style_thread', role: 'assistant', status: 'sent', orderIndex: 0, createdAt: now, updatedAt: now,
    parts: [{ type: 'error', code: 'AI_PROVIDER_UNAVAILABLE', messageKey: 'chat_error_ai_provider_unavailable', message: 'private upstream message',
      params: { httpStatus: 503, providerCode: 'model_not_found' } }],
  }] } }))
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const conversation = page.getByTestId('studio-conversation-pane')
  await expect(conversation.getByText('当前 AI 服务找不到所选模型。请前往账户模型偏好，选择可用模型后重试。', { exact: true })).toBeVisible()
  await expect(conversation.getByText('private upstream message')).toHaveCount(0)
  await expect(conversation.getByRole('link', { name: '前往模型偏好' })).toHaveAttribute('href', '/account/agent')
  await page.screenshot({ path: 'temp/ai-call-resilience/studio-model-not-found.png' })
  expect(state.errors).toEqual([])
})

test('chat discovers a newly submitted task when its socket sends no creation or completion events', async ({ page }) => {
  const state = await open(page, 'styled')
  let transcript: ChatMessage[] = []
  let submissions = 0
  await page.route('**/api/chat/threads/style_thread/messages*', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: transcript } })
    submissions++
    const user: ChatMessage = { id: 'no_socket_user', accountId: 'account_1', threadId: 'style_thread', role: 'user',
      status: 'sent', orderIndex: 0, parts: route.request().postDataJSON().parts, createdAt: now, updatedAt: now }
    transcript = [user, { ...user, id: 'no_socket_reply', role: 'assistant', status: 'streaming', orderIndex: 1,
      parts: [{ type: 'text', text: '开始校对风格。' }], generation: { runId: 'no_socket_run', attempt: 1 } }]
    return route.fulfill({ json: { item: user } })
  })
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const conversation = page.getByTestId('studio-conversation-pane')
  await conversation.getByRole('textbox').fill('请检查风格。')
  await conversation.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(conversation.getByText('开始校对风格。', { exact: true })).toBeVisible()
  transcript[1] = { ...transcript[1]!, status: 'sent', parts: [{ type: 'text', text: '校对完成。' }] }
  await expect(conversation.getByText('校对完成。', { exact: true })).toBeVisible({ timeout: 15_000 })
  expect(submissions).toBe(1)
  expect(state.errors).toEqual([])
})

test('chat recovers a missed final socket event after a transient status read failure', async ({ page }) => {
  const state = await open(page)
  let completed = false
  let failedRead = false
  let reads = 0
  await page.route('**/api/chat/threads/script_thread/messages*', route => {
    expect(route.request().method()).toBe('GET')
    reads++
    if (completed && !failedRead) {
      failedRead = true
      return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Temporary read failure' } } })
    }
    return route.fulfill({ json: { items: [{
      id: 'polling_reply', accountId: 'account_1', threadId: 'script_thread', role: 'assistant',
      status: completed ? 'sent' : 'streaming', orderIndex: 1, createdAt: now, updatedAt: now,
      generation: { runId: 'polling_run', attempt: 1 },
      parts: [{ type: 'text', text: completed ? '已收到完整质检结果。' : '正在执行质检。' }],
      runTimeline: { messageId: 'polling_reply', runId: 'polling_run', threadId: 'script_thread', updatedAt: now, steps: [
        { stepId: 'document.prepare', kind: 'chain', state: 'complete', sequence: 1, eventSequence: 1, startedAt: now, data: { batchId: 'batch_1' } },
      ] },
    }] } })
  })
  // The fixture socket stays open and sends no completion; GET polling must recover it.
  await page.reload()
  await expect(page.getByText('正在执行质检。', { exact: true })).toBeVisible()
  completed = true
  await expect(page.getByText('已收到完整质检结果。', { exact: true })).toBeVisible({ timeout: 20_000 })
  expect(failedRead).toBe(true)
  expect(reads).toBeGreaterThanOrEqual(3)
  expect(state.requests).toHaveLength(0)
  expect(state.errors).toEqual([])
})

test('durable progress stays visible when a restored streaming message has no scope or timeline yet', async ({ page }) => {
  const state = await open(page, 'running')
  await page.route('**/api/chat/threads/script_thread/messages', route => route.fulfill({ json: { items: [
    { id: 'message_2', accountId: 'account_1', threadId: 'script_thread', role: 'assistant', status: 'streaming', parts: [{ type: 'text', text: '' }], orderIndex: 1, createdAt: now, updatedAt: now },
  ] } }))
  await page.reload()
  await page.getByRole('navigation', { name: '剧本批次' }).getByRole('button', { name: /第 2 批剧本/ }).click()
  await expect(page.getByTestId('studio-split-progress')).toHaveCount(1)
  await expect(page.getByTestId('studio-split-progress')).toContainText('处理已超时')
  await expect(page.getByTestId('studio-split-progress').getByRole('button', { name: '取消当前处理' })).toBeVisible()
  expect(state.errors).toEqual([])
})

test('studio style images refresh expired redirects in the rail and library and recover when switching previews', async ({ page, context }) => {
  const state = await open(page, 'styled')
  await context.addCookies([{ name: 'mina_session', value: 'viewer', url: 'http://127.0.0.1:3119' }])
  const item: StyleLibraryItem = {
    id: 'style_preview', slug: 'ink', name: '水墨电影', summary: '克制的水墨画面',
    image: { prompt: 'Ink wash' }, video: { prompt: 'Slow camera' }, referenceNotes: [],
    tags: [], status: 'published', visible: true, sortOrder: 0, createdAt: now, updatedAt: now,
    media: ['cover', 'unavailable', 'preview'].map((id, index) => ({
      id, role: index === 0 ? 'cover' as const : 'preview' as const,
      url: `/api/style-library/style_preview/media/${id}`,
    })),
  }
  await page.route(url => /^\/api\/style-library\/?$/.test(url.pathname), route => route.fulfill({ json: { items: [item] } }))
  await page.route('**/api/style-library/tags', route => route.fulfill({ json: { items: [] } }))
  const requests: URL[] = []
  await page.route(url => url.pathname.startsWith('/api/style-library/style_preview/media/'), async route => {
    const request = route.request(), url = new URL(request.url())
    requests.push(url)
    expect(request.headers()['authorization']).toBeUndefined()
    expect(await request.headerValue('cookie')).toContain('mina_session=viewer')
    if (url.pathname.endsWith('/unavailable')) return route.fulfill({ status: 404 })
    if (!url.searchParams.has('_r')) return route.fulfill({ status: 403 })
    return route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64"><rect width="96" height="64"/></svg>',
    })
  })
  await page.getByRole('button', { name: '3. 风格绑定', exact: true }).click()
  const rail = page.locator('section[aria-labelledby="style-template-heading"]')
  await expect.poll(() => rail.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(96)
  await expect(rail.locator('img')).toHaveAttribute('src', /\/style-library\/style_preview\/media\/cover\?_r=1$/)
  await page.getByRole('button', { name: '全部风格', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '选择风格模板' })
  await expect.poll(() => dialog.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(96)
  const card = dialog.getByRole('button', { name: '应用风格：水墨电影', exact: true }).locator('..')
  await card.hover()
  await card.getByRole('button', { name: '查看下一组预览图', exact: true }).click()
  await expect(card.getByTestId('style-image-placeholder')).toBeVisible()
  expect(requests.filter(url => url.pathname.endsWith('/unavailable')).map(url => url.searchParams.get('_r'))).toEqual([null, '1', '2'])
  await card.getByRole('button', { name: '查看下一组预览图', exact: true }).click()
  await expect.poll(() => card.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(96)
  await expect(card.locator('img')).toHaveAttribute('src', /\/media\/preview\?_r=1$/)
  await expect(card.getByTestId('style-image-placeholder')).toHaveCount(0)
  await card.getByRole('button', { name: '查看下一组预览图', exact: true }).click()
  await expect.poll(() => card.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(96)
  await expect(card.locator('img')).toHaveAttribute('src', /\/media\/cover\?_r=1$/)
  expect(state.errors).toEqual([])
})

test('model preferences follow the account and editing a followed setting pins it in place', async ({ page }) => {
  const state = await open(page, 'complete')
  await page.getByRole('button', { name: '2. 模型偏好', exact: true }).click()
  await expect(page.getByRole('heading', { name: '本剧的模型偏好' })).toBeVisible()
  const image = page.getByRole('combobox', { name: '图片模型', exact: true })
  const video = page.getByRole('combobox', { name: '视频模型', exact: true })
  await expect(image).toContainText('跟随账号默认')
  await expect(image).toContainText('Seedream 5.0')
  // A followed kind still shows the settings it inherits.
  await expect(page.getByRole('combobox', { name: '视频分辨率', exact: true })).toHaveText('720p')
  await expect(page.getByText('当前跟随上一级；修改任一参数会改为单独设置。')).toHaveCount(2)
  await page.screenshot({ path: 'temp/studio-models-follow.png', fullPage: true })

  await page.getByRole('combobox', { name: '视频分辨率', exact: true }).click()
  await page.getByRole('option', { name: '1080p', exact: true }).click()
  await expect.poll(() => state.layerRequests.at(-1)).toMatchObject({ imageDefaults: null, videoDefaults: { model: 'seedance', resolution: '1080p' } })
  await expect(video).toHaveText('Seedance 2.0')

  await video.click()
  await page.getByRole('option', { name: 'Veo 3.1 google::veo', exact: true }).click()
  await expect(page.getByRole('button', { name: '8 秒', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => state.layerRequests.at(-1)).toMatchObject({ imageDefaults: null, videoDefaults: { providerName: 'google', model: 'veo', defaultDurationSeconds: 8 } })
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'temp/studio-models-pinned.png', fullPage: true })

  await video.click()
  await page.getByRole('option', { name: /跟随账号默认/ }).click()
  await expect.poll(() => state.layerRequests.at(-1)).toEqual({ imageDefaults: null, videoDefaults: null })
  await expect(page.getByTestId('studio-primary-action')).toHaveText('下一步：风格绑定')
  expect(state.errors).toEqual([])
})
