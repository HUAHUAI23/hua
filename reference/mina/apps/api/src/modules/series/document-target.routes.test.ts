import { describe, expect, test } from 'bun:test'
import {
  type ChatDocumentLanding,
  ChatMessageListResponseSchema,
  ChatThreadResponseSchema,
} from '@mina/contracts/modules/chat'
import {
  StoryDocumentListResponseSchema,
  StoryDocumentResponseSchema,
  StoryDocumentRevisionListResponseSchema,
} from '@mina/contracts/modules/series/story-document'
import { ScriptBatchResponseSchema } from '@mina/contracts/modules/series/script-batch'

import type {
  AssistantChatResponder,
  GenerateAssistantMessageInput,
  GenerateAssistantMessageResult,
} from '../chat/assistant-responder'
import { createTestApp } from '../../test/app'

/** Echoes each user message back as a markdown document part. */
class DocumentProducingAssistant implements AssistantChatResponder {
  calls: GenerateAssistantMessageInput[] = []

  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(
    input: GenerateAssistantMessageInput,
  ): Promise<GenerateAssistantMessageResult> {
    this.calls.push(input)
    const lastUser = [...input.history].reverse().find((message) => message.role === 'user')
    const text = lastUser?.parts.find((part) => part.type === 'text')
    return {
      parts: [{
        protocol: 'markdown',
        text: `DRAFT: ${text?.type === 'text' ? text.text : ''}`,
        type: 'document',
      }],
      status: 'sent',
    }
  }
}

/** Returns a fixed replacement, as a scoped excerpt rewrite would. */
class ExcerptRewritingAssistant implements AssistantChatResponder {
  beforeReply?: () => Promise<void>
  constructor(private readonly replacement: string) {}

  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(): Promise<GenerateAssistantMessageResult> {
    await this.beforeReply?.()
    return {
      parts: [{ protocol: 'markdown', text: this.replacement, type: 'document' }],
      status: 'sent',
    }
  }
}

const readAuthToken = (value: unknown): string => {
  if (
    value && typeof value === 'object' && 'session' in value &&
    value.session && typeof value.session === 'object' &&
    'token' in value.session && typeof value.session.token === 'string'
  ) {
    return value.session.token
  }
  throw new Error('Registration response did not include a session token.')
}

const register = async (app: ReturnType<typeof createTestApp>) => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      email: `doc-target-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `doc_target_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return readAuthToken(await response.json())
}

const authed = (token: string, init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...(init.headers ?? {}),
  },
})

const waitFor = async (predicate: () => boolean | Promise<boolean>): Promise<void> => {
  const startedAt = Date.now()
  while (!await predicate()) {
    if (Date.now() - startedAt > 2_000) {
      throw new Error('Timed out waiting for document target test condition.')
    }
    await Bun.sleep(10)
  }
}

const latestLanding = async (
  app: ReturnType<typeof createTestApp>,
  token: string,
  threadId: string,
): Promise<ChatDocumentLanding> => {
  const listed = await app.request(`/api/chat/threads/${threadId}/messages`, authed(token))
  const messages = ChatMessageListResponseSchema.parse(await listed.json()).items
  const part = messages.at(-1)?.parts.find((item) => item.type === 'document')
  if (!part || part.type !== 'document' || !part.landing) throw new Error('Assistant document has no landing.')
  return part.landing
}

