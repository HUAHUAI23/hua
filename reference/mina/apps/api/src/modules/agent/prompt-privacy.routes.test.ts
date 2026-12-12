import { describe, expect, test } from 'bun:test'
import { AuthResponseSchema } from '@mina/contracts/modules/accounts'
import { ChatMessageListResponseSchema, ChatThreadResponseSchema, type ChatRunStepEvent } from '@mina/contracts/modules/chat'
import { ScriptPlaybookListResponseSchema, ScriptPlaybookResponseSchema, ScriptPlaybookEditorWorkflowSchema, ScriptPlaybookChoicesResponseSchema } from '@mina/contracts/modules/screenwriting'
import { PromptPackageResponseSchema } from '@mina/contracts/modules/agent/prompt-package'
import { websocket } from 'hono/bun'
import { createTestApp } from '../../test/app'
import type { AssistantChatResponder, GenerateAssistantMessageInput } from '../chat/assistant-responder'
import { SYSTEM_PROMPT_PACKAGE_ID } from './services/prompt-modules.service'

const SECRET = 'PRIVATE SYSTEM PROMPT MUST NOT ESCAPE'
const register = async (app: ReturnType<typeof createTestApp>) => {
  const response = await app.request('/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: `privacy_${crypto.randomUUID().slice(0, 8)}`, email: `${crypto.randomUUID()}@example.com`, password: 'correct horse battery staple' }),
  })
  expect(response.status).toBe(201)
  return AuthResponseSchema.parse(await response.json())
}
const headers = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' })
const waitFor = async (predicate: () => boolean | Promise<boolean>) => {
  const deadline = Date.now() + 3000
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error('Privacy test timed out')
    await Bun.sleep(10)
  }
}

describe('prompt privacy HTTP boundaries', () => {
  test('ordinary users cannot read or copy either system pack through direct endpoints', async () => {
    const app = createTestApp(), auth = await register(app), h = headers(auth.session.token)
    expect(await (await app.request('/api/agent/prompt-packages', { headers: h })).json()).toEqual({ items: [] })
    expect(await (await app.request('/api/script-playbooks', { headers: h })).json()).toEqual({ items: [] })
    const choices = ScriptPlaybookChoicesResponseSchema.parse(await (await app.request('/api/script-playbook-choices', { headers: h })).json())
    expect(choices.items).toEqual([expect.objectContaining({ isSystem: true, source: 'system', readable: false })])
    expect(JSON.stringify(choices)).not.toContain(SECRET)
    for (const suffix of ['/export', '/chains/conversation.general/prompt-modules', '/chains/conversation.general/prompt-preview']) {
      expect((await app.request(`/api/agent/prompt-packages/${SYSTEM_PROMPT_PACKAGE_ID}${suffix}`, { headers: h })).status).toBe(404)
    }
    await app.adminUsersRepository.updateUserRole({ userId: auth.user.id, role: 'admin', updatedAt: new Date().toISOString() })
    const system = ScriptPlaybookListResponseSchema.parse(await (await app.request('/api/script-playbooks', { headers: h })).json()).items[0]!
    const snapshotResponse = await app.request(`/api/script-playbooks/${system.id}/workflow`, { headers: h })
    expect(snapshotResponse.status).toBe(200)
    const snapshot = ScriptPlaybookEditorWorkflowSchema.parse(await snapshotResponse.json())
    expect(snapshot.modules.length).toBeGreaterThan(0)
    expect((await app.request(`/api/script-playbooks/${system.id}/workflow`, { method: 'PUT', headers: h, body: JSON.stringify({ stages: snapshot.stages, expectedRevision: system.revision }) })).status).toBe(403)
    expect((await app.request(`/api/agent/prompt-packages/${SYSTEM_PROMPT_PACKAGE_ID}`, { method: 'PATCH', headers: h, body: JSON.stringify({ name: 'Changed' }) })).status).toBe(403)
    await app.adminUsersRepository.updateUserRole({ userId: auth.user.id, role: 'user', updatedAt: new Date().toISOString() })
    for (const suffix of ['/workflow', '/export', '/stages/1', '/modules', `/modules/${snapshot.modules[0]!.key}`]) {
      const response = await app.request(`/api/script-playbooks/${system.id}${suffix}`, { headers: h })
      expect(response.status).toBe(404)
    }
    const fork = await app.request('/api/script-playbooks', { method: 'POST', headers: h, body: JSON.stringify({ name: 'Bypass', sourceId: system.id, mode: 'fork', isAdmin: true }) })
    expect(fork.status).toBe(404)
  })

  test('new packages use authenticated role, never caller-supplied mode or flags', async () => {
    const app = createTestApp(), auth = await register(app), h = headers(auth.session.token)
    for (const admin of [false, true]) {
      if (admin) await app.adminUsersRepository.updateUserRole({ userId: auth.user.id, role: 'admin', updatedAt: new Date().toISOString() })
      const response = await app.request('/api/agent/prompt-packages', { method: 'POST', headers: h, body: JSON.stringify({ name: 'Personal', mode: 'system_default', isSystem: true, isAdmin: true }) })
      const item = PromptPackageResponseSchema.parse(await response.json()).item
      expect(item.isSystem).toBe(false)
      expect(item.moduleCount > 0).toBe(admin)
      expect((await app.request(`/api/agent/prompt-packages/${item.id}/activate`, { method: 'POST', headers: h })).status).toBe(200)
      expect((await app.request(`/api/agent/prompt-packages/${item.id}/deactivate`, { method: 'POST', headers: h })).status).toBe(200)
      const scriptResponse = await app.request('/api/script-playbooks', { method: 'POST', headers: h, body: JSON.stringify({ name: 'Personal', mode: 'fork', isSystem: true }) })
      const method = ScriptPlaybookResponseSchema.parse(await scriptResponse.json()).item
      expect(method.isSystem).toBe(false)
      const snapshot = ScriptPlaybookEditorWorkflowSchema.parse(await (await app.request(`/api/script-playbooks/${method.id}/workflow`, { headers: h })).json())
      expect(snapshot.modules.length > 0).toBe(admin)
      expect(snapshot.stages.some(stage => stage.instruction.length > 0)).toBe(admin)
    }
  })
})

