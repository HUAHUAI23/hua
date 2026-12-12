import { describe, expect, test } from 'bun:test'
import { AuthResponseSchema, type AuthResponse } from '@mina/contracts/modules/accounts'
import {
  ChatEventSchema,
  ChatMessageListResponseSchema,
  ChatMessageResponseSchema,
  ChatThreadListResponseSchema,
  ChatThreadResponseSchema,
  type ChatEvent,
} from '@mina/contracts/modules/chat'
import { AgentMessageTraceResponseSchema } from '@mina/contracts/modules/agent/llm-trace'
import { MediaObjectResponseSchema } from '@mina/contracts/modules/media/media-object'
import { websocket } from 'hono/bun'

import { createTestApp } from '../../test/app'
import { languageModelNotOffered } from '../language-models/platform-language-models.service'
import { pdf, docx } from '../../test/builders/document-attachments'
import { buildCreateAgentPlanInput } from '../../test/builders/agent/agent-plan-builder'
import type {
  AssistantChatResponder,
  GenerateAssistantMessageInput,
  GenerateAssistantMessageResult,
  StreamAssistantMessageDelta,
} from './assistant-responder'

class OnceFailingRouteAssistant implements AssistantChatResponder {
  calls: GenerateAssistantMessageInput[] = []
  failuresRemaining = 1

  isEnabled(): boolean {
    return true
  }

  async generateAssistantMessage(input: GenerateAssistantMessageInput): Promise<GenerateAssistantMessageResult> {
    return this.streamAssistantMessage(input, () => undefined)
  }

  async streamAssistantMessage(
    input: GenerateAssistantMessageInput,
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    this.calls.push(input)
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1
      throw new Error('fetch failed')
    }
    const text = 'Retried route assistant response.'
    await onDelta({ delta: text, text })
    return {
      parts: [{ type: 'text', text }],
      status: 'sent',
    }
  }
}

class DebugPlanRouteAssistant implements AssistantChatResponder {
  readonly planId = 'agent_plan_debug_route'

  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(): Promise<GenerateAssistantMessageResult> {
    return {
      parts: [
        {
          applied: [{ assetRef: 'char_duobao', op: 'create_asset', status: 'applied' }],
          rejected: [{ op: 'create_asset', reason: 'foreign key failed', status: 'rejected' }],
          type: 'asset_changes',
        },
        {
          blockedCount: 0,
          chainKey: 'production.single_shot',
          failedCount: 0,
          itemCount: 1,
          planId: this.planId,
          status: 'planned',
          type: 'plan',
        },
        { type: 'text', text: 'Debug plan ready.' },
      ],
      status: 'sent',
    }
  }
}

class StepPublishingRouteAssistant implements AssistantChatResponder {
  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(input: GenerateAssistantMessageInput): Promise<GenerateAssistantMessageResult> {
    input.publishStep?.({
      data: { chainKey: 'assets.extract', concurrency: 4, index: 1, total: 3 },
      kind: 'llm',
      status: 'start',
      stepId: 'asset.1.prompt.generate',
    })
    input.publishStep?.({
      data: { chainKey: 'assets.extract', concurrency: 4, index: 1, total: 3 },
      kind: 'llm',
      preview: '{"basePrompt":"hero"}',
      status: 'delta',
      stepId: 'asset.1.prompt.generate',
    })
    input.publishStep?.({
      data: { chainKey: 'assets.extract', concurrency: 4, index: 1, total: 3 },
      kind: 'llm',
      status: 'complete',
      stepId: 'asset.1.prompt.generate',
    })
    return {
      parts: [{ type: 'text', text: 'Route step response.' }],
      status: 'sent',
    }
  }
}

const pngBytes = new Uint8Array([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
])

const readItemId = (value: unknown): string => {
  if (
    value &&
    typeof value === 'object' &&
    'item' in value &&
    value.item &&
    typeof value.item === 'object' &&
    'id' in value.item &&
    typeof value.item.id === 'string'
  ) {
    return value.item.id
  }
  throw new Error('Response did not include an item id.')
}

const waitForTimestampBoundary = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 2))
}

const waitFor = async (predicate: () => boolean | Promise<boolean>): Promise<void> => {
  const startedAt = Date.now()
  while (!await predicate()) {
    if (Date.now() - startedAt > 2_000) {
      throw new Error('Timed out waiting for chat route test condition.')
    }
    await Bun.sleep(10)
  }
}

const waitForOpen = (socket: WebSocket): Promise<void> =>
  new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true })
    socket.addEventListener('error', () => reject(new Error('WebSocket connection failed.')), { once: true })
  })

const collectChatEvents = (socket: WebSocket): ChatEvent[] => {
  const events: ChatEvent[] = []
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') {
      return
    }
    const parsed = ChatEventSchema.safeParse(JSON.parse(event.data))
    if (parsed.success) {
      events.push(parsed.data)
    }
  })
  return events
}

const register = async (app: ReturnType<typeof createTestApp>): Promise<string> => {
  const auth = await registerAuth(app)
  return auth.session.token
}

const registerAdmin = async (app: ReturnType<typeof createTestApp>): Promise<string> => {
  const auth = await registerAuth(app)
  await app.adminUsersRepository.updateUserRole({ userId: auth.user.id, role: 'admin', updatedAt: new Date().toISOString() })
  return auth.session.token
}