describe('documentTarget landing', () => {
  test('the master projection rejects both manual creation and AI targeting', async () => {
    const app = createTestApp({ assistantChatResponder: new DocumentProducingAssistant() })
    const token = await register(app)
    const projectResponse = await app.request('/api/projects', authed(token, {
      body: JSON.stringify({ name: 'Series', workflowIds: [] }),
      method: 'POST',
    }))
    const projectId = (await projectResponse.json() as { item: { id: string } }).item.id
    const create = await app.request('/api/story-documents', authed(token, {
      body: JSON.stringify({
        content: 'Manual master.',
        docType: 'master_script',
        format: 'screenplay',
        scope: { id: projectId, type: 'project' },
        title: 'Master script',
      }),
      method: 'POST',
    }))
    expect(create.status).toBe(409)

    const threadResponse = await app.request('/api/chat/threads', authed(token, {
      body: JSON.stringify({ projectId, purpose: 'series_script' }),
      method: 'POST',
    }))
    const thread = ChatThreadResponseSchema.parse(await threadResponse.json()).item
    const send = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token, {
      body: JSON.stringify({
        documentTarget: { docType: 'master_script' },
        parts: [{ type: 'text', text: 'Rewrite the master.' }],
      }),
      method: 'POST',
    }))
    expect(send.status).toBe(400)
  })

  test('the batch list carries document metadata without the body', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectResponse = await app.request('/api/projects', authed(token, {
      body: JSON.stringify({ name: 'Series', workflowIds: [] }),
      method: 'POST',
    }))
    const projectId = (await projectResponse.json() as { item: { id: string } }).item.id
    const created = ScriptBatchResponseSchema.parse(await (await app.request(`/api/projects/${projectId}/script-batches`, authed(token, {
      body: JSON.stringify({ content: 'Raw opening.', label: 'Batch 1' }),
      method: 'POST',
    }))).json()).item
    const listed = await (await app.request(`/api/projects/${projectId}/script-batches`, authed(token))).json() as { items: Array<{ document: Record<string, unknown> }> }
    expect(listed.items[0]!.document).not.toHaveProperty('content')
    expect(listed.items[0]!.document).toMatchObject({ id: created.document.id, version: created.document.version })
    const body = StoryDocumentResponseSchema.parse(await (await app.request(`/api/story-documents/${created.document.id}`, authed(token))).json()).item
    expect(body.content).toBe('Raw opening.')
  })

  test('a project thread message lands one script batch and refreshes the master projection', async () => {
    const app = createTestApp({ assistantChatResponder: new DocumentProducingAssistant() })
    const token = await register(app)
    const projectResponse = await app.request('/api/projects', authed(token, {
      body: JSON.stringify({ name: 'Series', workflowIds: [] }),
      method: 'POST',
    }))
    const projectId = (await projectResponse.json() as { item: { id: string } }).item.id
    const batchResponse = await app.request(`/api/projects/${projectId}/script-batches`, authed(token, {
      body: JSON.stringify({ content: 'Raw opening.', label: 'Batch 1' }),
      method: 'POST',
    }))
    const batch = ScriptBatchResponseSchema.parse(await batchResponse.json()).item

    // Stage thread: found or lazily created by (projectId, purpose).
    const threadResponse = await app.request('/api/chat/threads', authed(token, {
      body: JSON.stringify({ projectId, purpose: 'series_script' }),
      method: 'POST',
    }))
    expect(threadResponse.status).toBe(201)
    const thread = ChatThreadResponseSchema.parse(await threadResponse.json()).item
    expect(thread.projectId).toBe(projectId)
    expect(thread.purpose).toBe('series_script')

    const send = async (text: string) => {
      const response = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token, {
        body: JSON.stringify({
          documentTarget: { batchId: batch.id, docType: 'script_batch' },
          parts: [{ type: 'text', text }],
        }),
        method: 'POST',
      }))
      expect(response.status).toBe(201)
      await waitFor(async () => {
        const listed = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token))
        const messages = ChatMessageListResponseSchema.parse(await listed.json()).items
        return messages.at(-1)?.status === 'sent'
      })
      const landing = await latestLanding(app, token, thread.id)
      if (landing.kind !== 'committed') throw new Error('Existing document AI output must be committed automatically.')
      return landing
    }

    const firstCommit = await send('Write the opening.')
    const documentsUrl = `/api/story-documents?scopeType=project&scopeId=${projectId}&docType=script_batch&batchId=${batch.id}`
    const firstList = StoryDocumentListResponseSchema.parse(
      await (await app.request(documentsUrl, authed(token))).json(),
    )
    expect(firstList.items).toHaveLength(1)
    const document = firstList.items[0]
    expect(document?.version).toBe(2)
    expect(document?.content).toBe('DRAFT: Write the opening.')
    expect(firstCommit.stats?.hunkCount).toBeGreaterThan(0)
    expect(firstCommit).toMatchObject({ fromVersion: 1, toVersion: 2, batchId: batch.id })

    const acceptedFirst = StoryDocumentListResponseSchema.parse(
      await (await app.request(documentsUrl, authed(token))).json(),
    ).items[0]
    expect(acceptedFirst?.version).toBe(2)
    expect(acceptedFirst?.content).toBe('DRAFT: Write the opening.')
    expect(acceptedFirst?.sourceThreadId).toBe(thread.id)

    const projected = StoryDocumentListResponseSchema.parse(
      await (await app.request(
        `/api/story-documents?scopeType=project&scopeId=${projectId}&docType=master_script`,
        authed(token),
      )).json(),
    )
    expect(projected.items[0]?.content).toBe('DRAFT: Write the opening.')

    // A refinement round bumps the version and archives the old draft.
    const secondCommit = await send('Make scene two a night scene.')
    expect(secondCommit).toMatchObject({ fromVersion: 2, toVersion: 3 })
    const secondList = StoryDocumentListResponseSchema.parse(
      await (await app.request(documentsUrl, authed(token))).json(),
    )
    expect(secondList.items[0]?.version).toBe(3)
    expect(secondList.items[0]?.content).toBe('DRAFT: Make scene two a night scene.')

    const revisions = StoryDocumentRevisionListResponseSchema.parse(
      await (await app.request(`/api/story-documents/${document?.id}/revisions`, authed(token))).json(),
    )
    expect(revisions.items).toHaveLength(2)
    expect(revisions.items[0]).toMatchObject({ content: 'DRAFT: Write the opening.', version: 2 })
  })

  test('a selected range is the only part the reply replaces', async () => {
    const app = createTestApp({ assistantChatResponder: new ExcerptRewritingAssistant('Scene two, at night.') })
    const token = await register(app)
    const projectResponse = await app.request('/api/projects', authed(token, {
      body: JSON.stringify({ name: 'Series', workflowIds: [] }),
      method: 'POST',
    }))
    const projectId = (await projectResponse.json() as { item: { id: string } }).item.id
    const content = 'Scene one.\nScene two.\nScene three.'
    const batchResponse = await app.request(`/api/projects/${projectId}/script-batches`, authed(token, {
      body: JSON.stringify({ content, label: 'Batch 1' }),
      method: 'POST',
    }))
    const batch = ScriptBatchResponseSchema.parse(await batchResponse.json()).item
    const threadResponse = await app.request('/api/chat/threads', authed(token, {
      body: JSON.stringify({ projectId, purpose: 'series_script' }),
      method: 'POST',
    }))
    const thread = ChatThreadResponseSchema.parse(await threadResponse.json()).item

    const send = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token, {
      body: JSON.stringify({
        documentTarget: {
          batchId: batch.id,
          docType: 'script_batch',
          selection: { end: 21, start: 11, version: 1 },
        },
        parts: [{ type: 'text', text: 'Make this a night scene.' }],
      }),
      method: 'POST',
    }))
    expect(send.status).toBe(201)
    await waitFor(async () => {
      const listed = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token))
      const messages = ChatMessageListResponseSchema.parse(await listed.json()).items
      return messages.at(-1)?.status === 'sent'
    })

    const landing = await latestLanding(app, token, thread.id)
    expect(landing).toMatchObject({ kind: 'committed', fromVersion: 1, toVersion: 2 })

    const documents = StoryDocumentListResponseSchema.parse(await (await app.request(
      `/api/story-documents?scopeType=project&scopeId=${projectId}&docType=script_batch&batchId=${batch.id}`,
      authed(token),
    )).json())
    // Only the selected sentence changes, without an acceptance round-trip.
    expect(documents.items[0]?.content).toBe('Scene one.\nScene two, at night.\nScene three.')
    expect(documents.items[0]?.version).toBe(2)
  })

  test('a project thread rejects a batch owned by another project before model work', async () => {
    const assistant = new DocumentProducingAssistant()
    const app = createTestApp({ assistantChatResponder: assistant })
    const token = await register(app)
    const createProject = async (name: string) => {
      const response = await app.request('/api/projects', authed(token, {
        body: JSON.stringify({ name, workflowIds: [] }),
        method: 'POST',
      }))
      return (await response.json() as { item: { id: string } }).item.id
    }
    const sourceProjectId = await createProject('Source series')
    const targetProjectId = await createProject('Target series')
    const batchResponse = await app.request(`/api/projects/${sourceProjectId}/script-batches`, authed(token, {
      body: JSON.stringify({ content: 'Source only.', label: 'Batch 1' }),
      method: 'POST',
    }))
    const batch = ScriptBatchResponseSchema.parse(await batchResponse.json()).item
    const threadResponse = await app.request('/api/chat/threads', authed(token, {
      body: JSON.stringify({ projectId: targetProjectId, purpose: 'series_script' }),
      method: 'POST',
    }))
    const thread = ChatThreadResponseSchema.parse(await threadResponse.json()).item

    const response = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token, {
      body: JSON.stringify({
        documentTarget: { batchId: batch.id, docType: 'script_batch' },
        parts: [{ type: 'text', text: 'Do not run this.' }],
      }),
      method: 'POST',
    }))

    expect(response.status).toBe(404)
    expect(assistant.calls).toHaveLength(0)
  })

  test('overlapping human and AI edits surface a merge conflict before resolution', async () => {
    let release!: () => void
    let generating = false
    const gate = new Promise<void>(resolve => { release = resolve })
    const assistant = new ExcerptRewritingAssistant('AI line.\nSecond line.')
    assistant.beforeReply = async () => { generating = true; await gate }
    const app = createTestApp({ assistantChatResponder: assistant })
    const token = await register(app)
    const projectResponse = await app.request('/api/projects', authed(token, {
      body: JSON.stringify({ name: 'Merge series', workflowIds: [] }),
      method: 'POST',
    }))
    const projectId = (await projectResponse.json() as { item: { id: string } }).item.id
    const batchResponse = await app.request(`/api/projects/${projectId}/script-batches`, authed(token, {
      body: JSON.stringify({ content: 'Original line.\nSecond line.', label: 'Batch 1' }),
      method: 'POST',
    }))
    const batch = ScriptBatchResponseSchema.parse(await batchResponse.json()).item
    const threadResponse = await app.request('/api/chat/threads', authed(token, {
      body: JSON.stringify({ projectId, purpose: 'series_script' }),
      method: 'POST',
    }))
    const thread = ChatThreadResponseSchema.parse(await threadResponse.json()).item
    await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token, {
      body: JSON.stringify({
        documentTarget: { batchId: batch.id, docType: 'script_batch' },
        parts: [{ type: 'text', text: 'Rewrite the first line.' }],
      }),
      method: 'POST',
    }))
    await waitFor(() => generating)
    const manual = await app.request(`/api/story-documents/${batch.document.id}`, authed(token, {
      body: JSON.stringify({ content: 'Human line.\nSecond line.', expectedVersion: 1 }),
      method: 'PUT',
    }))
    expect(StoryDocumentResponseSchema.parse(await manual.json()).item.version).toBe(2)
    release()
    await waitFor(async () => {
      const listed = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token))
      return ChatMessageListResponseSchema.parse(await listed.json()).items.at(-1)?.status === 'sent'
    })
    const landing = await latestLanding(app, token, thread.id)
    if (landing.kind !== 'proposal') throw new Error('Expected a proposal landing.')


    await app.request(
      `/api/story-documents/${landing.documentId}/proposals/${landing.proposalId}/decisions`,
      authed(token, {
        body: JSON.stringify({ decisions: Object.fromEntries(landing.hunkIds.map((id) => [id, 'accepted'])) }),
        method: 'PATCH',
      }),
    )
    const conflicted = await app.request(
      `/api/story-documents/${landing.documentId}/proposals/${landing.proposalId}/apply`,
      authed(token, { body: JSON.stringify({ expectedCurrentVersion: 2 }), method: 'POST' }),
    )
    expect(conflicted.status).toBe(200)
    const conflictPayload = await conflicted.json() as { conflicts: unknown[]; outcome: string }
    expect(conflictPayload.outcome).toBe('conflict')
    expect(conflictPayload.conflicts.length).toBeGreaterThan(0)

    const resolved = await app.request(
      `/api/story-documents/${landing.documentId}/proposals/${landing.proposalId}/apply`,
      authed(token, {
        body: JSON.stringify({ expectedCurrentVersion: 2, resolvedContent: 'Resolved line.\nSecond line.' }),
        method: 'POST',
      }),
    )
    expect((await resolved.json() as { item: { content: string; version: number }; outcome: string })).toMatchObject({
      item: { content: 'Resolved line.\nSecond line.', version: 3 },
      outcome: 'applied',
    })
  })

  test('a pinned project canvas storyboard becomes the implicit target for later authoring runs', async () => {
    const assistant = new DocumentProducingAssistant()
    const app = createTestApp({ assistantChatResponder: assistant })
    const token = await register(app)
    const workflowResponse = await app.request('/api/workflows', authed(token, {
      body: JSON.stringify({ edges: [], name: 'Project canvas', nodes: [] }),
      method: 'POST',
    }))
    const workflowId = (await workflowResponse.json() as { item: { id: string } }).item.id
    const projectResponse = await app.request('/api/projects', authed(token, {
      body: JSON.stringify({ name: 'Canvas host', workflowIds: [workflowId] }),
      method: 'POST',
    }))
    const projectId = (await projectResponse.json() as { item: { id: string } }).item.id
    const pin = await app.request(`/api/workflows/${workflowId}/story-documents`, authed(token, {
      body: JSON.stringify({ content: '#shot 1 [sh_a1b2]\n---\nOriginal.' }),
      method: 'POST',
    }))
    expect(pin.status).toBe(201)

    const threadResponse = await app.request('/api/chat/threads', authed(token, {
      body: JSON.stringify({ workflowId }),
      method: 'POST',
    }))
    const thread = ChatThreadResponseSchema.parse(await threadResponse.json()).item
    const send = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token, {
      body: JSON.stringify({
        chainKey: 'writing.storyboard',
        parts: [{ type: 'text', text: 'Refine the opening.' }],
      }),
      method: 'POST',
    }))
    expect(send.status).toBe(201)
    await waitFor(async () => {
      const listed = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token))
      const messages = ChatMessageListResponseSchema.parse(await listed.json()).items
      return messages.at(-1)?.status === 'sent'
    })

    expect(assistant.calls.at(-1)?.run?.documentTarget).toEqual({ baseVersion: 1, docType: 'storyboard' })
    const documents = StoryDocumentListResponseSchema.parse(await (await app.request(
      `/api/story-documents?scopeType=project&scopeId=${projectId}&docType=storyboard`,
      authed(token),
    )).json())
    expect(documents.items).toHaveLength(1)
    expect(documents.items[0]).toMatchObject({
      content: 'DRAFT: Refine the opening.',
      version: 2,
    })
    const landing = await latestLanding(app, token, thread.id)
    expect(landing).toMatchObject({ kind: 'committed', fromVersion: 1, toVersion: 2 })
    const accepted = StoryDocumentListResponseSchema.parse(await (await app.request(
      `/api/story-documents?scopeType=project&scopeId=${projectId}&docType=storyboard`,
      authed(token),
    )).json())
    expect(accepted.items[0]).toMatchObject({ content: 'DRAFT: Refine the opening.', version: 2 })
  })

  test('a documentTarget on a scope-less thread is rejected at send time', async () => {
    const app = createTestApp({ assistantChatResponder: new DocumentProducingAssistant() })
    const token = await register(app)
    const threadResponse = await app.request('/api/chat/threads', authed(token, {
      body: JSON.stringify({}),
      method: 'POST',
    }))
    const thread = ChatThreadResponseSchema.parse(await threadResponse.json()).item

    const response = await app.request(`/api/chat/threads/${thread.id}/messages`, authed(token, {
      body: JSON.stringify({
        documentTarget: { docType: 'master_script' },
        parts: [{ type: 'text', text: 'No scope here.' }],
      }),
      method: 'POST',
    }))
    expect(response.status).toBe(400)
    expect((await response.json() as { error: { code: string } }).error.code)
      .toBe('STORY_DOCUMENT_TARGET_INVALID')
  })
})
