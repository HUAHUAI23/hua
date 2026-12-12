import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { fulfillCheckpointFixture } from './helpers/checkpoint-fixture'
import { scriptDocumentSummaries, scriptDocumentSummary } from './helpers/script-document-summaries'

test('independent live progress updates without invalidating manuscripts or advancing reconnect cursors', async ({ page }) => {
  const sockets: WebSocketRoute[] = [], urls: string[] = []
  let documentReads = 0
  await page.routeWebSocket(url => url.pathname.includes('/scripts/script-recovery-test/events'), socket => { sockets.push(socket); urls.push(socket.url()) })
  await page.route('**/api/scripts/script-recovery-test/documents', route => { documentReads++; return route.fulfill({ json: { items: [] } }) })
  await page.goto('/src/test-harnesses/recovery/index.html?events')
  await expect.poll(() => sockets.length).toBe(1)
  const event = { id: 'key-42', scriptId: 'script-recovery-test', sequence: 42, type: 'step.started', payload: { stepRunId: 'step', stepTitle: 'Current draft' }, createdAt: '2026-10-16T00:00:00.000Z' }
  sockets[0]!.send(JSON.stringify(event))
  await expect(page.getByTestId('retained-process')).toContainText('Current draft')
  // A step starting changes run state, not manuscripts: only the mount read the list.
  await expect.poll(() => documentReads).toBe(1)
  const reads = documentReads
  const progress = (time: number, finished = false) => ({ ...event, id: `progress-${time}-${finished}`, type: 'stream.progress', sequence: 0,
    payload: { phase: 'model_progress', stepRunId: 'step', modelCallId: 'call', modelState: 'text', modelCallStartedAt: 100,
      modelObservedAt: time, modelTextCharacters: time, modelProgressEvents: time, modelReasoningEvents: 0, modelCallFinished: finished } })
  sockets[0]!.send(JSON.stringify(progress(101)))
  await expect(page.getByTestId('progress-observations')).toContainText('"modelTextCharacters":101')
  sockets[0]!.send(JSON.stringify(progress(102, true)))
  sockets[0]!.send(JSON.stringify(progress(103)))
  await expect(page.getByTestId('progress-observations')).toContainText('"modelCallFinished":true')
  expect(documentReads).toBe(reads)
  await sockets[0]!.close({ code: 1012, reason: 'Isolated progress reconnect' })
  await expect.poll(() => sockets.length).toBe(2)
  expect(new URL(urls[1]!).searchParams.get('sinceSequence')).toBe('42')
  sockets[1]!.send(JSON.stringify(progress(102, true)))
  sockets[1]!.send(JSON.stringify({ ...event, id: 'key-43', sequence: 43, payload: { stepTitle: 'Completed draft' } }))
  await expect(page.getByTestId('retained-process')).toContainText('Completed draft')
})

test('expired event replay replaces old process details, preserves manuscripts and reconnects with the new cursor', async ({ page }) => {
  const sockets: WebSocketRoute[] = [], urls: string[] = []
  let documentReads = 0
  await page.routeWebSocket(url => url.pathname.includes('/scripts/script-recovery-test/events'), socket => {
    sockets.push(socket); urls.push(socket.url())
  })
  const at = '2026-10-16T00:00:00.000Z'
  const manuscript = { id: 'document', accountId: 'account-one', scriptId: 'script-recovery-test',
    docType: 'episode_screenplay', title: '正文', content: '作者的正式稿件保持可用', version: 2,
    actorType: 'human', changeKind: 'manual', createdAt: at, updatedAt: at }
  await page.route('**/api/scripts/script-recovery-test/documents', route => {
    documentReads++
    return route.fulfill({ json: { items: [scriptDocumentSummary(manuscript)] } })
  })
  await page.route('**/api/script-documents/document', route => route.fulfill({ json: { item: manuscript } }))
  await page.goto('/src/test-harnesses/recovery/index.html?events')
  await expect.poll(() => sockets.length).toBe(1)
  const event = (sequence: number, stepTitle: string) => ({ id: `event-${sequence}`, scriptId: 'script-recovery-test',
    sequence, type: 'step.started', payload: { stepTitle }, createdAt: at })
  sockets[0]!.send(JSON.stringify(event(100, '应当到期隐藏的过程')))
  await expect(page.getByTestId('retained-process')).toContainText('应当到期隐藏的过程')
  const readsBeforeReset = documentReads
  sockets[0]!.send(JSON.stringify({ ...event(4, ''), type: 'stream.reset', payload: { streamEpoch: 'new-epoch', replayFloor: 3,
    events: [event(1, '仍在保存期内的结果'), { ...event(2, '另一个剧本的内容'), scriptId: 'another-script' }] } }))
  await expect(page.getByTestId('retained-process')).toHaveText('仍在保存期内的结果')
  await expect(page.getByTestId('current-manuscript')).toHaveText('作者的正式稿件保持可用')
  await expect.poll(() => documentReads > readsBeforeReset).toBe(true)
  sockets[0]!.send(JSON.stringify(event(5, '恢复后的新状态')))
  await expect(page.getByTestId('retained-process')).toContainText('恢复后的新状态')
  await sockets[0]!.close({ code: 1012, reason: 'Isolated reconnect test' })
  await expect.poll(() => sockets.length).toBe(2)
  const query = new URL(urls[1]!).searchParams
  expect(query.get('sinceSequence')).toBe('5')
  expect(query.get('streamEpoch')).toBe('new-epoch')
  expect(query.get('replayFloor')).toBe('3')
})