const registerAuth = async (app: ReturnType<typeof createTestApp>): Promise<AuthResponse> => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      email: `chat-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `chat_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return AuthResponseSchema.parse(await response.json())
}

const createWorkflow = async (app: ReturnType<typeof createTestApp>, token: string): Promise<string> => {
  const response = await app.request('/api/workflows', {
    body: JSON.stringify({ edges: [], name: 'Chat canvas', nodes: [] }),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return readItemId(await response.json())
}

const createThread = async (
  app: ReturnType<typeof createTestApp>,
  token: string,
  workflowId: string,
): Promise<string> => {
  const response = await app.request('/api/chat/threads', {
    body: JSON.stringify({ workflowId }),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return ChatThreadResponseSchema.parse(await response.json()).item.id
}

const uploadChatImage = async (app: ReturnType<typeof createTestApp>, token: string): Promise<string> => {
  const form = new FormData()
  form.set('file', new File([pngBytes], 'reference.png', { type: 'image/png' }))
  form.set('purpose', 'chat_attachment')
  form.set('retention', 'project_scoped')
  const response = await app.request('/api/media-objects', {
    body: form,
    headers: { Authorization: `Bearer ${token}` },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return MediaObjectResponseSchema.parse(await response.json()).item.id
}

const uploadChatFile = async (app: ReturnType<typeof createTestApp>, token: string, file = new File(['plain text attachment'], 'notes.txt', { type: 'text/plain' })): Promise<string> => {
  const form = new FormData()
  form.set('file', file)
  form.set('purpose', 'chat_attachment')
  form.set('retention', 'project_scoped')
  const response = await app.request('/api/media-objects', {
    body: form,
    headers: { Authorization: `Bearer ${token}` },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  const mediaObject = MediaObjectResponseSchema.parse(await response.json()).item
  expect(mediaObject.kind).toBe('file')
  return mediaObject.id
}

const uploadWorkflowImage = async (app: ReturnType<typeof createTestApp>, token: string): Promise<string> => {
  const form = new FormData()
  form.set('file', new File([pngBytes], 'workflow.png', { type: 'image/png' }))
  form.set('purpose', 'workflow_slot')
  form.set('retention', 'project_scoped')
  const response = await app.request('/api/media-objects', {
    body: form,
    headers: { Authorization: `Bearer ${token}` },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return MediaObjectResponseSchema.parse(await response.json()).item.id
}

describe('chat routes', () => {
  test('a reconnect gets a bounded active snapshot and authorized HTTP repair, then the complete document', async () => {
    const release = Promise.withResolvers<void>()
    const document = '中😀'.repeat(20000)
    let calls = 0
    const assistant: AssistantChatResponder = {
      isEnabled: () => true,
      async streamAssistantMessage(_input, onDelta) {
        calls++
        await onDelta({ delta: document, text: document })
        await release.promise
        return { status: 'sent', parts: [{ type: 'document', protocol: 'markdown', text: document }] }
      },
    }
    const app = createTestApp({ assistantChatResponder: assistant })
    const token = await register(app), stranger = await register(app)
    const threadId = await createThread(app, token, await createWorkflow(app, token))
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const server = Bun.serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0, websocket })
    let socket: WebSocket | undefined
    try {
      expect((await app.request(`/api/chat/threads/${threadId}/messages`, {
        method: 'POST', headers, body: JSON.stringify({ parts: [{ type: 'text', text: 'Write a long document.' }] }),
      })).status).toBe(201)
      await waitFor(() => calls === 1)
      let preview: ReturnType<typeof ChatMessageListResponseSchema.parse>['items'][number] | undefined
      await waitFor(async () => {
        const response = await app.request(`/api/chat/threads/${threadId}/messages`, { headers })
        preview = ChatMessageListResponseSchema.parse(await response.json()).items.find(message => message.role === 'assistant')
        return preview?.stream?.length === document.length
      })
      expect(preview?.parts[0]).toEqual({ type: 'text', text: document.slice(preview!.stream!.offset) })
      expect(preview!.stream!.offset).toBeGreaterThan(0)
      const path = `/api/chat/threads/${threadId}/messages/${preview!.id}`
      const response = await app.request(path, { headers })
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(ChatMessageResponseSchema.parse(await response.json()).item.stream).toEqual(preview!.stream)
      expect([403, 404]).toContain((await app.request(path, { headers: { Authorization: `Bearer ${stranger}` } })).status)
      socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/chat/threads/${threadId}/events`, ['mina-chat', `mina-token.${token}`])
      const events = collectChatEvents(socket)
      await waitForOpen(socket)
      await waitFor(() => events.some(event => event.type === 'chat.message.snapshot'))
      expect(events[0]).toMatchObject({ type: 'chat.connected', protocol: 2 })
      expect(events.find(event => event.type === 'chat.message.snapshot')).toMatchObject({
        text: document.slice(preview!.stream!.offset), stream: preview!.stream,
      })
      release.resolve()
      await waitFor(() => events.some(event => event.type === 'chat.message.updated' && event.message.status === 'sent'))
      const final = ChatMessageResponseSchema.parse(await (await app.request(path, { headers })).json()).item
      expect(final.stream).toBeUndefined()
      expect(final.generation).toEqual(preview!.generation)
      expect(final.parts).toEqual([{ type: 'document', protocol: 'markdown', text: document }])
      expect(calls).toBe(1)
    } finally { release.resolve(); socket?.close(); await server.stop(true) }
  })

  test('node-form optimization with three reference images reaches the assistant instead of returning 500', async () => {
    const assistant = new OnceFailingRouteAssistant()
    assistant.failuresRemaining = 0
    const app = createTestApp({ assistantChatResponder: assistant })
    const token = await register(app)
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const imageIds = await Promise.all([1, 2, 3].map(() => uploadWorkflowImage(app, token)))
    const createdWorkflow = await app.request('/api/workflows', {
      method: 'POST', headers,
      body: JSON.stringify({ name: 'Storyboard shot', edges: [], nodes: [{
        id: 'shot', type: 'video_generation', position: { x: 0, y: 0 },
        data: { nodeType: 'video_generation', title: '第 2 镜', config: { task: {
          kind: 'video_generation', provider: 'dev', model: 'dev-video', prompt: 'A quiet room', params: {},
        } }, mediaSlots: {} },
      }] }),
    })
    expect(createdWorkflow.status).toBe(201)
    const workflowId = readItemId(await createdWorkflow.json())
    const createdThread = await app.request('/api/chat/threads', {
      method: 'POST', headers, body: JSON.stringify({ workflowId, nodeId: 'shot', purpose: 'node_form' }),
    })
    expect(createdThread.status).toBe(201)
    const threadId = readItemId(await createdThread.json())
    const payload = {
      chainKey: 'production.node_form_revise', parts: [{ type: 'text', text: '如何优化' }],
      formTarget: { baseHash: 'nfs_untrusted', workflowId, nodeId: 'shot',
        kind: 'video_generation', provider: 'dev', model: 'dev-video', prompt: 'A quiet room', params: {},
        mediaSlots: imageIds.map((mediaObjectId, order) => ({ slot: 'referenceImages', slotItemId: `reference-${order}`, order,
          source: { type: 'media_object', mediaObjectId } })),
      },
    }
    const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
      method: 'POST', headers, body: JSON.stringify(payload),
    })
    expect(response.status).toBe(201)
    await waitFor(() => assistant.calls.length === 1)
    expect(assistant.calls[0]?.run?.formTarget?.mediaSlots).toHaveLength(3)
    expect(assistant.calls[0]?.run?.formTarget?.baseHash).not.toBe('nfs_untrusted')
    const invalid = await app.request(`/api/chat/threads/${threadId}/messages`, {
      method: 'POST', headers, body: JSON.stringify({ ...payload, formTarget: { ...payload.formTarget,
        mediaSlots: [{ ...payload.formTarget.mediaSlots[0], source: { type: 'node_output', nodeId: 'upstream', resolve: 'run_output' } }],
      } }),
    })
    expect(invalid.status).toBe(400)
    expect(assistant.calls).toHaveLength(1)
  })

  test('creates a distinct thread per request and rejects threads on workflows the actor does not own', async () => {
    const app = createTestApp()
    const ownerToken = await register(app)
    const otherToken = await register(app)
    const workflowId = await createWorkflow(app, ownerToken)
    const firstThreadId = await createThread(app, ownerToken, workflowId)
    const secondThreadId = await createThread(app, ownerToken, workflowId)

    expect(secondThreadId).not.toBe(firstThreadId)

    const threadsResponse = await app.request(`/api/chat/threads?workflowId=${encodeURIComponent(workflowId)}`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    })
    expect(threadsResponse.status).toBe(200)
    const threads = ChatThreadListResponseSchema.parse(await threadsResponse.json())
    expect(new Set(threads.items.map((thread) => thread.id))).toEqual(new Set([firstThreadId, secondThreadId]))

    const otherCreateResponse = await app.request('/api/chat/threads', {
      body: JSON.stringify({ workflowId }),
      headers: {
        Authorization: `Bearer ${otherToken}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(otherCreateResponse.status).toBe(404)
  })

  test('paginates workflow-scoped threads with a stable cursor', async () => {
    const app = createTestApp()
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const firstThreadId = await createThread(app, token, workflowId)
    const secondThreadId = await createThread(app, token, workflowId)
    const thirdThreadId = await createThread(app, token, workflowId)

    const firstPageResponse = await app.request(
      `/api/chat/threads?workflowId=${encodeURIComponent(workflowId)}&limit=2`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    expect(firstPageResponse.status).toBe(200)
    const firstPage = ChatThreadListResponseSchema.parse(await firstPageResponse.json())

    expect(firstPage.items).toHaveLength(2)
    expect(firstPage.nextCursor).toBeDefined()
    expect(firstPage.nextCursor).toContain('|')

    const secondPageResponse = await app.request(
      `/api/chat/threads?workflowId=${encodeURIComponent(workflowId)}&limit=2&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    expect(secondPageResponse.status).toBe(200)
    const secondPage = ChatThreadListResponseSchema.parse(await secondPageResponse.json())
    const combinedPages = [...firstPage.items, ...secondPage.items]
    const expectedOrder = [...combinedPages]
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))
      .map((thread) => thread.id)

    expect(combinedPages.map((thread) => thread.id)).toEqual(expectedOrder)
    expect(new Set(combinedPages.map((thread) => thread.id))).toEqual(new Set([firstThreadId, secondThreadId, thirdThreadId]))
    expect(secondPage.nextCursor).toBeUndefined()
  })

  test('prepares documents within thread ownership, persists trusted text and rejects invalid files before sending', async () => {
    const app = createTestApp()
    const token = await register(app), other = await register(app)
    const threadId = await createThread(app, token, await createWorkflow(app, token))
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const prepare = (mediaObjectId: string, name: string, auth = token) => app.request(`/api/chat/threads/${threadId}/attachments/prepare`, {
      method: 'POST', headers: { ...headers, Authorization: `Bearer ${auth}` }, body: JSON.stringify({ mediaObjectId, name }),
    })
    for (const file of [new File([pdf('Document reference')], 'ref.pdf', { type: 'application/pdf' }), new File([await docx()], 'ref.docx')]) {
      const mediaObjectId = await uploadChatFile(app, token, file)
      const prepared = await prepare(mediaObjectId, file.name)
      expect(prepared.status).toBe(200)
      const result = await prepared.json() as { extracted: { text: string }; extractedRef: { id: string } }
      expect(result.extracted.text).toContain(file.name.endsWith('pdf') ? 'Document reference' : 'First paragraph')
      expect((await prepare(mediaObjectId, file.name, other)).status).toBe(404)
      const sent = await app.request(`/api/chat/threads/${threadId}/messages`, { method: 'POST', headers,
        body: JSON.stringify({ assistantResponse: false, parts: [{ type: 'file', mediaObjectId, name: file.name, extracted: { text: 'Forged extraction' } }] }),
      })
      expect(sent.status).toBe(201)
      const message = ChatMessageResponseSchema.parse(await sent.json()).item
      expect(message.parts[0]).toMatchObject({ extractedRef: result.extractedRef })
      expect(message.parts[0]).not.toHaveProperty('extracted')
      const bodyPath = `/api/chat/threads/${threadId}/messages/${message.id}/attachments/0/text`
      const body = await app.request(bodyPath, { headers })
      expect(body.status).toBe(200)
      expect(body.headers.get('Cache-Control')).toBe('no-store')
      expect(await body.json()).toEqual(result.extracted)
      expect((await app.request(bodyPath, { headers: { Authorization: `Bearer ${other}` } })).status).toBe(404)
      expect((await app.request(bodyPath.replace('/attachments/0/', '/attachments/1/'), { headers })).status).toBe(404)
      expect((await app.request(bodyPath.replace('/attachments/0/', '/attachments/-1/'), { headers })).status).toBe(400)
      const anotherThread = await createThread(app, token, await createWorkflow(app, token))
      expect((await app.request(bodyPath.replace(threadId, anotherThread), { headers })).status).toBe(404)
    }
    const foreignId = await uploadChatFile(app, other)
    expect((await prepare(foreignId, 'notes.txt')).status).toBe(404)
    const invalidId = await uploadChatFile(app, token, new File(['broken'], 'bad.doc'))
    const invalid = await prepare(invalidId, 'bad.doc')
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toMatchObject({ error: { code: 'ATTACHMENT_PARSE_FAILED' } })
    const sent = await app.request(`/api/chat/threads/${threadId}/messages`, { method: 'POST', headers,
      body: JSON.stringify({ parts: [{ type: 'file', mediaObjectId: invalidId, name: 'bad.doc' }] }),
    })
    expect(sent.status).toBe(422)
    const largeId = await uploadChatFile(app, token, new File(['A'.repeat(110_000)], 'large.txt', { type: 'text/plain' }))
    const combined = await app.request(`/api/chat/threads/${threadId}/messages`, { method: 'POST', headers,
      body: JSON.stringify({ parts: [1, 2].map(() => ({ type: 'file', mediaObjectId: largeId, name: 'large.txt' })) }),
    })
    expect(combined.status).toBe(422)
    expect(await combined.json()).toMatchObject({ error: { code: 'ATTACHMENT_TOTAL_TEXT_LIMIT' } })
    const messages = await app.request(`/api/chat/threads/${threadId}/messages`, { headers })
    expect(ChatMessageListResponseSchema.parse(await messages.json()).items).toHaveLength(2)
  })

  test('creates workflow-scoped threads and stores text plus attachment messages', async () => {
    const app = createTestApp()
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)
    const mediaObjectId = await uploadChatImage(app, token)
    const fileMediaObjectId = await uploadChatFile(app, token)

    const sendResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        clientMessageId: 'client-message-1',
        parts: [
          { type: 'text', text: 'Create a brighter version.' },
          { type: 'image', mediaObjectId, alt: 'Reference' },
          { type: 'file', mediaObjectId: fileMediaObjectId, name: 'notes.txt' },
        ],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(sendResponse.status).toBe(201)
    const sent = ChatMessageResponseSchema.parse(await sendResponse.json()).item
    expect(sent.clientMessageId).toBe('client-message-1')
    expect(sent.parts.map((part) => part.type)).toEqual(['text', 'image', 'file'])

    const duplicateResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        clientMessageId: 'client-message-1',
        parts: [{ type: 'text', text: 'Duplicate retry.' }],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(duplicateResponse.status).toBe(201)
    const duplicate = ChatMessageResponseSchema.parse(await duplicateResponse.json()).item
    expect(duplicate.id).toBe(sent.id)

    const listResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(listResponse.status).toBe(200)
    const listed = ChatMessageListResponseSchema.parse(await listResponse.json())
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0]?.parts.map((part) => part.type)).toEqual(['text', 'image', 'file'])

    const threadsResponse = await app.request(`/api/chat/threads?workflowId=${encodeURIComponent(workflowId)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(threadsResponse.status).toBe(200)
    const threads = ChatThreadListResponseSchema.parse(await threadsResponse.json())
    expect(threads.items.map((thread) => thread.id)).toEqual([threadId])
  })

  test('auto-titles a thread from its first message and supports manual rename', async () => {
    const app = createTestApp()
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)

    const sendText = async (text: string) => {
      const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
        body: JSON.stringify({ parts: [{ type: 'text', text }] }),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        method: 'POST',
      })
      expect(response.status).toBe(201)
    }
    const readTitle = async (): Promise<string | undefined> => {
      const response = await app.request(`/api/chat/threads?workflowId=${encodeURIComponent(workflowId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const threads = ChatThreadListResponseSchema.parse(await response.json())
      return threads.items.find((thread) => thread.id === threadId)?.title
    }

    expect(await readTitle()).toBeUndefined()

    await sendText('Design a brighter hero banner for the landing page')
    expect(await readTitle()).toBe('Design a brighter he')

    await sendText('A different follow-up message that should not retitle the thread')
    expect(await readTitle()).toBe('Design a brighter he')

    const renameResponse = await app.request(`/api/chat/threads/${threadId}`, {
      body: JSON.stringify({ title: '  Hero banner concept  ' }),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      method: 'PATCH',
    })
    expect(renameResponse.status).toBe(200)
    expect(ChatThreadResponseSchema.parse(await renameResponse.json()).item.title).toBe('Hero banner concept')
    expect(await readTitle()).toBe('Hero banner concept')
  })

  test('a conversation switches its model in place, within what the platform offers, and its replies use it', async () => {
    const assistant = new OnceFailingRouteAssistant()
    assistant.failuresRemaining = 0
    const app = createTestApp({
      assistantChatResponder: assistant,
      languageModelPolicy: {
        async assertSelectable(_accountId, model) {
          if (model !== 'deepseek-v4.1-flash') throw languageModelNotOffered()
        },
      },
    })
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)
    const choose = (model: string | null) => app.request(`/api/chat/threads/${threadId}`, {
      body: JSON.stringify({ model }),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      method: 'PATCH',
    })

    const refused = await choose('gpt-6-sol')
    expect(refused.status).toBe(422)
    expect(await refused.json()).toMatchObject({ error: { code: 'LANGUAGE_MODEL_NOT_OFFERED' } })

    const chosen = await choose('deepseek-v4.1-flash')
    expect(chosen.status).toBe(200)
    expect(ChatThreadResponseSchema.parse(await chosen.json()).item.model).toBe('deepseek-v4.1-flash')

    const sent = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({ parts: [{ type: 'text', text: 'Which model answers?' }] }),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      method: 'POST',
    })
    expect(sent.status).toBe(201)
    await waitFor(async () => assistant.calls.length > 0)
    expect(assistant.calls[0]?.thread?.model).toBe('deepseek-v4.1-flash')

    // Back to the default: the choice is cleared, not set to an empty name.
    const reset = await choose(null)
    expect(reset.status).toBe(200)
    expect(ChatThreadResponseSchema.parse(await reset.json()).item.model).toBeUndefined()
  })

  test('publishes thread websocket events to authorized clients', async () => {
    const app = createTestApp()
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)
    const server = Bun.serve({ fetch: app.fetch, port: 0, websocket })
    const firstSocket = new WebSocket(
      `ws://127.0.0.1:${server.port}/api/chat/threads/${threadId}/events`,
      ['mina-chat', `mina-token.${token}`],
    )
    const secondSocket = new WebSocket(
      `ws://127.0.0.1:${server.port}/api/chat/threads/${threadId}/events`,
      { headers: { Cookie: `mina_session=${token}` } },
    )
    const firstEvents = collectChatEvents(firstSocket)
    const secondEvents = collectChatEvents(secondSocket)

    try {
      await Promise.all([waitForOpen(firstSocket), waitForOpen(secondSocket)])
      await waitFor(() =>
        firstEvents.some((event) => event.type === 'chat.connected') &&
        secondEvents.some((event) => event.type === 'chat.connected')
      )

      const sendResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
        body: JSON.stringify({
          assistantResponse: false,
          clientMessageId: 'ws-message-1',
          parts: [{ type: 'text', text: 'Broadcast this message.' }],
        }),
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
      })
      expect(sendResponse.status).toBe(201)
      await waitFor(() =>
        firstEvents.some((event) =>
          event.type === 'chat.message.created' && event.message.clientMessageId === 'ws-message-1'
        ) &&
        secondEvents.some((event) =>
          event.type === 'chat.message.created' && event.message.clientMessageId === 'ws-message-1'
        )
      )
    } finally {
      firstSocket.close()
      secondSocket.close()
      await server.stop(true)
    }
  })

  test('rejects thread websocket event streams without authentication', async () => {
    const app = createTestApp()
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)
    const invalidOriginResponse = await app.request(`/api/chat/threads/${threadId}/events`, {
      headers: { Origin: 'https://evil.example' },
    })
    const response = await app.request(`/api/chat/threads/${threadId}/events`)

    expect(invalidOriginResponse.status).toBe(403)
    expect(await invalidOriginResponse.json()).toMatchObject({
      error: { code: 'WEBSOCKET_ORIGIN_FORBIDDEN' },
    })
    expect(response.status).toBe(401)
  })

  test('can disable assistant response generation per message', async () => {
    const app = createTestApp()
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)

    const sendResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        assistantResponse: false,
        clientMessageId: 'without-assistant',
        parts: [{ type: 'text', text: 'Store only this user message.' }],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(sendResponse.status).toBe(201)

    const listResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(listResponse.status).toBe(200)
    const listed = ChatMessageListResponseSchema.parse(await listResponse.json())
    expect(listed.items.map((message) => message.role)).toEqual(['user'])
  })

  test('returns persisted assistant run timeline with message history', async () => {
    const app = createTestApp({ assistantChatResponder: new StepPublishingRouteAssistant() })
    const token = await registerAdmin(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)

    const sendResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        chainKey: 'assets.extract',
        parts: [{ type: 'text', text: 'Extract assets and publish steps.' }],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(sendResponse.status).toBe(201)

    await waitFor(async () => {
      const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const listed = ChatMessageListResponseSchema.parse(await response.json())
      return listed.items[1]?.status === 'sent' && (listed.items[1]?.runTimeline?.steps.length ?? 0) === 1
    })
    const listResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(listResponse.status).toBe(200)
    const listed = ChatMessageListResponseSchema.parse(await listResponse.json())
    const assistantMessage = listed.items[1]
    expect(assistantMessage?.runTimeline).toMatchObject({
      messageId: assistantMessage?.id,
      steps: [
        {
          data: { chainKey: 'assets.extract', concurrency: 4, index: 1, total: 3 },
          eventSequence: 3,
          kind: 'llm',
          preview: '{"basePrompt":"hero"}',
          sequence: 1,
          state: 'complete',
          stepId: 'asset.1.prompt.generate',
        },
      ],
      threadId,
    })
  })

  test('an administrator can let one user see AI work details; everyone else keeps the summary', async () => {
    const app = createTestApp({ assistantChatResponder: new StepPublishingRouteAssistant() })
    const author = await registerAuth(app)
    const adminToken = await registerAdmin(app)
    const token = author.session.token
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)
    const sent = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({ chainKey: 'assets.extract', parts: [{ type: 'text', text: 'Extract assets and publish steps.' }] }),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      method: 'POST',
    })
    expect(sent.status).toBe(201)
    const step = async () => {
      const response = await app.request(`/api/chat/threads/${threadId}/messages`, { headers: { Authorization: `Bearer ${token}` } })
      return ChatMessageListResponseSchema.parse(await response.json()).items[1]?.runTimeline?.steps[0]
    }
    await waitFor(async () => Boolean(await step()))
    expect(await step()).not.toHaveProperty('preview')
    expect((await step())?.data?.detailsVisible).toBe(false)

    const grant = (visible: boolean, bearer = adminToken) => app.request(`/api/admin/users/${author.user.id}/ai-process`, {
      body: JSON.stringify({ visible }), headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' }, method: 'PATCH' })
    // Only an administrator may grant it, the user cannot grant it to themselves.
    expect((await grant(true, token)).status).toBe(403)
    const granted = await grant(true)
    expect(granted.status).toBe(200)
    expect((await granted.json() as { item: { aiProcessVisible: boolean } }).item.aiProcessVisible).toBe(true)
    // The open session follows the grant at once.
    expect(await step()).toMatchObject({ preview: '{"basePrompt":"hero"}', data: { detailsVisible: true } })
    expect((await grant(false)).status).toBe(200)
    expect(await step()).not.toHaveProperty('preview')
  })

  test('rejects unknown chain keys before creating a chat run', async () => {
    const app = createTestApp()
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)

    const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        chainKey: 'production.missing',
        parts: [{ type: 'text', text: 'Use a missing chain.' }],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    expect(response.status).toBe(400)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('AGENT_CHAIN_UNKNOWN')
  })

  test('retries a failed assistant message through the route', async () => {
    const assistant = new OnceFailingRouteAssistant()
    const app = createTestApp({
      assistantChatResponder: assistant,
      assistantRunMaxAttempts: 1,
    })
    const auth = await registerAuth(app)
    const token = auth.session.token
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)

    const sendResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        parts: [{ type: 'text', text: 'Retry this assistant response.' }],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(sendResponse.status).toBe(201)
    await waitFor(async () => {
      const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const listed = ChatMessageListResponseSchema.parse(await response.json())
      return listed.items[1]?.status === 'failed'
    })

    const failedListResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const failedList = ChatMessageListResponseSchema.parse(await failedListResponse.json())
    const failedAssistant = failedList.items[1]
    expect(failedAssistant?.parts[0]).toMatchObject({
      code: 'AI_PROVIDER_NETWORK',
      retryState: 'exhausted',
      retryable: true,
      type: 'error',
    })

    const retryResponse = await app.request(
      `/api/chat/threads/${threadId}/messages/${failedAssistant?.id ?? ''}/retry`,
      {
        headers: { Authorization: `Bearer ${token}` },
        method: 'POST',
      },
    )
    expect(retryResponse.status).toBe(200)
    const retryPayload = ChatMessageResponseSchema.parse(await retryResponse.json())
    expect(retryPayload.item.status).toBe('streaming')

    await waitFor(async () => {
      const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const listed = ChatMessageListResponseSchema.parse(await response.json())
      return listed.items[1]?.status === 'sent'
    })
    expect(assistant.calls).toHaveLength(2)
    expect(assistant.calls.map((call) => call.userId)).toEqual([auth.user.id, auth.user.id])
  })

  test('returns final message and compiled plan debug data with LLM trace', async () => {
    const assistant = new DebugPlanRouteAssistant()
    const app = createTestApp({ assistantChatResponder: assistant })
    const token = await registerAdmin(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)

    const sendResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        chainKey: 'production.single_shot',
        parts: [{ type: 'text', text: 'Create a debug plan.' }],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(sendResponse.status).toBe(201)
    const sentMessage = ChatMessageResponseSchema.parse(await sendResponse.json()).item

    let assistantMessageId = ''
    await waitFor(async () => {
      const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const listed = ChatMessageListResponseSchema.parse(await response.json())
      const assistantMessage = listed.items.find((message) => message.role === 'assistant')
      if (assistantMessage?.status === 'sent') {
        assistantMessageId = assistantMessage.id
        return true
      }
      return false
    })

    await app.agentPlansRepository.createPlan(buildCreateAgentPlanInput({
      accountId: sentMessage.accountId,
      assistantMessageId,
      chainKey: 'production.single_shot',
      id: assistant.planId,
      items: [{
        compileReport: {
          adjustments: [{ code: 'style_applied', params: { medium: 'image' } }],
          blockedRefs: [],
          issues: [{ code: 'debug_notice', params: {}, severity: 'info' }],
        },
        id: 'agent_plan_item_debug',
        itemIndex: 0,
        sourceText: 'Create a debug plan.',
        status: 'planned',
        title: 'Debug image',
      }],
      planGraph: {
        items: [{
          edges: [],
          key: 'debug-item',
          nodes: [{
            key: 'debug-node',
            mediaSlots: [],
            nodeType: 'image_generation',
            prompt: 'A debug image prompt.',
            promptMentions: [],
            taskDraft: {
              kind: 'image_generation',
              model: 'doubao-seedream-5-0-pro-260628',
              params: {},
              prompt: 'A debug image prompt.',
              provider: 'volcengine',
            },
            title: 'Debug image',
          }],
          report: {
            adjustments: [{ code: 'style_applied', params: { medium: 'image' } }],
            blockedRefs: [],
            issues: [{ code: 'debug_notice', params: {}, severity: 'info' }],
          },
          status: 'planned',
          title: 'Debug image',
        }],
      },
      status: 'planned',
      threadId,
      workflowId,
    }))
    const startedAt = new Date()
    await app.agentLlmCallsRepository.insert({
      accountId: sentMessage.accountId,
      attempt: 1,
      chainKey: 'production.single_shot',
      durationMs: 42,
      finishedAt: new Date(startedAt.getTime() + 42),
      finishReason: 'stop',
      id: 'agent_llm_call_route_provider',
      inputTokens: 10,
      messageId: assistantMessageId,
      modelId: 'gpt-test',
      outputTokens: 5,
      providerName: 'gateway-ai',
      purpose: 'generate',
      requestMessages: [{
        parts: [{ text: 'Create a debug plan.', type: 'text' }],
        role: 'user',
      }],
      requestSystem: 'debug route system',
      responseText: 'Debug plan ready.',
      runId: 'chat_run_route_provider',
      startedAt,
      stepId: 'production.generate',
      threadId,
      totalTokens: 15,
    })

    const traceResponse = await app.request(`/api/chat/threads/${threadId}/messages/${assistantMessageId}/trace`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(traceResponse.status).toBe(200)
    const trace = AgentMessageTraceResponseSchema.parse(await traceResponse.json())
    expect(trace.items).toHaveLength(1)
    expect(trace.items[0]).toMatchObject({
      modelId: 'gpt-test',
      providerName: 'gateway-ai',
      totalTokens: 15,
    })
    expect(trace.debug).toBeDefined()
    const debug = trace.debug
    if (!debug) {
      throw new Error('Expected trace debug payload.')
    }
    expect(debug.diagnostics).toMatchObject({
      assetChangesApplied: 1,
      assetChangesRejected: 1,
      hasPlanPart: true,
      missingPlanIds: [],
      persistedPlanCount: 1,
      persistedPlanIds: [assistant.planId],
      planPartIds: [assistant.planId],
    })
    expect(debug.message?.parts.map((part: { type: string }) => part.type)).toEqual(['asset_changes', 'plan', 'text'])
    expect(debug.plans[0]).toMatchObject({
      chainKey: 'production.single_shot',
      id: assistant.planId,
      itemCount: 1,
      nodeCount: 1,
      status: 'planned',
    })
    expect(debug.plans[0]?.items[0]).toMatchObject({
      issueCount: 1,
      key: 'debug-item',
      nodeCount: 1,
      status: 'planned',
    })
  })

  test('finds trace plans referenced by plan parts when message linkage is missing', async () => {
    const assistant = new DebugPlanRouteAssistant()
    const app = createTestApp({ assistantChatResponder: assistant })
    const token = await registerAdmin(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)

    const sendResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        chainKey: 'production.single_shot',
        parts: [{ type: 'text', text: 'Create a debug plan.' }],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(sendResponse.status).toBe(201)
    const sentMessage = ChatMessageResponseSchema.parse(await sendResponse.json()).item

    let assistantMessageId = ''
    await waitFor(async () => {
      const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const listed = ChatMessageListResponseSchema.parse(await response.json())
      const assistantMessage = listed.items.find((message) => message.role === 'assistant')
      if (assistantMessage?.status === 'sent') {
        assistantMessageId = assistantMessage.id
        return true
      }
      return false
    })

    await app.agentPlansRepository.createPlan(buildCreateAgentPlanInput({
      accountId: sentMessage.accountId,
      chainKey: 'production.single_shot',
      id: assistant.planId,
      planGraph: {
        items: [{
          edges: [],
          key: 'debug-item',
          nodes: [],
          report: {
            adjustments: [],
            blockedRefs: [],
            issues: [],
          },
          status: 'planned',
          title: 'Debug image',
        }],
      },
      status: 'planned',
      threadId,
      workflowId,
    }))

    const traceResponse = await app.request(`/api/chat/threads/${threadId}/messages/${assistantMessageId}/trace`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(traceResponse.status).toBe(200)
    const trace = AgentMessageTraceResponseSchema.parse(await traceResponse.json())

    expect(trace.debug?.diagnostics).toMatchObject({
      missingPlanIds: [],
      persistedPlanCount: 1,
      persistedPlanIds: [assistant.planId],
      planPartIds: [assistant.planId],
    })
    expect(trace.debug?.plans[0]).toMatchObject({
      id: assistant.planId,
      itemCount: 1,
      nodeCount: 0,
    })
  })

  test('paginates thread messages with a stable cursor', async () => {
    const app = createTestApp()
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)

    for (let index = 0; index < 4; index += 1) {
      const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
        body: JSON.stringify({
          clientMessageId: `page-message-${index}`,
          parts: [{ type: 'text', text: `Message ${index}` }],
        }),
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
      })
      expect(response.status).toBe(201)
      await waitForTimestampBoundary()
    }

    const firstPageResponse = await app.request(`/api/chat/threads/${threadId}/messages?limit=2`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(firstPageResponse.status).toBe(200)
    const firstPage = ChatMessageListResponseSchema.parse(await firstPageResponse.json())
    expect(firstPage.items.map((message) => message.clientMessageId)).toEqual(['page-message-2', 'page-message-3'])
    expect(firstPage.nextCursor).toBe(firstPage.items[0]?.id)

    const secondPageResponse = await app.request(
      `/api/chat/threads/${threadId}/messages?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor ?? '')}`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    expect(secondPageResponse.status).toBe(200)
    const secondPage = ChatMessageListResponseSchema.parse(await secondPageResponse.json())
    expect(secondPage.items.map((message) => message.clientMessageId)).toEqual(['page-message-0', 'page-message-1'])
    expect(secondPage.nextCursor).toBeUndefined()
  })

  test('rejects non-chat attachments and mismatched image parts', async () => {
    const app = createTestApp()
    const token = await register(app)
    const workflowId = await createWorkflow(app, token)
    const threadId = await createThread(app, token, workflowId)
    const workflowMediaObjectId = await uploadWorkflowImage(app, token)
    const chatFileObjectId = await uploadChatFile(app, token)

    const wrongPurposeResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        parts: [{ type: 'image', mediaObjectId: workflowMediaObjectId }],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(wrongPurposeResponse.status).toBe(422)

    const wrongTypeResponse = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({
        parts: [{ type: 'image', mediaObjectId: chatFileObjectId }],
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(wrongTypeResponse.status).toBe(422)
  })

  test('rejects cross-account thread access', async () => {
    const app = createTestApp()
    const ownerToken = await register(app)
    const otherToken = await register(app)
    const workflowId = await createWorkflow(app, ownerToken)
    const threadId = await createThread(app, ownerToken, workflowId)

    const response = await app.request(`/api/chat/threads/${threadId}/messages`, {
      body: JSON.stringify({ parts: [{ type: 'text', text: 'Unauthorized.' }] }),
      headers: {
        Authorization: `Bearer ${otherToken}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    expect(response.status).toBe(404)
  })
})
