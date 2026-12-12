import { describe,expect,test,spyOn } from 'bun:test'
import {
ScriptAttachmentsResponseSchema,
ScriptDocumentHistoryResponseSchema,ScriptDocumentListResponseSchema,
ScriptDocumentResponseSchema,
ScriptListResponseSchema,ScriptResponseSchema,
ScriptRunEventSchema, ScriptRunEventListResponseSchema,
ScriptStageRunResponseSchema,
ScriptStageChecksResponseSchema,
ScriptCheckpointPageSchema,
ScriptStepRoutingResponseSchema,
ScriptStepRunListResponseSchema,
type ScriptRunEvent,
type ScriptStepRun
} from '@mina/contracts/modules/screenwriting'
import { websocket } from 'hono/bun'

import { createTestApp } from '../../test/app'
import { appLogger } from '../../lib/logger/logger'

const readToken = (value: unknown): string => {
  if (value && typeof value === 'object' && 'session' in value
    && value.session && typeof value.session === 'object' && 'token' in value.session
    && typeof value.session.token === 'string') return value.session.token
  throw new Error('Registration did not return a session token.')
}

const register = async (app: ReturnType<typeof createTestApp>) => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      email: `script-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `script_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return readToken(await response.json())
}

const authed = (token: string, init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
})

const waitForOpen = (socket: WebSocket) => new Promise<void>((resolve, reject) => {
  socket.addEventListener('open', () => resolve(), { once: true })
  socket.addEventListener('error', () => reject(new Error('WebSocket connection failed.')), { once: true })
})

const waitFor = async (predicate: () => boolean) => {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > 2_000) throw new Error('Timed out waiting for script event.')
    await Bun.sleep(10)
  }
}