for (const scenario of ['confirm', 'lost_reopen_response', 'restore_final', 'resume_ready'] as const) test(`recovery flows into subsequent stages without a reopen dialog: ${scenario}`, async ({ page }, testInfo) => {
  const now = '2026-09-23T00:00:00.000Z', scriptId = 'natural-recovery'
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'test@example.com', role: 'user', createdAt: now, updatedAt: now } }
  await page.addInitScript(value => { localStorage.setItem('mina.auth.session', JSON.stringify(value)); localStorage.setItem('mina.locale', 'en') }, auth)
  await page.routeWebSocket(url => url.pathname.includes(`/scripts/${scriptId}/events`), () => {})
  await page.setViewportSize({ width: scenario === 'confirm' ? 390 : 1440, height: scenario === 'confirm' ? 844 : 960 })
  const runs: any[] = [1, 2, 3, 4].map(stage => ({ id: `stage-${stage}`, accountId: 'account', scriptId, stage, step: stage <= 2 ? 1 : 6, attempt: 0,
    status: stage === 1 ? 'stage_done' : stage === 2 ? 'awaiting_checkpoint' : 'needs_rebase',
    ...(stage >= 3 ? { cursorFrom: 1, cursorTo: stage === 3 ? 5 : 1 } : {}),
    ...(stage === 2 ? { pendingStepRunId: 'pending-2', allowedActions: ['confirm'] } : {}), stateRevision: 8, updatedAt: now }))
  const names = ['Synopsis', 'Outline', 'Episode outlines', 'Episode scripts']
  if (scenario === 'resume_ready') Object.assign(runs[1], { status: 'stage_done', pendingStepRunId: undefined })
  const script = { id: scriptId, accountId: 'account', title: 'Recovery flow', locale: 'en', batchSize: 5, totalEpisodes: 5, status: 'drafting', createdAt: now, updatedAt: now }
  const episodes = Array.from({ length: 5 }, (_, index) => ({ id: `ep-${index + 1}`, scriptId, accountId: 'account', number: index + 1, title: `Episode ${index + 1}`, createdAt: now, updatedAt: now }))
  const reopened: Array<{ stage: number; input: any }> = [], generated: number[] = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const checkpoint = { id: 'final-outline', accountId: 'account', scriptId, stageRunId: 'stage-2', stage: 2, sequence: 2, kind: 'commit', parentId: null, stepRunId: 'old-step', restoredFromId: null,
    cursorFrom: 0, cursorTo: 0, ownedDocumentIds: [], beforeDocuments: [], afterDocuments: [], label: { stageTitle: 'Outline', stepTitle: 'Complete outline', step: 1, finalized: true },
    resumeState: { step: 1, cursorFrom: 0, cursorTo: 0, status: 'stage_done' }, inputBaseline: { playbookVersionTag: 'v3', validationConfigId: null }, createdAt: now }
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname, method = route.request().method(), stage = Number(path.match(/\/stages\/(\d+)/)?.[1])
    const run = runs[stage - 1]
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    if (path.endsWith('/overview')) return route.fulfill({ json: { item: { script, episodes, documents: [], stages: runs.map(item => ({ ...item, title: names[item.stage - 1], totalSteps: 1,
      docTypes: [['synopsis_package', 'outline_package', 'episode_beatsheet', 'episode_screenplay'][item.stage - 1]!], ...(item.stage >= 3 ? { batchSize: item.stage === 3 ? 5 : 1 } : {}), steps: [{ no: 1, title: `Write ${names[item.stage - 1]}` }] })) } } })
    if (path.endsWith('/checks')) return route.fulfill({ json: { stageRun: run, current: null, round: null, config: null, stale: false } })
    if (path.includes('/checkpoints')) return fulfillCheckpointFixture(route, [checkpoint], checkpoint.id)
    if (path.endsWith('/rollback/preview')) return route.fulfill({ json: { previewToken: 'restore-final', checkpointId: checkpoint.id, expectedStateRevision: 8, expiresAt: '2099-01-01T00:00:00.000Z',
      resumeState: checkpoint.resumeState, canRestore: true, conflicts: [], documents: [], drafts: [], downstreamStages: [3, 4] } })
    if (path.endsWith('/rollback')) {
      Object.assign(runs[1], { status: 'stage_done', pendingStepRunId: undefined, stateRevision: 9 })
      return route.fulfill({ json: { stageRun: runs[1], documents: [], checkpoint: { ...checkpoint, kind: 'restore', restoredFromId: checkpoint.id } } })
    }
    if (path.endsWith('/advance')) {
      expect(route.request().postDataJSON().decision).toBe('confirm')
      Object.assign(run, { status: 'stage_done', pendingStepRunId: undefined, stateRevision: run.stateRevision + 1 })
      return route.fulfill({ json: { item: run } })
    }
    if (path.endsWith('/reopen/preview')) return route.fulfill({ json: { fingerprint: 'a'.repeat(64), expectedStateRevision: run.stateRevision, expectedPendingStepRunId: null,
      stage, toStep: 1, cursorFrom: 1, cursorTo: stage === 3 ? 5 : 1, documents: [], steps: [], drafts: [], downstreamStages: stage === 3 ? [4] : [] } })
    if (path.endsWith('/reopen')) {
      const input = route.request().postDataJSON()
      reopened.push({ stage, input })
      expect(input.toStep).toBe(1)
      Object.assign(run, { step: 1, status: 'running', stateRevision: 9 })
      if (scenario === 'lost_reopen_response' && reopened.length === 1) return route.fulfill({ status: 503, json: { error: { code: 'LOST_RESPONSE', message: 'Lost response' } } })
      return route.fulfill({ json: { item: run } })
    }
    if (path.endsWith('/steps') && method === 'POST') {
      generated.push(stage)
      expect(route.request().postDataJSON().expectedStateRevision).toBe(9)
      Object.assign(run, { status: 'awaiting_checkpoint', stateRevision: 10, pendingStepRunId: `pending-${stage}`, allowedActions: ['confirm'] })
      return route.fulfill({ json: { stageRun: run, generation: { report: { title: 'Draft complete', sections: [] }, patches: [] } } })
    }
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto(`/script/${scriptId}?stage=stage_3`)
  const inactive = page.locator('[data-stage-status="needs_rebase"]')
  await expect(inactive).toHaveCount(2)
  await expect(inactive.first()).toHaveClass(/text-muted-foreground/)
  if (scenario === 'resume_ready') await expect(page.getByRole('button', { name: 'Continue writing', exact: true })).toBeEnabled()
  else await expect(page.getByRole('button', { name: 'Continue writing', exact: true })).toBeDisabled()
  await expect(page.locator('nav').filter({ has: page.getByText('Write Episode outlines', { exact: true }) }).locator('[aria-current="step"]')).toHaveCount(0)
  expect(reopened).toHaveLength(0)
  if (scenario === 'resume_ready') await page.getByRole('button', { name: 'Continue writing', exact: true }).click()
  else if (scenario === 'restore_final') {
    await page.getByRole('button', { name: 'Outline', exact: true }).click()
    await page.getByRole('button', { name: 'Checkpoints and restore' }).click()
    await page.getByRole('button', { name: 'Continue from this result…', exact: true }).click()
    await page.getByRole('button', { name: 'Restore and continue', exact: true }).click()
  } else {
    await page.getByRole('button', { name: 'Outline', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm and continue: Episode outlines', exact: true }).click()
  }
  if (scenario === 'lost_reopen_response') {
    await expect(page.getByRole('alert')).toContainText('interrupted')
    expect(generated).toHaveLength(0)
    await page.getByRole('button', { name: 'Continue to the next stage', exact: true }).click()
    expect(reopened[0]).toEqual(reopened[1])
  }
  await expect.poll(() => generated).toEqual([3])
  await expect.poll(() => new URL(page.url()).searchParams.get('stage')).toBe('stage_3')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(inactive).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('automatic-stage-continuation.png') })
  await page.getByRole('button', { name: 'Confirm and continue: Episode scripts', exact: true }).click()
  await expect.poll(() => generated).toEqual([3, 4])
  await expect.poll(() => new URL(page.url()).searchParams.get('stage')).toBe('stage_4')
  await expect(inactive).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(errors).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const targetStage of [2, 3]) test(`real workbench restoration navigates and sends to the restored stage ${targetStage}`, async ({ page }, testInfo) => {
  const now = '2026-09-05T00:00:00.000Z', scriptId = 'script-route-recovery'
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'test@example.com', role: 'user', createdAt: now, updatedAt: now } }
  await page.addInitScript(value => { localStorage.setItem('mina.auth.session', JSON.stringify(value)); localStorage.setItem('mina.locale', 'en') }, auth)
  await page.routeWebSocket(url => url.pathname.includes(`/scripts/${scriptId}/events`), () => {})
  const errors: string[] = [], sends: Array<{ stage: number; body: any }> = []
  page.on('pageerror', error => errors.push(error.message))
  const runs = [1, 2, 3, 4].map(stage => ({ id: `run-${stage}`, accountId: 'account', scriptId, stage, step: 3, attempt: 0,
    ...(stage >= 3 ? { cursorFrom: 6, cursorTo: stage === 3 ? 10 : 6 } : {}),
    status: stage <= targetStage ? 'stage_done' : 'awaiting_checkpoint', stateRevision: 8, updatedAt: now }))
  const restored = runs[targetStage - 1]!
  const checkpoint = { id: 'checkpoint-route', accountId: 'account', scriptId, stageRunId: restored.id, stage: targetStage, sequence: 2, kind: 'commit', parentId: null,
    stepRunId: 'confirmed-step', restoredFromId: null, cursorFrom: restored.cursorFrom ?? 0, cursorTo: restored.cursorTo ?? 0, ownedDocumentIds: [], beforeDocuments: [], afterDocuments: [],
    label: { stageTitle: 'Earlier stage', stepTitle: 'Confirmed scene', step: 1, finalized: false },
    resumeState: { step: 2, cursorFrom: restored.cursorFrom ?? 0, cursorTo: restored.cursorTo ?? 0, status: 'running' },
    inputBaseline: { playbookVersionTag: 'v3', validationConfigId: null }, createdAt: now }
  const script = { id: scriptId, accountId: 'account', title: 'Route recovery', locale: 'en', batchSize: 5, totalEpisodes: 10, status: 'drafting', createdAt: now, updatedAt: now }
  const episodes = Array.from({ length: 10 }, (_, i) => ({ id: `episode-${i + 1}`, accountId: 'account', scriptId, number: i + 1, title: `Episode ${i + 1}`, createdAt: now, updatedAt: now }))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname, method = route.request().method()
    const stage = Number(path.match(/\/stages\/(\d+)/)?.[1])
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    if (path.endsWith('/overview') && path.includes('/scripts/')) return route.fulfill({ json: { item: { script, episodes, documents: [], stages: runs.map(run => ({ ...run, totalSteps: 3,
      title: `Stage ${run.stage}`, docTypes: [['synopsis_package', 'outline_package', 'episode_beatsheet', 'episode_screenplay'][run.stage - 1]!], ...(run.stage >= 3 ? { batchSize: run.stage === 3 ? 5 : 1 } : {}),
      steps: [1, 2, 3].map(no => ({ no, title: `Stage ${run.stage} task ${no}` })) })) } } })
    if (path.endsWith('/checks')) return route.fulfill({ json: { stageRun: runs[stage - 1], current: null, config: null, round: null, stale: false } })
    if (path.includes('/checkpoints')) return fulfillCheckpointFixture(route, [checkpoint], checkpoint.id)
    if (path.endsWith('/rollback/preview')) {
      expect(stage).toBe(targetStage)
      expect(route.request().postDataJSON()).toMatchObject({ checkpointId: checkpoint.id, scope: 'history', mode: 'continue', expectedStateRevision: 8 })
      return route.fulfill({ json: { previewToken: 'route-preview', checkpointId: checkpoint.id, expectedStateRevision: 8, expiresAt: '2099-01-01T00:00:00.000Z', resumeState: checkpoint.resumeState,
        canRestore: true, conflicts: [], documents: [], drafts: [], downstreamStages: [targetStage + 1] } })
    }
    if (path.endsWith('/rollback')) {
      Object.assign(restored, { step: 2, status: 'running', stateRevision: 9 })
      for (const run of runs.filter(run => run.stage > targetStage)) Object.assign(run, { status: 'needs_rebase', stateRevision: 9 })
      return route.fulfill({ json: { stageRun: restored, documents: [], checkpoint: { ...checkpoint, id: 'restore-route', kind: 'restore', restoredFromId: checkpoint.id } } })
    }
    if (path.endsWith('/steps') && method === 'POST') {
      sends.push({ stage, body: route.request().postDataJSON() })
      return route.fulfill({ status: 503, json: { error: { code: 'MODEL_UNAVAILABLE', message: 'Model unavailable' } } })
    }
    if (path.includes(`/scripts/${scriptId}/`)) return route.fulfill({ json: { items: [] } })
    return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Not part of this fixture' } } })
  })
  await page.setViewportSize(targetStage === 3 ? { width: 390, height: 844 } : { width: 1440, height: 960 })
  await page.goto(`/script/${scriptId}?stage=${targetStage === 2 ? 'stage_3' : 'stage_4'}&ep=1&batch=1`)
  await page.getByRole('button', { name: 'Checkpoints and restore', exact: true }).click()
  await page.getByRole('button', { name: 'Continue from this result…', exact: true }).click()
  await page.getByRole('button', { name: 'Restore and continue', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => new URL(page.url()).searchParams.get('stage')).toBe(targetStage === 2 ? 'stage_2' : 'stage_3')
  if (targetStage === 3) {
    await expect.poll(() => new URL(page.url()).searchParams.get('ep')).toBe('6')
    expect(new URL(page.url()).searchParams.get('batch')).toBe('2')
  }
  await page.locator('textarea').fill('Continue from the restored manuscript.')
  await page.getByRole('button', { name: 'Send and start', exact: true }).click()
  await expect.poll(() => sends.length).toBe(1)
  expect(sends[0]).toMatchObject({ stage: targetStage, body: { note: 'Continue from the restored manuscript.', expectedStateRevision: 9 } })
  await expect(page.locator('textarea')).toHaveValue('Continue from the restored manuscript.')
  expect(errors).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath(`workbench-restored-stage-${targetStage}.png`) })
})