class TracedAssistant implements AssistantChatResponder {
  input?: GenerateAssistantMessageInput
  constructor(private readonly source: 'system' | 'user') {}
  isEnabled() { return true }
  async streamAssistantMessage(input: GenerateAssistantMessageInput) {
    this.input = input
    input.publishStep?.({ kind: 'llm', status: 'complete', stepId: 'storyboard.generate', preview: SECRET,
      data: { promptSource: this.source, requestSystem: SECRET } })
    return { parts: [{ type: 'text' as const, text: 'User-facing work' }], status: 'sent' as const }
  }
}

for (const source of ['system', 'user'] as const) test(`canvas and studio history, trace and socket respect ${source} provenance`, async () => {
  const assistant = new TracedAssistant(source), app = createTestApp({ assistantChatResponder: assistant })
  const auth = await register(app), h = headers(auth.session.token)
  const thread = ChatThreadResponseSchema.parse(await (await app.request('/api/chat/threads', { method: 'POST', headers: h, body: '{}' })).json()).item
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket })
  const socket = new WebSocket(`ws://localhost:${server.port}/api/chat/threads/${thread.id}/events`, { headers: { Cookie: `mina_session=${auth.session.token}` } })
  const events: ChatRunStepEvent[] = []
  socket.addEventListener('message', event => { const parsed = JSON.parse(String(event.data)); if (parsed.type === 'chat.run.step') events.push(parsed) })
  try {
    await new Promise<void>((resolve, reject) => { socket.addEventListener('open', () => resolve(), { once: true }); socket.addEventListener('error', () => reject(new Error('socket failed')), { once: true }) })
    await app.request(`/api/chat/threads/${thread.id}/messages`, { method: 'POST', headers: h, body: JSON.stringify({ chainKey: 'production.storyboard_to_video', parts: [{ type: 'text', text: 'Write' }] }) })
    const readMessages = async () => ChatMessageListResponseSchema.parse(await (await app.request(`/api/chat/threads/${thread.id}/messages`, { headers: h })).json()).items
    await waitFor(async () => (await readMessages()).some(message => message.role === 'assistant' && message.status === 'sent'))
    await waitFor(() => events.length === 1)
    expect(JSON.stringify(events).includes(SECRET)).toBe(source === 'user')
    const message = (await readMessages()).find(message => message.role === 'assistant')!
    expect(JSON.stringify(message).includes(SECRET)).toBe(source === 'user')
    expect(message.parts).toEqual([{ type: 'text', text: 'User-facing work' }])
    const input = assistant.input!
    for (const promptSource of ['system', 'user'] as const) await app.agentLlmCallsRepository.insert({
      accountId: input.accountId, id: `call_${promptSource}`, messageId: message.id, threadId: thread.id, runId: input.run!.id,
      stepId: 'storyboard.generate', attempt: 1, durationMs: 1, purpose: 'generate', promptSource,
      startedAt: new Date(), finishedAt: new Date(), providerName: 'test', requestSystem: `${promptSource}:${SECRET}`, requestMessages: [], responseText: 'result',
    })
    const tracePath = `/api/chat/threads/${thread.id}/messages/${message.id}/trace`
    const ordinaryTrace = await (await app.request(tracePath, { headers: h })).json() as { items: unknown[] }
    expect(ordinaryTrace.items).toHaveLength(source === 'user' ? 1 : 0)
    if (source === 'user') expect(ordinaryTrace.items[0]).toMatchObject({ promptSource: 'user' })
    await app.adminUsersRepository.updateUserRole({ userId: auth.user.id, role: 'admin', updatedAt: new Date().toISOString() })
    expect(JSON.stringify(await readMessages())).toContain(SECRET)
    const adminTrace = await (await app.request(tracePath, { headers: h })).json() as { items: unknown[] }
    expect(adminTrace.items).toHaveLength(2)
  } finally {
    socket.close()
    await server.stop(true)
  }
})