describe('screenwriting routes', () => {
  test('checkpoint summaries validate bounded queries and preserve tenant authorization for lists and details', async () => {
    const app = createTestApp(), owner = await register(app), stranger = await register(app)
    const created = await app.request('/api/scripts', authed(owner, { method: 'POST', body: JSON.stringify({ title: 'Checkpoint pages', locale: 'en' }) }))
    const script = ScriptResponseSchema.parse(await created.json()).item
    const path = `/api/scripts/${script.id}/checkpoints`
    const response = await app.request(`${path}?limit=20&search=Earlier&documentId=doc`, authed(owner))
    expect(response.status).toBe(200)
    expect(ScriptCheckpointPageSchema.parse(await response.json())).toEqual({ headId: null, items: [] })
    expect((await app.request(`${path}?limit=101`, authed(owner))).status).toBe(400)
    expect((await app.request(`${path}?limit=0`, authed(owner))).status).toBe(400)
    expect((await app.request(path)).status).toBe(401)
    expect((await app.request(path, authed(stranger))).status).toBe(404)
    expect((await app.request(`${path}/missing`, authed(owner))).status).toBe(404)
    expect((await app.request(`${path}/missing`, authed(stranger))).status).toBe(404)
  })
  test('attachment parse errors log request diagnostics and keep their response even when logging fails', async () => {
    const app = createTestApp(), owner = await register(app)
    const created = await app.request('/api/scripts', authed(owner, { method: 'POST',
      body: JSON.stringify({ initialInput: 'A premise.', locale: 'en', title: 'Attachment failure' }) }))
    const script = ScriptResponseSchema.parse(await created.json()).item
    const media = await app.mediaObjectService.createFromBuffer({ accountId: script.accountId, body: new TextEncoder().encode('PRIVATE invalid document bytes'),
      kind: 'file', mimeType: 'application/msword', origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped' })
    const path = `/api/scripts/${script.id}/attachments/prepare`
    const payload = { attachments: [{ mediaObjectId: media.id, name: 'PRIVATE manuscript.doc' }] }
    const warn = spyOn(appLogger, 'warn').mockImplementation(() => {})
    try {
      const response = await app.request(path, authed(owner, { method: 'POST', body: JSON.stringify(payload) }))
      expect(response.status).toBe(422)
      const body = await response.json()
      expect(body).toMatchObject({ error: { code: 'ATTACHMENT_PARSE_FAILED' } })
      const warnings = warn.mock.calls as unknown as Array<[Record<string, unknown>, string]>
      const logged = warnings.find(([, message]) => message === 'Attachment request failed.')?.[0]
      expect(logged).toEqual({ method: 'POST', path, requestId: expect.any(String), errorCode: 'ATTACHMENT_PARSE_FAILED', httpStatus: 422, failureStage: 'parse' })
      expect(JSON.stringify(logged)).not.toContain('PRIVATE')
      warn.mockImplementation(() => { throw new Error('logger unavailable') })
      const retried = await app.request(path, authed(owner, { method: 'POST', body: JSON.stringify(payload) }))
      expect(retried.status).toBe(422)
      expect(await retried.json()).toEqual(body)
    } finally { warn.mockRestore() }
  })
  test('checks polling is scoped, validates its view, and returns full details when generation pauses', async () => {
    const app = createTestApp(), owner = await register(app), stranger = await register(app)
    const created = await app.request('/api/scripts', authed(owner, { method: 'POST',
      body: JSON.stringify({ initialInput: 'A premise.', locale: 'en', title: 'Polling ownership' }) }))
    const script = ScriptResponseSchema.parse(await created.json()).item
    await app.screenwritingServices.stages.start(script.accountId, script.id, 1)
    const path = `/api/scripts/${script.id}/stages/1/checks`
    const response = await app.request(`${path}?view=poll`, authed(owner))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const progress = ScriptStageChecksResponseSchema.parse(await response.json())
    expect(progress).toMatchObject({ detail: 'progress', stale: true, round: null, current: null, config: null, stageRun: { allowedActions: [] } })
    expect(ScriptStageChecksResponseSchema.safeParse({ ...progress, stageRun: { ...progress.stageRun, allowedActions: ['confirm'] } }).success).toBe(false)
    expect(ScriptStageChecksResponseSchema.safeParse({ ...progress, stale: false }).success).toBe(false)
    expect((await app.request(`${path}?view=unknown`, authed(owner))).status).toBe(400)
    expect((await app.request(`${path}?view=poll`, authed(stranger))).status).toBe(404)
    expect((await app.request(`${path}?view=poll`)).status).toBe(401)
    expect(ScriptStageChecksResponseSchema.parse(await (await app.request(path, authed(owner))).json()).detail).toBe('full')
    await app.screenwritingRuntime.updateStageRun({ accountId: script.accountId, scriptId: script.id, stage: 1, status: 'awaiting_checkpoint', timestamp: new Date().toISOString() })
    expect(ScriptStageChecksResponseSchema.parse(await (await app.request(`${path}?view=poll`, authed(owner))).json()).detail).toBe('full')
  })
  test('attachment text is loaded through its script message and source deletion keeps the saved snapshot', async () => {
    const app = createTestApp(), owner = await register(app), stranger = await register(app)
    const created = await app.request('/api/scripts', authed(owner, { method: 'POST',
      body: JSON.stringify({ initialInput: 'A source premise.', locale: 'en', title: 'Attachment preview' }) }))
    expect(created.status).toBe(201)
    const script = ScriptResponseSchema.parse(await created.json()).item
    const run = await app.screenwritingServices.stages.start(script.accountId, script.id, 1)
    const media = await app.mediaObjectService.createFromBuffer({ accountId: script.accountId, body: new TextEncoder().encode('Saved script attachment text'),
      kind: 'file', mimeType: 'text/plain', origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped' })
    const prepared = await app.request(`/api/scripts/${script.id}/attachments/prepare`, authed(owner, { method: 'POST',
      body: JSON.stringify({ attachments: [{ mediaObjectId: media.id, name: 'notes.txt' }] }) }))
    expect(prepared.status).toBe(200)
    const items = ScriptAttachmentsResponseSchema.parse(await prepared.json()).items
    expect(items[0]?.text).toBe('Saved script attachment text')
    const message = await app.screenwritingRuntime.appendMessage({ id: 'attachment-message', accountId: script.accountId, sessionId: run.sessionId!,
      timestamp: new Date().toISOString(), role: 'user', kind: 'user_note', body: { type: 'text', text: 'Use reference', attachments: items } })
    expect(message.body).toMatchObject({ attachments: [{ textRef: items[0]!.textRef }] })
    expect(JSON.stringify(message)).not.toContain('Saved script attachment text')
    const path = `/api/scripts/${script.id}/messages/${message.id}/attachments/0/text`
    const read = await app.request(path, authed(owner))
    expect(read.status).toBe(200)
    expect(read.headers.get('Cache-Control')).toBe('no-store')
    expect(await read.json()).toEqual({ text: 'Saved script attachment text' })
    expect((await app.request(path, authed(stranger))).status).toBe(404)
    expect((await app.request(path.replace('/attachments/0/', '/attachments/1/'), authed(owner))).status).toBe(404)
    expect((await app.request(path.replace('/attachments/0/', '/attachments/-1/'), authed(owner))).status).toBe(400)
    const otherScript = await app.screenwritingServices.scripts.create(script.accountId, undefined, { initialInput: 'Other', locale: 'en', title: 'Other' })
    expect((await app.request(path.replace(script.id, otherScript.id), authed(owner))).status).toBe(404)
    app.mediaObjectRepository.writeForTest({ ...media, deletedAt: new Date().toISOString(), purgedAt: new Date().toISOString() })
    expect((await app.request(path, authed(owner))).status).toBe(200)
  })
  test('standalone reviews and diff decision endpoints are no longer exposed', async () => {
    const app = createTestApp(), token = await register(app)
    for (const path of ['/api/script-review-templates', '/api/scripts/story/reviews']) {
      expect((await app.request(path, authed(token))).status).toBe(404)
    }
    expect((await app.request('/api/script-documents/doc/proposals/proposal/decisions', authed(token, {
      method: 'PATCH', body: JSON.stringify({ decisions: {} }),
    }))).status).toBe(404)
  })
  test('creates an independent script and exposes account-scoped list and overview resources', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const stranger = await register(app)
    const createdResponse = await app.request('/api/scripts', authed(owner, {
      body: JSON.stringify({ initialInput: 'A courier discovers the city is a rehearsal.', locale: 'en', title: 'False City' }),
      method: 'POST',
    }))
    expect(createdResponse.status).toBe(201)
    const script = ScriptResponseSchema.parse(await createdResponse.json()).item

    const listResponse = await app.request('/api/scripts?limit=20', authed(owner))
    expect(listResponse.status).toBe(200)
    expect(ScriptListResponseSchema.parse(await listResponse.json()).items.map((item) => item.id)).toEqual([script.id])
    expect((await app.request(`/api/scripts/${script.id}`, authed(stranger))).status).toBe(404)
  })

  test('starts S1 with one versioned synopsis document and preserves manual history', async () => {
    const app = createTestApp()
    const token = await register(app)
    const created = await app.request('/api/scripts', authed(token, {
      body: JSON.stringify({ initialInput: '一个外卖员发现整座城市都是排练场。', locale: 'zh-Hans', title: '假城' }),
      method: 'POST',
    }))
    const script = ScriptResponseSchema.parse(await created.json()).item
    const started = await app.request(`/api/scripts/${script.id}/stages/1/start`, authed(token, { method: 'POST' }))
    expect(started.status).toBe(201)
    expect(ScriptStageRunResponseSchema.parse(await started.json()).item).toMatchObject({ stage: 1, status: 'running', step: 1 })

    const listed = await app.request(`/api/scripts/${script.id}/documents?docType=synopsis_package`, authed(token))
    const document = ScriptDocumentListResponseSchema.parse(await listed.json()).items[0]
    if (!document) throw new Error('Missing synopsis document.')
    const content = '受众：掌控者。\n这是作者自由书写的故事构思。'
    const saved = await app.request(`/api/script-documents/${document.id}`, authed(token, {
      body: JSON.stringify({ content, expectedVersion: document.version }),
      method: 'PUT',
    }))
    expect(saved.status).toBe(200)
    expect(ScriptDocumentResponseSchema.parse(await saved.json()).item.version).toBe(2)

    const history = await app.request(`/api/script-documents/${document.id}/history?limit=20`, authed(token))
    expect(history.status).toBe(200)
    expect(ScriptDocumentHistoryResponseSchema.parse(await history.json()).items.map((item) => item.version)).toEqual([2, 1])
  })

  test('lists and overviews carry document summaries; one body is read by id', async () => {
    const app = createTestApp()
    const token = await register(app)
    const created = await app.request('/api/scripts', authed(token, {
      body: JSON.stringify({ initialInput: '一个外卖员发现整座城市都是排练场。', locale: 'zh-Hans', title: '假城' }),
      method: 'POST',
    }))
    const script = ScriptResponseSchema.parse(await created.json()).item
    await app.request(`/api/scripts/${script.id}/stages/1/start`, authed(token, { method: 'POST' }))
    const [listed] = ScriptDocumentListResponseSchema.parse(await (await app.request(`/api/scripts/${script.id}/documents`, authed(token))).json()).items
    if (!listed) throw new Error('Missing synopsis document.')
    const body = '受众：掌控者。\n'.repeat(200)
    await app.request(`/api/script-documents/${listed.id}`, authed(token, { body: JSON.stringify({ content: body, expectedVersion: listed.version }), method: 'PUT' }))

    const rawList = await (await app.request(`/api/scripts/${script.id}/documents`, authed(token))).json() as { items: Array<Record<string, unknown>> }
    expect(rawList.items[0]).not.toHaveProperty('content')
    expect(rawList.items[0]).toMatchObject({ hasContent: true, version: 2 })
    expect(String(rawList.items[0]!.excerpt).length).toBeLessThanOrEqual(160)
    const rawOverview = await (await app.request(`/api/scripts/${script.id}/overview`, authed(token))).json() as { item: { documents: Array<Record<string, unknown>> } }
    expect(rawOverview.item.documents.every(document => !('content' in document))).toBe(true)

    const read = await app.request(`/api/script-documents/${listed.id}`, authed(token))
    expect(ScriptDocumentResponseSchema.parse(await read.json()).item).toMatchObject({ content: body, version: 2 })
  })

  test('backfills durable run events over an account-authorized websocket', async () => {
    const app = createTestApp()
    const token = await register(app)
    const created = await app.request('/api/scripts', authed(token, {
      body: JSON.stringify({ locale: 'en', title: 'Live events' }), method: 'POST',
    }))
    const script = ScriptResponseSchema.parse(await created.json()).item
    await app.request(`/api/scripts/${script.id}/stages/1/start`, authed(token, { method: 'POST' }))
    for (let i = 0; i < 123; i++) await app.screenwritingRuntime.appendEvent({ accountId: script.accountId,
      scriptId: script.id, id: `replay-${i}`, type: 'stage.started', payload: { stage: 1 }, timestamp: new Date().toISOString() })
    const first = ScriptRunEventListResponseSchema.parse(await (await app.request(`/api/scripts/${script.id}/events?limit=50`, authed(token))).json())
    const second = ScriptRunEventListResponseSchema.parse(await (await app.request(`/api/scripts/${script.id}/events?limit=50&sinceSequence=${first.nextSequence}`, authed(token))).json())
    expect(first.items).toHaveLength(50); expect(second.items).toHaveLength(50)
    expect(second.items[0]!.sequence).toBe(first.items.at(-1)!.sequence + 1)
    const server = Bun.serve({ fetch: app.fetch, port: 0, websocket })
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/scripts/${script.id}/events?sinceSequence=0`, {
      headers: { Cookie: `mina_session=${token}` },
    })
    const events: ScriptRunEvent[] = []
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return
      const parsed = ScriptRunEventSchema.safeParse(JSON.parse(event.data))
      if (parsed.success) events.push(parsed.data)
    })
    try {
      await waitForOpen(socket)
      await waitFor(() => events.some((event) => event.id === 'replay-122'))
      expect(events[0]?.sequence).toBe(1)
      expect(new Set(events.map(event => event.id)).size).toBe(events.length)
      await app.screenwritingRuntime.appendEvent({ accountId: script.accountId, scriptId: script.id, id: 'live-after-replay',
        type: 'stage.started', payload: { stage: 1 }, timestamp: new Date().toISOString() })
      await waitFor(() => events.some(event => event.id === 'live-after-replay'))
    } finally {
      socket.close()
      await server.stop(true)
    }
  })

  test('progress reconnect snapshots and realtime observations preserve cursors and process visibility', async () => {
    const app = createTestApp(), token = await register(app), stranger = await register(app)
    const created = await app.request('/api/scripts', authed(token, { method: 'POST', body: JSON.stringify({ locale: 'en', title: 'Progress' }) }))
    const script = ScriptResponseSchema.parse(await created.json()).item
    const at = Date.now()
    await app.screenwritingRuntime.createStageRun({ accountId: script.accountId, id: 'progress-route-stage', scriptId: script.id,
      sessionId: 'progress-route-session', stage: 1, status: 'running', timestamp: new Date(at).toISOString() })
    const snapshot: ScriptRunEvent = { id: 'progress-snapshot', scriptId: script.id, sequence: 0, type: 'stream.progress', createdAt: new Date(at).toISOString(),
      payload: { stepRunId: 'hidden-step', phase: 'model_progress', modelCallId: 'call', modelState: 'text', modelCallStartedAt: at,
        modelObservedAt: at, modelTextCharacters: 1, modelReasoningEvents: 0, modelProgressEvents: 1, secretPrompt: 'private method text' } }
    let reads = 0
    Object.assign(app.screenwritingServices, { progress: { async list(accountId: string, scriptId: string) {
      reads++; expect(accountId).toBe(script.accountId); expect(scriptId).toBe(script.id); return [snapshot]
    } } })
    const response = await app.request(`/api/scripts/${script.id}/events`, authed(token))
    const parsed = ScriptRunEventListResponseSchema.parse(await response.json())
    expect(parsed.items).toEqual([])
    expect(parsed.observations?.[0]?.payload).toMatchObject({ modelTextCharacters: 1, detailsVisible: false })
    expect(JSON.stringify(parsed)).not.toContain('private method text')
    const readsBeforeUnauthorized = reads
    expect((await app.request(`/api/scripts/${script.id}/events`, authed(stranger))).status).toBe(404)
    expect(reads).toBe(readsBeforeUnauthorized)
    const server = Bun.serve({ fetch: app.fetch, port: 0, websocket })
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/scripts/${script.id}/events?sinceSequence=0`, { headers: { Cookie: `mina_session=${token}` } })
    const events: ScriptRunEvent[] = []
    socket.addEventListener('message', message => events.push(ScriptRunEventSchema.parse(JSON.parse(String(message.data)))))
    try {
      await waitForOpen(socket); await waitFor(() => events.length === 1)
      expect(events[0]?.type).toBe('stream.progress'); expect(events[0]?.sequence).toBe(0)
      app.screenwritingServices.events.publish({ ...snapshot, id: 'progress-new', payload: { ...snapshot.payload, modelObservedAt: at + 1, modelTextCharacters: 2 } })
      await waitFor(() => events.length === 2)
      expect(events[1]?.payload.modelTextCharacters).toBe(2)
      expect(JSON.stringify(events)).not.toContain('private method text')
      await app.screenwritingRuntime.appendEvent({ accountId: script.accountId, scriptId: script.id, id: 'durable-after-progress',
        type: 'stage.started', payload: { stage: 1 }, timestamp: new Date().toISOString() })
      await waitFor(() => events.some(event => event.id === 'durable-after-progress'))
      expect(events.at(-1)?.sequence).toBe(1)
    } finally { socket.close(); await server.stop(true) }
  })

  test('checks account risk and balance before starting a billable AI step', async () => {
    const app = createTestApp({ defaultRegisteredCreditBalance: 0 })
    const token = await register(app)
    const created = await app.request('/api/scripts', authed(token, {
      body: JSON.stringify({ initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'No balance' }), method: 'POST',
    }))
    const script = ScriptResponseSchema.parse(await created.json()).item
    await app.request(`/api/scripts/${script.id}/stages/1/start`, authed(token, { method: 'POST' }))
    const response = await app.request(`/api/scripts/${script.id}/stages/1/steps`, authed(token, {
      body: JSON.stringify({}), method: 'POST',
    }))
    expect(response.status).toBe(402)
  })

  test('polls older runs without routing verdicts and reads them per run', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const stranger = await register(app)
    const created = await app.request('/api/scripts', authed(owner, {
      body: JSON.stringify({ locale: 'en', title: 'Routing on demand' }), method: 'POST',
    }))
    const script = ScriptResponseSchema.parse(await created.json()).item
    const started = await app.request(`/api/scripts/${script.id}/stages/1/start`, authed(owner, { method: 'POST' }))
    const stageRun = ScriptStageRunResponseSchema.parse(await started.json()).item
    const routing = { status: 'completed' as const, decisions: [{ key: 'M07', name: 'Protagonist', activate: true, reason: 'The author asked for it.' }] }
    const run = (id: string, startedAt: string): ScriptStepRun => ({
      id, accountId: script.accountId, stageRunId: stageRun.id, stage: 1, step: 1, cursorFrom: 0, cursorTo: 0, attempt: 0,
      status: 'succeeded', promptSource: 'user', moduleKeys: ['M07'], moduleNames: { M07: 'Protagonist' },
      moduleFingerprints: { M07: 'f' }, routing, violations: [], startedAt,
    })
    // Newest first, as the step list is ordered.
    app.screenwritingRuntime.stepRuns.set('script_step_run_newer', run('script_step_run_newer', '2026-11-10T10:00:00.000Z'))
    app.screenwritingRuntime.stepRuns.set('script_step_run_older', run('script_step_run_older', '2026-11-10T09:00:00.000Z'))

    const polled = ScriptStepRunListResponseSchema.parse(await (await app.request(`/api/scripts/${script.id}/steps?view=compact`, authed(owner))).json()).items
    expect(polled.find(item => item.id === 'script_step_run_newer')).toMatchObject({ routing })
    const older = polled.find(item => item.id === 'script_step_run_older')
    expect(older?.routing).toBeUndefined()
    expect(older?.routingOmitted).toBe(true)

    const read = await app.request(`/api/scripts/${script.id}/steps/script_step_run_older/routing`, authed(owner))
    expect(ScriptStepRoutingResponseSchema.parse(await read.json()).item).toEqual(routing)
    expect((await app.request(`/api/scripts/${script.id}/steps/script_step_run_older/routing`, authed(stranger))).status).toBe(404)
  })

  test('keeps step model traces account scoped', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const stranger = await register(app)
    const created = await app.request('/api/scripts', authed(owner, {
      body: JSON.stringify({ locale: 'en', title: 'Trace scope' }), method: 'POST',
    }))
    const script = ScriptResponseSchema.parse(await created.json()).item

    const trace = await app.request(`/api/scripts/${script.id}/steps/script_step_run_missing/trace`, authed(owner))
    expect(trace.status).toBe(404)
    expect((await app.request(
      `/api/scripts/${script.id}/steps/script_step_run_missing/trace`,
      authed(stranger),
    )).status).toBe(404)
  })
})