async function setup(page: Page, locale = 'zh-Hans', mode: 'clean' | 'stale' | 'conflict' | 'lost_response' = 'clean') {
  const timestamp = '2026-09-05T00:00:00.000Z'
  const stage: any = { id: 'stage-one', accountId: 'account-one', scriptId: 'script-recovery-test', stage: 4, step: 5, attempt: 2,
    cursorFrom: 1, cursorTo: 1, status: 'awaiting_checkpoint', stateRevision: 8, checkpointHeadId: 'checkpoint-one', updatedAt: timestamp }
  let checkpoint: any = { id: 'checkpoint-one', accountId: 'account-one', scriptId: stage.scriptId, stageRunId: stage.id, stage: 4, sequence: 4,
    kind: 'commit', parentId: null, stepRunId: 'step-three', restoredFromId: null, cursorFrom: 1, cursorTo: 1, ownedDocumentIds: ['document-one'],
    beforeDocuments: [], afterDocuments: [], resumeState: { step: 4, cursorFrom: 1, cursorTo: 1, status: 'running' },
    inputBaseline: { playbookVersionTag: 'v3', validationConfigId: 'config-one' }, createdAt: timestamp }
  let previews = 0, restores = 0
  const requests: any[] = []
  await page.addInitScript((language) => localStorage.setItem('mina.locale', language), locale)
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname, method = route.request().method()
    if (path.endsWith('/checks')) return route.fulfill({ json: { stageRun: stage, current: null, round: null, stale: false, config: null } })
    if (path.includes('/checkpoints')) return fulfillCheckpointFixture(route, [checkpoint], checkpoint.id)
    if (path.endsWith('/rollback/preview') && method === 'POST') {
      previews++
      return route.fulfill({ json: { previewToken: `preview-${previews}`, checkpointId: checkpoint.id, expectedStateRevision: 8, expiresAt: '2099-01-01T00:00:00.000Z',
        resumeState: checkpoint.resumeState, canRestore: mode !== 'conflict', conflicts: mode === 'conflict' ? [{ code: 'external_write', detail: 'v3', documentId: 'document-one', stage: 3 }] : [],
        documents: [{ id: 'document-one', title: locale === 'en' ? 'Screenplay' : '正文', docType: 'episode_screenplay', fromVersion: previews === 1 ? 3 : 4, toVersion: 1,
          manualChanges: true, restoreFinalized: false, before: '## 正文 [sec_screenplay]\n人工新增', after: '## 正文 [sec_screenplay]\n原稿' }],
        drafts: [{ id: 'pending-one', documentId: 'document-one', title: locale === 'en' ? 'Screenplay' : '正文', manualChanges: true }], downstreamStages: [] } })
    }
    if (path.endsWith('/rollback') && method === 'POST') {
      const request = route.request().postDataJSON(); requests.push(request); restores++
      if (mode === 'stale' && restores === 1) return route.fulfill({ status: 409, json: { error: { code: 'SCRIPT_ROLLBACK_STALE', message: 'Preview is out of date.' } } })
      Object.assign(stage, { stateRevision: 9, step: 4, attempt: 0, status: 'running' })
      checkpoint = { ...checkpoint, id: 'checkpoint-restored', kind: 'restore', parentId: 'checkpoint-one', restoredFromId: 'checkpoint-one', sequence: 5, stepRunId: null }
      stage.checkpointHeadId = checkpoint.id
      if (mode === 'lost_response' && restores === 1) return route.abort('connectionreset')
      return route.fulfill({ json: { stageRun: stage, checkpoint, documents: [] } })
    }
    // The writing timeline also lists episode-list changes; these fixtures have none.
    if (path.endsWith('/episodes/changes')) return route.fulfill({ json: { items: [] } })
    throw new Error(`Unexpected recovery request: ${method} ${path}`)
  })
  await page.goto('/src/test-harnesses/recovery/index.html')
  return { requests }
}