for (const source of ['system', 'user'] as const) test(`script work process protects ${source} history, socket replay and trace`, async () => {
  const app = createTestApp(), auth = await register(app), h = headers(auth.session.token)
  const created = await app.request('/api/scripts', { method: 'POST', headers: h, body: JSON.stringify({ title: 'Privacy script', locale: 'zh-Hans' }) })
  const { item: script } = await created.json() as { item: { id: string; accountId: string } }
  const stage = await app.screenwritingServices.stages.start(script.accountId, script.id, 1)
  const { stepRun } = await app.screenwritingRuntime.createOrFindStepRun({
    accountId: script.accountId, id: 'privacy_step', stageRunId: stage.id, stage: 1, step: 1, attempt: 0,
    cursorFrom: 0, cursorTo: 0, modelTier: 'main', moduleKeys: [SECRET], moduleFingerprints: { [SECRET]: 'hash' },
    stageInstructionHash: 'hash', timestamp: new Date().toISOString(), promptSource: source,
  })
  const append = () => app.screenwritingRuntime.appendEvent({ accountId: script.accountId, id: crypto.randomUUID(), scriptId: script.id, type: 'step.started',
    timestamp: new Date().toISOString(), payload: { stepRunId: stepRun.id, stepTitle: '创作梗概', moduleKeys: [SECRET], requestSystem: SECRET } })
  await append()
  app.screenwritingServices.scripts.stepTrace = async () => ({ items: [{
    id: 'script_call', stepRunId: stepRun.id, purpose: 'step', attempt: 0, credentialSource: 'system', modelTier: 'main', providerName: 'test',
    requestSystem: SECRET, requestMessages: [], responseText: 'Final work', durationMs: 1, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
  }] })
  const tracePath = `/api/scripts/${script.id}/steps/${stepRun.id}/trace`
  const read = async (path: string) => (await app.request(path, { headers: h })).json()
  expect(JSON.stringify(await read(`/api/scripts/${script.id}/steps`)).includes(SECRET)).toBe(source === 'user')
  expect(JSON.stringify(await read(`/api/scripts/${script.id}/events`)).includes(SECRET)).toBe(source === 'user')
  expect(JSON.stringify(await read(tracePath)).includes(SECRET)).toBe(source === 'user')
  // Activating another method must not change the historical run's permission.
  const own = await app.screenwritingServices.playbooks.create(script.accountId, { name: 'New active', description: '', mode: 'blank' })
  await app.screenwritingServices.playbooks.setDefault(script.accountId, own.id)
  expect(JSON.stringify(await read(tracePath)).includes(SECRET)).toBe(source === 'user')
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket })
  const socket = new WebSocket(`ws://localhost:${server.port}/api/scripts/${script.id}/events`, { headers: { Cookie: `mina_session=${auth.session.token}` } })
  const received: Array<{ type: string }> = []
  socket.addEventListener('message', event => received.push(JSON.parse(String(event.data))))
  try {
    await waitFor(() => received.some(event => event.type === 'step.started'))
    await append()
    await waitFor(() => received.filter(event => event.type === 'step.started').length === 2)
    expect(JSON.stringify(received).includes(SECRET)).toBe(source === 'user')
    await app.adminUsersRepository.updateUserRole({ userId: auth.user.id, role: 'admin', updatedAt: new Date().toISOString() })
    expect(JSON.stringify(await read(`/api/scripts/${script.id}/steps`))).toContain(SECRET)
    expect(JSON.stringify(await read(`/api/scripts/${script.id}/events`))).toContain(SECRET)
    expect(JSON.stringify(await read(tracePath))).toContain(SECRET)
  } finally {
    socket.close()
    await server.stop(true)
  }
})