for (const trigger of ['epoch', 'detail410'] as const) test(`expired checkpoint clears an open cached manuscript and preserves current text: ${trigger}`, async ({ page }) => {
  await setup(page, 'en')
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(url => url.pathname.includes('/scripts/script-recovery-test/events'), socket => { sockets.push(socket) })
  const at = '2026-09-05T00:00:00.000Z'
  const checkpoint = { id: 'checkpoint-one', accountId: 'account-one', scriptId: 'script-recovery-test', stageRunId: 'stage-one', stage: 4,
    sequence: 4, kind: 'commit', parentId: null, stepRunId: 'step-three', restoredFromId: null, cursorFrom: 1, cursorTo: 1,
    ownedDocumentIds: ['document-one'], beforeDocuments: [],
    afterDocuments: [{ id: 'document-one', docType: 'episode_screenplay', episodeId: null, title: 'Screenplay', version: 2, contentHash: 'a'.repeat(64), finalizedVersion: null }],
    resumeState: { step: 4, cursorFrom: 1, cursorTo: 1, status: 'running' },
    inputBaseline: { playbookVersionTag: 'v3', validationConfigId: null }, createdAt: at }
  let expired = false, expiredReads = 0
  let releaseHistory!: () => void
  const pendingHistory = new Promise<void>(resolve => { releaseHistory = resolve })
  await page.route(url => url.pathname.startsWith('/api/scripts/script-recovery-test/checkpoints'), async route => {
    if (expired && /\/checkpoints\/[^/]+$/.test(new URL(route.request().url()).pathname)) {
      expiredReads++
      return route.fulfill({ status: 410, json: { error: { code: 'SCRIPT_CHECKPOINT_EXPIRED', locale: 'en',
        message: 'This history snapshot has expired. Choose another starting point. Your current manuscript is unchanged.' } } })
    }
    // Hold the new summary response to prove old bodies disappear immediately,
    // rather than waiting for a successful replacement HTTP request.
    if (expired) await pendingHistory
    return fulfillCheckpointFixture(route, expired ? [] : [checkpoint])
  })
  await page.route('**/api/script-documents/document-one/versions/2', route => route.fulfill({ json: { item: {
    id: 'version-two', documentId: 'document-one', version: 2, content: 'Historical body that must disappear', actorType: 'ai', changeKind: 'ai', authoredAt: at,
  } } }))
  const current = { id: 'document-one', accountId: 'account-one', scriptId: 'script-recovery-test', docType: 'episode_screenplay', title: 'Screenplay',
    content: 'Current manuscript stays available', version: 3, actorType: 'human', changeKind: 'manual', createdAt: at, updatedAt: at }
  await page.route('**/api/scripts/script-recovery-test/documents', route => route.fulfill({ json: { items: [scriptDocumentSummary(current)] } }))
  await page.route('**/api/script-documents/document-one', route => route.fulfill({ json: { item: current } }))
  await page.goto('/src/test-harnesses/recovery/index.html?history-events')
  await expect.poll(() => sockets.length).toBe(1)
  const open = page.getByRole('button', { name: 'Checkpoints and restore' })
  await open.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Historical body that must disappear', { exact: true })).toBeVisible()
  expired = true
  if (trigger === 'epoch') {
    sockets[0]!.send(JSON.stringify({ id: 'reset', scriptId: 'script-recovery-test', sequence: 4, type: 'stream.reset', createdAt: at,
      payload: { streamEpoch: 'history-expired', replayFloor: 0, events: [] } }))
  } else {
    await dialog.getByRole('button', { name: 'Back to workbench', exact: true }).click()
    await open.click()
    await expect.poll(() => expiredReads).toBe(1)
    await expect(dialog.getByRole('alert')).toContainText('This history snapshot has expired')
  }
  await expect(dialog.getByText('Historical body that must disappear', { exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Continue from this result…', exact: true })).toBeDisabled()
  releaseHistory()
  await expect(dialog.getByText('There are no checkpoints yet.', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Back to workbench', exact: true }).click()
  await expect(page.getByTestId('current-manuscript')).toHaveText('Current manuscript stays available')
})

test('expired automatic proposal disappears from an open comparison while the saved manuscript stays readable', async ({ page }) => {
  await setup(page, 'en')
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(url => url.pathname.includes('/scripts/script-recovery-test/events'), socket => { sockets.push(socket) })
  const at = '2026-09-05T00:00:00.000Z'
  const document = { id: 'document-one', accountId: 'account-one', scriptId: 'script-recovery-test', docType: 'episode_screenplay', title: 'Screenplay',
    content: 'Saved current manuscript', version: 3, actorType: 'human', changeKind: 'manual', createdAt: at, updatedAt: at }
  const proposal = { id: 'old-copy', accountId: 'account-one', documentId: document.id, baseVersion: 1,
    proposedContent: 'Automatic copy that has expired', status: 'rejected', decisions: {}, createdAt: at, updatedAt: at,
    revisions: [{ id: 'copy-edit', before: 'Previous saved text', after: 'Automatic copy that has expired', changeKind: 'ai', authoredAt: at }] }
  let expired = false
  let releaseHistory!: () => void
  const pendingHistory = new Promise<void>(resolve => { releaseHistory = resolve })
  await page.route('**/api/scripts/script-recovery-test/documents', route => route.fulfill({ json: { items: scriptDocumentSummaries([document]) } }))
  await page.route('**/api/script-documents/document-one', route => route.fulfill({ json: { item: document } }))
  await page.route(url => url.pathname.startsWith('/api/scripts/script-recovery-test/checkpoints'), route => fulfillCheckpointFixture(route, []))
  await page.route('**/api/script-documents/document-one/history*', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/script-documents/document-one/versions/*', route => route.fulfill({ json: { item: {
    id: 'saved-version', documentId: document.id, version: Number(route.request().url().split('/').at(-1)),
    content: 'Previous saved text', actorType: 'ai', changeKind: 'ai', authoredAt: at,
  } } }))
  await page.route('**/api/script-documents/document-one/proposals*', async route => {
    if (expired) await pendingHistory
    return route.fulfill({ json: { items: expired ? [] : [proposal] } })
  })
  await page.route('**/api/script-documents/document-one/proposals/old-copy', route => expired
    ? route.fulfill({ status: 410, json: { error: { code: 'SCRIPT_PROPOSAL_EXPIRED', locale: 'en', message: 'This automatic draft copy has expired.' } } })
    : route.fulfill({ json: { item: proposal } }))
  await page.goto('/src/test-harnesses/recovery/index.html?document-events')
  await expect.poll(() => sockets.length).toBe(1)
  await page.getByRole('button', { name: 'Document history', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /AI conversation edit/ }).click()
  await expect(dialog.getByText('Automatic copy that has expired', { exact: true })).toBeVisible()
  expired = true
  sockets[0]!.send(JSON.stringify({ id: 'reset', scriptId: 'script-recovery-test', sequence: 4, type: 'stream.reset', createdAt: at,
    payload: { streamEpoch: 'proposal-expired', replayFloor: 0, events: [] } }))
  await expect(dialog.getByText('Automatic copy that has expired', { exact: true })).toHaveCount(0)
  releaseHistory()
  await expect(dialog.getByRole('button', { name: /AI conversation edit/ })).toHaveCount(0)
  await expect(dialog.getByText('Saved current manuscript', { exact: true })).toBeVisible()
})

test('history loads earlier summaries and searches beyond loaded pages without eagerly reading snapshots', async ({ page }) => {
  await setup(page)
  const items = Array.from({ length: 101 }, (_, index) => ({
    id: `paged-${index + 1}`, accountId: 'account-one', scriptId: 'script-recovery-test', stageRunId: 'stage-one',
    stage: 4, sequence: 101 - index, kind: 'commit', parentId: null, stepRunId: `step-${index + 1}`, restoredFromId: null,
    cursorFrom: index + 1, cursorTo: index + 1, ownedDocumentIds: [], beforeDocuments: [], afterDocuments: [],
    label: { stageTitle: '正文', stepTitle: index === 100 ? '远处的灯塔' : `确认稿${index + 1}`, step: 1, finalized: false },
    resumeState: { step: 2, cursorFrom: index + 1, cursorTo: index + 1, status: 'running' },
    inputBaseline: { playbookVersionTag: 'v3', validationConfigId: null }, createdAt: '2026-09-05T00:00:00.000Z',
  }))
  const detailIds: string[] = [], listQueries: URLSearchParams[] = []
  await page.route(url => url.pathname.startsWith('/api/scripts/script-recovery-test/checkpoints'), route => {
    const url = new URL(route.request().url()), detailId = url.pathname.match(/\/checkpoints\/([^/]+)$/)?.[1]
    if (detailId) detailIds.push(detailId)
    else listQueries.push(url.searchParams)
    return fulfillCheckpointFixture(route, items)
  })
  await page.getByRole('button', { name: '检查点历史与回退' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: /第 1 步 · 确认稿50\s/ })).toBeAttached()
  await expect(dialog.getByRole('button', { name: /第 1 步 · 确认稿51\s/ })).toHaveCount(0)
  await expect.poll(() => detailIds).toEqual(['paged-1'])
  await dialog.getByRole('button', { name: '加载更早历史', exact: true }).click()
  await expect(dialog.getByRole('button', { name: /第 1 步 · 确认稿100\s/ })).toBeAttached()
  expect(listQueries.some(query => query.get('cursor') === '50')).toBe(true)
  expect(detailIds).toEqual(['paged-1'])
  await dialog.getByRole('textbox', { name: '搜索步骤或阶段' }).fill('远处的灯塔')
  await expect(dialog.getByRole('button', { name: /第 1 步 · 远处的灯塔/ })).toBeVisible()
  await expect.poll(() => detailIds.includes('paged-101')).toBe(true)
  expect(listQueries.some(query => query.get('search') === '远处的灯塔' && !query.get('cursor'))).toBe(true)
  expect(detailIds.every(id => id === 'paged-1' || id === 'paged-101')).toBe(true)
})

for (const locale of ['zh-Hans', 'en']) test(`checkpoint recovery previews manual edits and returns to the selected step (${locale})`, async ({ page }) => {
  const state = await setup(page, locale), zh = locale === 'zh-Hans'
  await page.getByRole('button', { name: zh ? '检查点历史与回退' : 'Checkpoints and restore' }).click()
  await expect(page.getByTestId('run-step')).toBeDisabled()
  await page.getByRole('button', { name: zh ? '从这份结果继续…' : 'Continue from this result…' }).click()
  await page.getByText(zh ? /正文 · v3/ : /Screenplay · v3/).click()
  await expect(page.getByText('人工新增', { exact: true })).toBeVisible()
  const restore = page.getByRole('button', { name: zh ? '恢复并继续' : 'Restore and continue' })
  await expect(restore).toBeDisabled()
  await page.getByRole('checkbox').check()
  await restore.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('status')).toContainText(zh ? '第 4 步' : 'step 4')
  await expect(page.getByTestId('run-step')).toBeEnabled()
  expect(state.requests).toHaveLength(1)
  expect(state.requests[0]).toMatchObject({ previewToken: 'preview-1', expectedStateRevision: 8, acknowledgeManualChanges: true })
  expect(state.requests[0].requestId).toBeTruthy()
})

for (const mode of ['clean', 'lost_response'] as const) test(`editing an earlier message restores its recorded checkpoint before resending: ${mode}`, async ({ page }) => {
  const { requests } = await setup(page, 'en', mode)
  const previews: any[] = []
  page.on('request', request => { if (request.url().endsWith('/rollback/preview')) previews.push(request.postDataJSON()) })
  await page.goto('/src/test-harnesses/recovery/index.html?resend')
  await page.getByRole('button', { name: 'Resend old message' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Stage 4 · Step 4')
  expect(previews[0]).toMatchObject({ checkpointId: 'checkpoint-one', scope: 'history', mode: 'continue', expectedStateRevision: 8 })
  await expect(dialog.getByRole('button', { name: 'Restore and resend' })).toBeDisabled()
  expect(requests).toHaveLength(0)
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Restore and resend' }).click()
  if (mode === 'lost_response') {
    await expect(dialog.getByRole('alert')).toContainText('No restore result')
    await dialog.getByRole('button', { name: 'Retry restore request' }).click()
    expect(requests[0]).toEqual(requests[1])
  }
  await expect(page.getByRole('status')).toHaveText('resend from step 4')
  await expect(dialog).toHaveCount(0)
})

test('resend conflicts explain the blocked action without showing internal fields', async ({ page }) => {
  const { requests } = await setup(page, 'zh-Hans', 'conflict')
  await page.goto('/src/test-harnesses/recovery/index.html?resend')
  await page.getByRole('button', { name: 'Resend old message' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toContainText('其他步骤或阶段修改')
  await expect(dialog.getByRole('button', { name: '恢复并重新发送' })).toBeDisabled()
  expect(requests).toHaveLength(0)
})

test('legacy message editing requires an explicit starting checkpoint before preview and restore', async ({ page }) => {
  const { requests } = await setup(page, 'en')
  const previews: any[] = []
  page.on('request', request => { if (request.url().endsWith('/rollback/preview')) previews.push(request.postDataJSON()) })
  await page.goto('/src/test-harnesses/recovery/index.html?resend&legacy')
  await page.getByRole('button', { name: 'Resend old message' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('radiogroup')).toBeVisible()
  expect(previews).toHaveLength(0)
  await dialog.getByRole('radio', { name: 'Before confirmation #4' }).check()
  await expect(dialog).toContainText('Stage 4 · Step 4')
  expect(previews[0]).toMatchObject({ checkpointId: 'checkpoint-one', mode: 'redo_step' })
  expect(requests).toHaveLength(0)
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Restore and resend' }).click()
  await expect(page.getByRole('status')).toHaveText('resend from step 4')
})

test('stale recovery refreshes the preview and requires reviewing manual changes again on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await setup(page, 'zh-Hans', 'stale')
  await page.getByRole('button', { name: '检查点历史与回退' }).click()
  await page.getByRole('button', { name: '从这份结果继续…' }).click()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '恢复并继续' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: '刷新恢复预览' }).click()
  await expect(page.getByText(/正文 · v4/)).toBeVisible()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await expect(page.getByRole('button', { name: '恢复并继续' })).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('checkpoint-mobile.png') })
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '恢复并继续' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(state.requests[1].previewToken).toBe('preview-2')
  expect(state.requests[1].requestId).not.toBe(state.requests[0].requestId)
})

test('a shared-document conflict is explained and cannot be restored', async ({ page }) => {
  const state = await setup(page, 'zh-Hans', 'conflict')
  await page.getByRole('button', { name: '检查点历史与回退' }).click()
  await page.getByRole('button', { name: '从这份结果继续…' }).click()
  await expect(page.getByRole('alert')).toContainText('其他步骤或阶段修改')
  await page.getByRole('checkbox').check()
  await expect(page.getByRole('button', { name: '恢复并继续' })).toBeDisabled()
  expect(state.requests).toHaveLength(0)
})

test('lost restore response can be replayed after the stage revision refreshes', async ({ page }) => {
  const state = await setup(page, 'zh-Hans', 'lost_response')
  await page.getByRole('button', { name: '检查点历史与回退' }).click()
  await page.getByRole('button', { name: '从这份结果继续…' }).click()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '恢复并继续' }).click()
  await expect(page.getByRole('alert')).toContainText('未收到恢复结果')
  await page.getByRole('button', { name: '重试上次恢复请求' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('status')).toContainText('第 4 步')
  expect(state.requests).toHaveLength(2)
  expect(state.requests[1]).toEqual(state.requests[0])
})

for (const locale of ['zh-Hans', 'en']) test(`single document restore reviews the diff and preserves stale edits (${locale})`, async ({ page }) => {
  if (locale === 'zh-Hans') await page.setViewportSize({ width: 390, height: 844 })
  const at = '2026-09-05T00:00:00.000Z', zh = locale === 'zh-Hans'
  const stage: any = { id: 'stage-one', accountId: 'account-one', scriptId: 'script-recovery-test', stage: 4, step: 5, attempt: 2, status: 'awaiting_checkpoint',
    stateRevision: 8, pendingStepRunId: 'pending-one', cursorFrom: 1, cursorTo: 1, updatedAt: at }
  const document: any = { id: 'document-one', accountId: 'account-one', scriptId: stage.scriptId, docType: 'episode_screenplay', title: '正文', content: '人工新稿',
    version: 2, actorType: 'human', changeKind: 'manual', createdAt: at, updatedAt: at }
  const historical = { id: 'version-one', documentId: document.id, version: 1, content: '原稿', actorType: 'ai', changeKind: 'ai', authoredAt: at }
  const requests: any[] = []
  await page.addInitScript((language) => localStorage.setItem('mina.locale', language), locale)
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/checks')) return route.fulfill({ json: { stageRun: stage, current: null, round: null, stale: false, config: null } })
    if (path.endsWith('/documents')) return route.fulfill({ json: { items: scriptDocumentSummaries([document]) } })
    if (path === `/api/script-documents/${document.id}` && route.request().method() === 'GET') return route.fulfill({ json: { item: document } })
    if (path.endsWith('/history')) return route.fulfill({ json: { items: [historical] } })
    if (path.endsWith('/checkpoints')) return route.fulfill({ json: { headId: null, items: [] } })
    if (path.endsWith('/proposals')) return route.fulfill({ json: { items: [] } })
    if (path.endsWith('/versions/1')) return route.fulfill({ json: { item: historical } })
    if (path.endsWith('/advance')) {
      requests.push(route.request().postDataJSON())
      if (requests.length === 1) { Object.assign(document, { version: 3, content: '预览后新稿' }); return route.fulfill({ status: 409, json: { error: { code: 'SCRIPT_DOCUMENT_VERSION_CONFLICT', message: 'stale' } } }) }
      Object.assign(stage, { step: 4, attempt: 0, stateRevision: 9, status: 'running', pendingStepRunId: undefined })
      return route.fulfill({ json: { item: stage } })
    }
    // The writing timeline also lists episode-list changes; these fixtures have none.
    if (path.endsWith('/episodes/changes')) return route.fulfill({ json: { items: [] } })
    throw new Error(`Unexpected single recovery request: ${path}`)
  })
  await page.goto('/src/test-harnesses/recovery/index.html?single=1')
  await page.getByRole('button', { name: 'Document history' }).click()
  await page.getByRole('button', { name: /^v1 / }).click()
  await page.getByRole('button', { name: zh ? '从这里重新开始…' : 'Restart from here…' }).click()
  await expect(page.getByText('人工新稿', { exact: true })).toBeVisible()
  await page.getByRole('combobox').click()
  await page.getByRole('option').filter({ hasText: /^4\./ }).click()
  const restore = page.getByRole('button', { name: zh ? '恢复文档并回到所选步骤' : 'Restore document and return to selected step' })
  await expect(restore).toBeDisabled()
  await page.getByRole('checkbox').check(); await restore.click()
  await expect(page.getByRole('alert')).toContainText(zh ? '文档或阶段已变化' : 'document or stage changed')
  await page.getByRole('button', { name: zh ? '刷新预览' : 'Refresh preview' }).click()
  await expect(page.getByText('预览后新稿', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await expect(restore).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath(`single-restore-${locale}.png`) })
  await page.getByRole('checkbox').check(); await restore.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('status')).toHaveText('step 4')
  await expect(page.getByTestId('run-step')).toBeEnabled()
  expect(requests[0]).toMatchObject({ decision: 'rollback', documentId: document.id, toStep: 4, toVersion: 1, expectedDocumentVersion: 2,
    expectedStateRevision: 8, expectedPendingStepRunId: 'pending-one' })
  expect(requests[1].expectedDocumentVersion).toBe(3)
  expect(requests[1].requestId).not.toBe(requests[0].requestId)
})

test('history selects a completed earlier stage and previews the chosen restore mode with its own revision', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  const at = '2026-09-05T00:00:00.000Z'
  const checkpoint = { id: 'earlier-confirmation', accountId: 'account-one', scriptId: 'script-recovery-test', stageRunId: 'stage-two',
    parentId: null, stepRunId: 'step-two', restoredFromId: null, beforeDocuments: [], inputBaseline: { playbookVersionTag: 'v3', validationConfigId: null },
    stage: 2, kind: 'commit', sequence: 3, cursorFrom: 0, cursorTo: 0,
    label: { stageTitle: '全剧大纲', stepTitle: '人物关系', step: 2, finalized: false }, createdAt: at,
    ownedDocumentIds: ['old-outline'], afterDocuments: [{ id: 'old-outline', docType: 'outline_package', episodeId: null, title: '人物关系定稿', version: 4, contentHash: 'a'.repeat(64), finalizedVersion: null }],
    resumeState: { step: 3, cursorFrom: 0, cursorTo: 0, status: 'running' } }
  await page.route(url => url.pathname.startsWith('/api/scripts/script-recovery-test/checkpoints'), route => fulfillCheckpointFixture(route, [checkpoint]))
  await page.route(url => url.pathname === '/api/scripts/script-recovery-test/stages/2/checks', route => route.fulfill({ json: { stageRun: { id: 'stage-two', accountId: 'account-one', scriptId: 'script-recovery-test', stage: 2, step: 6, attempt: 0, updatedAt: at, status: 'stage_done', stateRevision: 23 }, current: null, round: null, config: null, stale: false } }))
  await page.route('**/api/script-documents/old-outline/versions/4', route => route.fulfill({ json: { item: { id: 'version-four', documentId: 'old-outline', actorType: 'ai', changeKind: 'ai', authoredAt: at, content: '第二阶段的人物关系全文，第三阶段仍然保留。', version: 4 } } }))
  const previews: any[] = []
  await page.route('**/api/scripts/script-recovery-test/stages/2/rollback/preview', route => {
    const input = route.request().postDataJSON(); previews.push(input)
    return route.fulfill({ json: { previewToken: `preview-${previews.length}`, checkpointId: checkpoint.id, expectedStateRevision: 23, expiresAt: '2099-01-01T00:00:00.000Z',
      resumeState: { ...checkpoint.resumeState, step: input.mode === 'redo_step' ? 2 : 3 }, canRestore: true, conflicts: [], documents: [], drafts: [], downstreamStages: [3] } })
  })
  await page.getByRole('button', { name: '检查点历史与回退' }).click()
  await expect(page.getByRole('button', { name: /第 2 步 · 人物关系/ })).toBeVisible()
  await page.getByRole('button', { name: /第 2 步 · 人物关系/ }).click()
  await expect(page.locator('[data-history-manuscript]')).toHaveText('第二阶段的人物关系全文，第三阶段仍然保留。')
  await page.getByRole('button', { name: '从这份结果继续…' }).click()
  expect(previews[0]).toMatchObject({ checkpointId: checkpoint.id, expectedStateRevision: 23, scope: 'history', mode: 'continue' })
  // Later stages are not reset: the ones written from the changed manuscripts are named as needing sync.
  await expect(page.getByText('后续阶段「3」中依据这些稿件写成的内容会提示待同步。')).toBeVisible()
  await page.getByRole('button', { name: '返回稿件', exact: true }).click()
  await page.getByRole('button', { name: '重做这一步…', exact: true }).click()
  expect(previews[1]).toMatchObject({ expectedStateRevision: 23, scope: 'history', mode: 'redo_step' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('cross-stage-history-mobile.png') })
})