test('a personal retry cannot inherit a system attempt preview from the persisted timeline', async () => {
  let attempts = 0
  const assistant: AssistantChatResponder = {
    isEnabled: () => true,
    async streamAssistantMessage(input) {
      attempts++
      if (attempts === 1) {
        input.publishStep?.({ kind: 'llm', status: 'delta', stepId: 'chain.generate', preview: SECRET, data: { promptSource: 'system' } })
        throw new Error('fetch failed')
      }
      for (let index = 0; index < 3; index++) input.publishStep?.({ kind: 'llm', status: 'complete', stepId: 'chain.generate', data: { promptSource: 'user' } })
      return { parts: [{ type: 'text', text: 'Personal result' }], status: 'sent' }
    },
  }
  const app = createTestApp({ assistantChatResponder: assistant }), auth = await register(app), h = headers(auth.session.token)
  const thread = ChatThreadResponseSchema.parse(await (await app.request('/api/chat/threads', { method: 'POST', headers: h, body: '{}' })).json()).item
  await app.request(`/api/chat/threads/${thread.id}/messages`, { method: 'POST', headers: h, body: JSON.stringify({ parts: [{ type: 'text', text: 'Retry' }] }) })
  const read = async () => ChatMessageListResponseSchema.parse(await (await app.request(`/api/chat/threads/${thread.id}/messages`, { headers: h })).json()).items
  // Provider failures now require an explicit retry so paid calls are not
  // repeated automatically. Exercise the same persisted privacy boundary.
  await waitFor(async () => (await read()).some(item => item.role === 'assistant' && item.status === 'failed'))
  const failed = (await read()).find(item => item.role === 'assistant' && item.status === 'failed')!
  const retry = await app.request(`/api/chat/threads/${thread.id}/messages/${failed.id}/retry`, { method: 'POST', headers: h, body: '{}' })
  expect(retry.status).toBe(200)
  await waitFor(async () => (await read()).some(item => item.role === 'assistant' && item.status === 'sent'))
  expect(attempts).toBe(2)
  const message = (await read()).find(item => item.role === 'assistant')!
  expect(message.runTimeline?.steps[0]?.data?.detailsVisible).toBe(true)
  expect(message.runTimeline?.steps[0]?.preview).toBe('')
  expect(JSON.stringify(message)).not.toContain(SECRET)
})

test('a user an administrator granted AI work details reads system script history like an administrator', async () => {
  const app = createTestApp(), auth = await register(app), h = headers(auth.session.token)
  const created = await app.request('/api/scripts', { method: 'POST', headers: h, body: JSON.stringify({ title: 'Granted script', locale: 'zh-Hans' }) })
  const { item: script } = await created.json() as { item: { id: string; accountId: string } }
  const stage = await app.screenwritingServices.stages.start(script.accountId, script.id, 1)
  const { stepRun } = await app.screenwritingRuntime.createOrFindStepRun({
    accountId: script.accountId, id: 'granted_step', stageRunId: stage.id, stage: 1, step: 1, attempt: 0,
    cursorFrom: 0, cursorTo: 0, modelTier: 'main', moduleKeys: [SECRET], moduleFingerprints: { [SECRET]: 'hash' },
    stageInstructionHash: 'hash', timestamp: new Date().toISOString(), promptSource: 'system',
  })
  await app.screenwritingRuntime.appendEvent({ accountId: script.accountId, id: crypto.randomUUID(), scriptId: script.id, type: 'step.started',
    timestamp: new Date().toISOString(), payload: { stepRunId: stepRun.id, stepTitle: '创作梗概', moduleKeys: [SECRET], requestSystem: SECRET } })
  app.screenwritingServices.scripts.stepTrace = async () => ({ items: [{
    id: 'script_call', stepRunId: stepRun.id, purpose: 'creative', attempt: 0, credentialSource: 'system', modelTier: 'main', providerName: 'test',
    requestSystem: SECRET, requestMessages: [], responseText: 'Final work', durationMs: 1, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
  }] })
  const paths = [`/api/scripts/${script.id}/steps`, `/api/scripts/${script.id}/events`, `/api/scripts/${script.id}/steps/${stepRun.id}/trace`]
  const readAll = async () => Promise.all(paths.map(async path => JSON.stringify(await (await app.request(path, { headers: h })).json())))
  expect((await readAll()).some(body => body.includes(SECRET))).toBe(false)
  await app.adminUsersRepository.updateUserAiProcessVisibility({ userId: auth.user.id, visible: true, updatedAt: new Date().toISOString() })
  expect((await readAll()).every(body => body.includes(SECRET))).toBe(true)
  await app.adminUsersRepository.updateUserAiProcessVisibility({ userId: auth.user.id, visible: false, updatedAt: new Date().toISOString() })
  expect((await readAll()).some(body => body.includes(SECRET))).toBe(false)
})