for (const mobile of [false, true]) test(`named confirmation browser keeps the selected step visible and reads the correct snapshot: mobile=${mobile}`, async ({ page }, testInfo) => {
  await setup(page)
  await page.setViewportSize({ width: mobile ? 390 : 1440, height: mobile ? 844 : 960 })
  const at = '2026-09-22T12:24:00.000Z'
  const titles = ['全剧目标与戏剧落差', '故事骨架与人物弧光', '张力变化与事件密度', '人物关系与对抗设计', '剧情、人物与情绪目标', '大纲整合与事件安排']
  const snapshot = (version: number) => ({ id: 'outline', docType: 'outline_package', episodeId: null, title: '全剧大纲', version, contentHash: 'a'.repeat(64), finalizedVersion: null })
  const items = [2, 1].flatMap(stage => [...titles].reverse().map((_, index) => {
    const step = 6 - index
    return { id: `stage-${stage}-step-${step}`, accountId: 'account-one', scriptId: 'script-recovery-test', stageRunId: `stage-${stage}`, stage, sequence: step, kind: 'commit', parentId: null, stepRunId: `run-${stage}-${step}`, restoredFromId: null,
      cursorFrom: 0, cursorTo: 0, ownedDocumentIds: ['outline'], beforeDocuments: [snapshot(step)], afterDocuments: [snapshot(step + 1)],
      label: { stageTitle: stage === 2 ? '大纲' : '梗概', stepTitle: titles[step - 1], step, finalized: step === 6 },
      resumeState: { step: Math.min(step + 1, 6), cursorFrom: 0, cursorTo: 0, status: step === 6 ? 'stage_done' : 'running' }, inputBaseline: { playbookVersionTag: 'v3', validationConfigId: null }, createdAt: at }
  }))
  await page.route(url => url.pathname.startsWith('/api/scripts/script-recovery-test/checkpoints'), route => fulfillCheckpointFixture(route, items))
  await page.route(url => url.pathname === '/api/scripts/script-recovery-test/stages/2/checks', route => route.fulfill({ json: { stageRun: { id: 'stage-2', accountId: 'account-one', scriptId: 'script-recovery-test', stage: 2, step: 6, attempt: 0, updatedAt: at, status: 'stage_done', stateRevision: 23 }, current: null, round: null, config: null, stale: false } }))
  await page.route('**/api/script-documents/outline/versions/*', route => {
    const version = Number(route.request().url().split('/').at(-1))
    const content = `# 故事骨架与人物弧光设计全案\n\n第 ${version} 版全文\n\n## 一、故事的起点\n\n她在一次旧物整理中发现了未寄出的信，决定回到多年未曾踏足的故乡。\n\n- **人物选择**：面对过去，而不是继续逃避。\n- **核心冲突**：记忆中的真相与眼前的事实发生碰撞。\n\n## 二、关系与事件推进\n\n` + '每次选择都改变了人物之间的信任。她开始理解，那封信并不是答案，而是重新认识彼此的起点。\n\n'.repeat(12)
    return route.fulfill({ json: { item: { id: `v${version}`, documentId: 'outline', actorType: 'ai', changeKind: 'ai', authoredAt: at, content, version } } })
  })
  await page.getByRole('button', { name: '检查点历史与回退' }).click()
  const dialog = page.getByRole('dialog'), selected = dialog.getByRole('button', { name: /第 6 步 · 大纲整合与事件安排/ }).first()
  await expect(selected).toBeInViewport()
  if (mobile) await selected.click()
  await expect(dialog.locator('[data-history-manuscript] h1')).toHaveText('故事骨架与人物弧光设计全案')
  await expect(dialog.locator('[data-history-manuscript]')).toContainText('第 7 版全文')
  await page.screenshot({ path: testInfo.outputPath('confirmation-reader.png') })
  await expect(dialog.getByRole('button', { name: '重做这一步…', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '从这份结果继续…', exact: true })).toBeVisible()
  // Browsing always shows this step's confirmed result. The redo action opens
  // an impact preview instead of silently swapping the text to a shared base.
  await expect(dialog.locator('[data-history-manuscript]')).toContainText('第 7 版全文')
  if (mobile) {
    await dialog.getByRole('button', { name: '返回定稿列表' }).click()
    await expect(selected).toBeVisible()
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const mobile of [false, true]) test(`resend uses named starting points with keyboard selection: mobile=${mobile}`, async ({ page }, testInfo) => {
  await setup(page)
  await page.setViewportSize({ width: mobile ? 390 : 1440, height: mobile ? 844 : 960 })
  const at = '2026-09-22T12:24:00.000Z'
  const base = { accountId: 'account-one', scriptId: 'script-recovery-test', stageRunId: 'stage-one', stage: 4, parentId: null, restoredFromId: null, cursorFrom: 1, cursorTo: 1, ownedDocumentIds: [], beforeDocuments: [], afterDocuments: [], inputBaseline: { playbookVersionTag: 'v3', validationConfigId: null }, createdAt: at,
    resumeState: { step: 4, cursorFrom: 1, cursorTo: 1, status: 'running' } }
  await page.route(url => url.pathname === '/api/scripts/script-recovery-test/stages/4/checkpoints', route => fulfillCheckpointFixture(route, [
    { ...base, id: 'checkpoint-one', sequence: 2, kind: 'commit', stepRunId: 'step-four', label: { stageTitle: '分集正文', stepTitle: '完整正文初稿', step: 4, finalized: false } },
    { ...base, id: 'baseline', sequence: 1, kind: 'baseline', stepRunId: null },
  ], 'checkpoint-one'))
  await page.goto('/src/test-harnesses/recovery/index.html?resend&legacy')
  await page.getByRole('button', { name: 'Resend old message' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('combobox')).toHaveCount(0)
  const choice = dialog.getByRole('radio', { name: '第 4 步 · 完整正文初稿 · 开始前' })
  await choice.focus()
  await page.keyboard.press('Space')
  await expect(choice).toBeChecked()
  await expect(dialog).toContainText('分集正文 · 第 4 步 · 完整正文初稿')
  await expect(dialog).not.toContainText('早期消息')
  await expect(dialog.getByRole('button', { name: '恢复并重新发送' })).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('resend-starting-point.png') })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})


for (const mode of ['stale', 'lost_response'] as const) test(`reopen impact handles ${mode} without unintended generation`, async ({ page }) => {
  const zh = mode === 'stale', requests: any[] = []
  if (zh) await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript((locale) => localStorage.setItem('mina.locale', locale), zh ? 'zh-Hans' : 'en')
  const run: any = { id: 'reopen-stage', accountId: 'account-one', scriptId: 'script-recovery-test', stage: 3, step: 6, attempt: 0,
    status: 'stage_done', stateRevision: 8, cursorFrom: 6, cursorTo: 10, updatedAt: '2026-09-05T00:00:00.000Z' }
  let previews = 0
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/checks')) return route.fulfill({ json: { stageRun: run, current: null, round: null, stale: false, config: null } })
    if (path.endsWith('/reopen/preview')) {
      previews++
      return route.fulfill({ json: { fingerprint: String(previews).repeat(64), expectedStateRevision: 8, expectedPendingStepRunId: null, stage: 3,
        toStep: 1, cursorFrom: 6, cursorTo: 10, documents: [{ id: 'document-six', title: zh ? '第六集细纲' : 'Episode six beatsheet', version: 3 }],
        steps: [{ id: 'step-six', step: 1, cursorFrom: 6, cursorTo: 10 }], drafts: [{ id: 'draft-six', title: zh ? '待审细纲' : 'Pending beatsheet' }], downstreamStages: [4] } })
    }
    if (path.endsWith('/reopen')) {
      requests.push(route.request().postDataJSON())
      if (mode === 'stale' && requests.length === 1) return route.fulfill({ status: 409, json: { error: { code: 'SCRIPT_REOPEN_PREVIEW_STALE', message: 'Draft changed.' } } })
      Object.assign(run, { status: 'running', step: 1, stateRevision: 9 })
      if (mode === 'lost_response' && requests.length === 1) return route.abort('connectionreset')
      return route.fulfill({ json: { item: run } })
    }
    // The writing timeline also lists episode-list changes; these fixtures have none.
    if (path.endsWith('/episodes/changes')) return route.fulfill({ json: { items: [] } })
    throw new Error(`Unexpected reopening request: ${path}`)
  })
  await page.goto('/src/test-harnesses/recovery/index.html?reopen')
  await page.getByRole('button', { name: 'Reopen', exact: true }).click()
  await expect(page.getByText(zh ? /第 6–10 集/ : /Episodes 6–10/).first()).toBeVisible()
  await expect(page.getByText(zh ? '后续阶段「4」中依据这些稿件写成的内容会提示待同步。' : 'Manuscripts in 4 written from these will be marked to sync.')).toBeVisible()
  const confirm = page.getByRole('button', { name: zh ? '确认重开' : 'Reopen stage', exact: true })
  await expect(confirm).toBeDisabled()
  await page.getByRole('checkbox').check()
  await confirm.click()
  if (zh) {
    await expect(page.getByRole('alert')).toContainText('已变化')
    await page.getByRole('button', { name: '刷新预览' }).click()
    await expect(page.getByRole('checkbox')).not.toBeChecked()
    await expect(confirm).toBeDisabled()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: test.info().outputPath('reopen-mobile.png') })
    await page.getByRole('checkbox').check()
    await confirm.click()
    expect(requests[1].previewFingerprint).not.toBe(requests[0].previewFingerprint)
  } else {
    await page.getByRole('button', { name: 'Retry last reopen request' }).click()
    expect(requests[1]).toEqual(requests[0])
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('status')).toContainText('step 1; generate=false')
  expect(requests).toHaveLength(2)
})

test('partial generation exposes complete and interrupted drafts without parsing author symbols', async ({ page }) => {
  const timestamp = '2026-09-07T00:00:00.000Z'
  const stage = { id: 'stage', accountId: 'account', scriptId: 'script-recovery-test', stage: 4, step: 1,
    status: 'awaiting_checkpoint', pauseReason: 'runtime_error', attempt: 0, cursorFrom: 1, cursorTo: 3, updatedAt: timestamp }
  const task = { documentId: 'doc', docType: 'episode_screenplay', sectionId: 'sec_body', inputHash: 'input', stepRunId: 'step', createdAt: timestamp, updatedAt: timestamp }
  const round = { id: 'round', accountId: 'account', stageRunId: 'stage', step: 1, cursorFrom: 1, cursorTo: 3,
    requestId: 'request', requestHash: 'request', inputHash: 'input', configId: 'config', attemptsUsed: 1, tokensUsed: 140,
    settings: { maxAttempts: 1, maxGenerationTokens: 60000, roundDeadlineMs: 600000 }, deadline: timestamp,
    status: 'paused', lastStepRunId: 'step', lastValidationRunId: null, lastGeneration: null, createdAt: timestamp, updatedAt: timestamp, targetCount: 3,
    targetTasks: [{ ...task, id: 'one', episodeNumber: 1, status: 'complete', content: '【作者标题】\n$schema 是戏中的符号，求不得。' },
      { ...task, id: 'two', documentId: 'doc-two', episodeNumber: 2, status: 'running', content: '尚未完成的第二集……' }] }
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/checks')
    ? { stageRun: stage, current: null, config: null, stale: false, round } : { headId: null, items: [] } }))
  await page.goto('/src/test-harnesses/recovery/index.html')
  await page.getByText('中断时保留的稿件 · 1 份完整', { exact: true }).click()
  await page.getByText('第 1 集 · 完整稿件', { exact: true }).click()
  await expect(page.getByText('$schema 是戏中的符号，求不得。', { exact: false })).toBeVisible()
  await page.getByText('第 2 集 · 已中断，文本已保留', { exact: true }).click()
  await expect(page.getByText('尚未完成的第二集……', { exact: true })).toBeVisible()
})
