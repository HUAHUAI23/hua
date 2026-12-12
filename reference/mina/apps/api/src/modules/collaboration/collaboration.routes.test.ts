import { describe, expect, test } from 'bun:test'

import { createTestApp } from '../../test/app'

type App = ReturnType<typeof createTestApp>

interface TestUser {
  token: string
  userId: string
}

const json = (body: unknown): RequestInit => ({
  body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json' },
  method: 'POST',
})

const authed = (token: string, init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
})

const register = async (app: App): Promise<TestUser> => {
  const suffix = crypto.randomUUID()
  const response = await app.request(
    '/api/auth/register',
    json({
      email: `collab-${suffix}@example.com`,
      password: 'correct horse battery staple',
      username: `collab_${suffix.replaceAll('-', '_')}`,
    }),
  )
  expect(response.ok).toBe(true)
  const body = (await response.json()) as { session: { token: string }; user: { id: string } }
  return { token: body.session.token, userId: body.user.id }
}

const createWorkflow = async (app: App, token: string): Promise<string> => {
  const response = await app.request(
    '/api/workflows',
    authed(token, json({ edges: [], name: 'Shared canvas', nodes: [] })),
  )
  expect(response.status).toBe(201)
  return ((await response.json()) as { item: { id: string } }).item.id
}

const createInvite = async (
  app: App,
  token: string,
  resourceType: 'project' | 'workflow',
  resourceId: string,
  role: 'viewer' | 'editor',
  extra: Record<string, unknown> = {},
): Promise<{ id: string; token: string }> => {
  const response = await app.request(
    '/api/collab/invites',
    authed(token, json({ resourceType, resourceId, role, ...extra })),
  )
  expect(response.status).toBe(201)
  return ((await response.json()) as { item: { id: string; token: string } }).item
}

const acceptInvite = (app: App, token: string, inviteToken: string) =>
  app.request(`/api/collab/invites/${inviteToken}/accept`, authed(token, { method: 'POST' }))

const uploadAvatar = async (app: App, token: string): Promise<string> => {
  const form = new FormData()
  form.set('file', new File([new Uint8Array([1, 2, 3])], 'avatar.png', { type: 'image/png' }))
  const response = await app.request('/api/account/avatar', {
    body: form,
    headers: { Authorization: `Bearer ${token}` },
    method: 'POST',
  })
  expect(response.status).toBe(200)
  return ((await response.json()) as { user: { avatarUpdatedAt: string } }).user.avatarUpdatedAt
}

describe('collaboration routes', () => {
  test('owner shares a canvas, invitee accepts and becomes a viewer', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const guestAvatarUpdatedAt = await uploadAvatar(app, guest.token)
    const workflowId = await createWorkflow(app, owner.token)

    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    const accept = await acceptInvite(app, guest.token, invite.token)
    expect(accept.status).toBe(200)
    expect(await accept.json()).toMatchObject({ resourceType: 'workflow', resourceId: workflowId, role: 'viewer' })

    const roster = await app.request(
      `/api/collab/collaborators?resourceType=workflow&resourceId=${workflowId}`,
      authed(owner.token, { method: 'GET' }),
    )
    expect(roster.status).toBe(200)
    const body = (await roster.json()) as {
      viewerRole: string
      collaborators: Array<{ avatarUpdatedAt?: string; userId: string; role: string; source: string }>
    }
    expect(body.viewerRole).toBe('owner')
    expect(body.collaborators).toHaveLength(2)
    expect(body.collaborators.find((item) => item.userId === owner.userId)?.source).toBe('owner')
    expect(body.collaborators.find((item) => item.userId === guest.userId)).toMatchObject({
      avatarUpdatedAt: guestAvatarUpdatedAt,
      role: 'viewer',
      source: 'direct',
    })
  })

  test('viewer can read the canvas but cannot mutate it', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    const read = await app.request(`/api/workflows/${workflowId}`, authed(guest.token, { method: 'GET' }))
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ viewerRole: 'viewer' })

    const rename = await app.request(
      `/api/workflows/${workflowId}`,
      authed(guest.token, { body: JSON.stringify({ name: 'Hijacked' }), headers: { 'Content-Type': 'application/json' }, method: 'PATCH' }),
    )
    expect(rename.status).toBe(403)

    const run = await app.request(
      `/api/workflows/${workflowId}/runs`,
      authed(guest.token, json({ selectedNodeId: 'node_1' })),
    )
    expect(run.status).toBe(403)
  })

  test('owner can promote a viewer to editor', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    const promote = await app.request(
      '/api/collab/collaborators',
      authed(owner.token, {
        body: JSON.stringify({ resourceType: 'workflow', resourceId: workflowId, userId: guest.userId, role: 'editor' }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    )
    expect(promote.status).toBe(200)

    const read = await app.request(`/api/workflows/${workflowId}`, authed(guest.token, { method: 'GET' }))
    expect(await read.json()).toMatchObject({ viewerRole: 'editor' })
  })

  test('a non-collaborator gets 404 for a private canvas', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const stranger = await register(app)
    const workflowId = await createWorkflow(app, owner.token)

    const read = await app.request(`/api/workflows/${workflowId}`, authed(stranger.token, { method: 'GET' }))
    expect(read.status).toBe(404)
  })

  test('project collaborators inherit access to the project canvases', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)

    const projectResponse = await app.request(
      '/api/projects',
      authed(owner.token, json({ name: 'Shared project', workflowIds: [workflowId] })),
    )
    expect(projectResponse.status).toBe(201)
    const projectId = ((await projectResponse.json()) as { item: { id: string } }).item.id

    const invite = await createInvite(app, owner.token, 'project', projectId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    // The guest never had a direct grant on the canvas, only on the project.
    const read = await app.request(`/api/workflows/${workflowId}`, authed(guest.token, { method: 'GET' }))
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ viewerRole: 'viewer' })

    const roster = await app.request(
      `/api/collab/collaborators?resourceType=workflow&resourceId=${workflowId}`,
      authed(owner.token, { method: 'GET' }),
    )
    const body = (await roster.json()) as { collaborators: Array<{ userId: string; source: string }> }
    expect(body.collaborators.find((item) => item.userId === guest.userId)?.source).toBe('inherited')
  })

  test('only the owner can create or revoke share links', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    // A viewer cannot mint new links.
    const viewerInvite = await app.request(
      '/api/collab/invites',
      authed(guest.token, json({ resourceType: 'workflow', resourceId: workflowId, role: 'editor' })),
    )
    expect(viewerInvite.status).toBe(403)

    // Revoked links can no longer be accepted.
    const second = await register(app)
    const reusable = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    const revoke = await app.request(`/api/collab/invites/${reusable.id}`, authed(owner.token, { method: 'DELETE' }))
    expect(revoke.status).toBe(200)
    const accept = await acceptInvite(app, second.token, reusable.token)
    expect(accept.status).toBe(410)
  })

  test('share links enforce max uses without burning idempotent re-accepts', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const firstGuest = await register(app)
    const secondGuest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer', { maxUses: 1 })

    const firstAccept = await acceptInvite(app, firstGuest.token, invite.token)
    expect(firstAccept.status).toBe(200)

    const repeatAccept = await acceptInvite(app, firstGuest.token, invite.token)
    expect(repeatAccept.status).toBe(200)
    expect(await repeatAccept.json()).toMatchObject({
      resourceType: 'workflow',
      resourceId: workflowId,
      role: 'viewer',
    })

    const exhausted = await acceptInvite(app, secondGuest.token, invite.token)
    expect(exhausted.status).toBe(410)
  })

  test('viewer can read canvas chat but cannot start a conversation', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    const list = await app.request(
      `/api/chat/threads?workflowId=${workflowId}`,
      authed(guest.token, { method: 'GET' }),
    )
    expect(list.status).toBe(200)

    const create = await app.request(
      '/api/chat/threads',
      authed(guest.token, json({ workflowId, title: 'Viewer thread' })),
    )
    expect(create.status).toBe(403)
  })

  test('editor can start a canvas conversation owned by the canvas owner', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'editor')
    await acceptInvite(app, guest.token, invite.token)

    const create = await app.request(
      '/api/chat/threads',
      authed(guest.token, json({ workflowId, title: 'Editor thread' })),
    )
    expect(create.status).toBe(201)

    // The owner sees the editor's thread on the shared canvas (homed on the owner account).
    const ownerThreads = await app.request(
      `/api/chat/threads?workflowId=${workflowId}`,
      authed(owner.token, { method: 'GET' }),
    )
    const body = (await ownerThreads.json()) as { items: Array<{ title?: string }> }
    expect(body.items.some((thread) => thread.title === 'Editor thread')).toBe(true)
  })

  test('shared attachment text follows the message workflow grant and a revoked viewer loses access', async () => {
    const app = createTestApp()
    const owner = await register(app), guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)
    const threadResponse = await app.request('/api/chat/threads', authed(owner.token, json({ workflowId })))
    expect(threadResponse.status).toBe(201)
    const threadId = ((await threadResponse.json()) as { item: { id: string } }).item.id
    const form = new FormData()
    form.set('file', new File(['Shared immutable text'], 'shared.txt', { type: 'text/plain' }))
    form.set('purpose', 'chat_attachment'); form.set('retention', 'project_scoped')
    const upload = await app.request('/api/media-objects', authed(owner.token, { method: 'POST', body: form }))
    expect(upload.status).toBe(201)
    const mediaObjectId = ((await upload.json()) as { item: { id: string } }).item.id
    const sent = await app.request(`/api/chat/threads/${threadId}/messages`, authed(owner.token, json({
      assistantResponse: false, parts: [{ type: 'file', name: 'shared.txt', mediaObjectId }],
    })))
    expect(sent.status).toBe(201)
    const message = ((await sent.json()) as { item: { id: string; parts: unknown[] } }).item
    expect(message.parts[0]).not.toHaveProperty('extracted')
    const path = `/api/chat/threads/${threadId}/messages/${message.id}/attachments/0/text`
    const preview = await app.request(path, authed(guest.token))
    expect(preview.status).toBe(200)
    expect(await preview.json()).toEqual({ text: 'Shared immutable text' })
    expect((await app.request(`/api/chat/threads/${threadId}/attachments/prepare`, authed(guest.token, json({ mediaObjectId, name: 'shared.txt' })))).status).toBe(403)
    const revoke = await app.request('/api/collab/collaborators', authed(owner.token, {
      ...json({ resourceType: 'workflow', resourceId: workflowId, userId: guest.userId }), method: 'DELETE',
    }))
    expect(revoke.status).toBe(200)
    expect((await app.request(path, authed(guest.token))).status).toBe(404)
    expect((await app.request(path, authed(owner.token))).status).toBe(200)
  })

  test('a shared canvas appears in the collaborator projects overview', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    const overview = await app.request('/api/projects/overview', authed(guest.token, { method: 'GET' }))
    expect(overview.status).toBe(200)
    const body = (await overview.json()) as {
      ungroupedWorkflows: Array<{ id: string; shared?: boolean; sharedByMe?: boolean }>
    }
    const sharedWorkflow = body.ungroupedWorkflows.find((workflow) => workflow.id === workflowId)
    // The collaborator sees it as "shared with me", not "shared by me".
    expect(sharedWorkflow?.shared).toBe(true)
    expect(sharedWorkflow?.sharedByMe).toBeUndefined()

    // The owner sees the same canvas flagged as one they shared with others.
    const ownerOverview = await app.request('/api/projects/overview', authed(owner.token, { method: 'GET' }))
    const ownerBody = (await ownerOverview.json()) as {
      ungroupedWorkflows: Array<{ id: string; shared?: boolean; sharedByMe?: boolean }>
    }
    const ownedWorkflow = ownerBody.ungroupedWorkflows.find((workflow) => workflow.id === workflowId)
    expect(ownedWorkflow?.sharedByMe).toBe(true)
    expect(ownedWorkflow?.shared).toBeUndefined()
  })

  test("the owner's project card is flagged when a canvas inside it is shared", async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const projectResponse = await app.request(
      '/api/projects',
      authed(owner.token, json({ name: 'Project with shared canvas', workflowIds: [workflowId] })),
    )
    const projectId = ((await projectResponse.json()) as { item: { id: string } }).item.id
    // Share only the nested canvas, not the project itself.
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'editor')
    await acceptInvite(app, guest.token, invite.token)

    const overview = await app.request('/api/projects/overview', authed(owner.token, { method: 'GET' }))
    const body = (await overview.json()) as {
      projects: Array<{ id: string; sharedByMe?: boolean; workflows: Array<{ id: string; sharedByMe?: boolean }> }>
    }
    const project = body.projects.find((candidate) => candidate.id === projectId)
    expect(project?.sharedByMe).toBe(true)
    expect(project?.workflows.find((workflow) => workflow.id === workflowId)?.sharedByMe).toBe(true)
  })

  test('a shared project appears in the collaborator projects overview', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const projectResponse = await app.request(
      '/api/projects',
      authed(owner.token, json({ name: 'Shared project', workflowIds: [workflowId] })),
    )
    const projectId = ((await projectResponse.json()) as { item: { id: string } }).item.id
    const invite = await createInvite(app, owner.token, 'project', projectId, 'editor')
    await acceptInvite(app, guest.token, invite.token)

    const overview = await app.request('/api/projects/overview', authed(guest.token, { method: 'GET' }))
    const body = (await overview.json()) as {
      projects: Array<{ id: string; workflows: Array<{ id: string }> }>
      ungroupedWorkflows: Array<{ id: string }>
    }
    expect(body.projects.some((project) => project.id === projectId)).toBe(true)
    // The shared project's canvas is shown under the project, not duplicated as ungrouped.
    expect(body.ungroupedWorkflows.some((workflow) => workflow.id === workflowId)).toBe(false)
  })

  test('collaborators can read workflow-linked owner media but not unrelated owner media', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const stranger = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    const form = new FormData()
    form.set('file', new File([new Uint8Array([1, 2, 3, 4])], 'pixel.png', { type: 'image/png' }))
    form.set('purpose', 'workflow_slot')
    const upload = await app.request('/api/media-objects', authed(owner.token, { body: form, method: 'POST' }))
    expect(upload.status).toBe(201)
    const privateMediaId = ((await upload.json()) as { item: { id: string } }).item.id

    const privateAsGuest = await app.request(
      `/api/media-objects/${privateMediaId}/content`,
      authed(guest.token, { method: 'GET', redirect: 'manual' }),
    )
    expect(privateAsGuest.status).toBe(404)

    const linkedForm = new FormData()
    linkedForm.set('file', new File([new Uint8Array([4, 3, 2, 1])], 'workflow.png', { type: 'image/png' }))
    linkedForm.set('purpose', 'workflow_slot')
    linkedForm.set('workflowId', workflowId)
    const linkedUpload = await app.request('/api/media-objects', authed(owner.token, {
      body: linkedForm,
      headers: { 'X-Mina-Workflow-Id': workflowId },
      method: 'POST',
    }))
    expect(linkedUpload.status).toBe(201)
    const mediaId = ((await linkedUpload.json()) as { item: { id: string; workflowId?: string } }).item.id

    const asGuest = await app.request(
      `/api/media-objects/${mediaId}/content`,
      authed(guest.token, { method: 'GET', redirect: 'manual' }),
    )
    expect(asGuest.status).toBe(302)

    // The slot preview first reads metadata; it must also be cross-account readable.
    const metaGuest = await app.request(`/api/media-objects/${mediaId}`, authed(guest.token, { method: 'GET' }))
    expect(metaGuest.status).toBe(200)
    const metaStranger = await app.request(`/api/media-objects/${mediaId}`, authed(stranger.token, { method: 'GET' }))
    expect(metaStranger.status).toBe(404)

    const asStranger = await app.request(
      `/api/media-objects/${mediaId}/content`,
      authed(stranger.token, { method: 'GET', redirect: 'manual' }),
    )
    expect(asStranger.status).toBe(404)
  })

  test('changing a collaborator role publishes a live access-changed event to the canvas', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    const events: Array<{ type: string; payload: unknown }> = []
    const unsubscribe = app.workflowEventBus.subscribe(workflowId, (event) => {
      events.push({ payload: event.payload, type: event.type })
    })

    const promote = await app.request(
      '/api/collab/collaborators',
      authed(owner.token, {
        body: JSON.stringify({ resourceType: 'workflow', resourceId: workflowId, userId: guest.userId, role: 'editor' }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    )
    expect(promote.status).toBe(200)
    unsubscribe()

    expect(events).toContainEqual({
      payload: { role: 'editor', userId: guest.userId },
      type: 'workflow.collaboration.access.changed',
    })
  })

  test('an editor upload is owned by the canvas owner and attributed to the uploader', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const editor = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'editor')
    await acceptInvite(app, editor.token, invite.token)

    const form = new FormData()
    form.set('file', new File([new Uint8Array([5, 6, 7])], 'editor.png', { type: 'image/png' }))
    form.set('purpose', 'workflow_slot')
    form.set('workflowId', workflowId)
    const upload = await app.request('/api/media-objects', authed(editor.token, {
      body: form,
      headers: { 'X-Mina-Workflow-Id': workflowId },
      method: 'POST',
    }))
    expect(upload.status).toBe(201)
    const item = ((await upload.json()) as { item: { id: string; createdByUserId?: string } }).item
    // Recorded the uploading user even though the object is owned by the owner workspace.
    expect(item.createdByUserId).toBe(editor.userId)

    // The owner can read the collaborator's upload (it lives under the owner account).
    const asOwner = await app.request(
      `/api/media-objects/${item.id}/content`,
      authed(owner.token, { method: 'GET', redirect: 'manual' }),
    )
    expect(asOwner.status).toBe(302)
  })

  test('a viewer cannot upload media to a shared canvas', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    const form = new FormData()
    form.set('file', new File([new Uint8Array([1])], 'v.png', { type: 'image/png' }))
    form.set('purpose', 'workflow_slot')
    form.set('workflowId', workflowId)
    const upload = await app.request('/api/media-objects', authed(guest.token, {
      body: form,
      headers: { 'X-Mina-Workflow-Id': workflowId },
      method: 'POST',
    }))
    expect(upload.status).toBe(403)
  })

  test('a collaborator can leave a shared canvas', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const guest = await register(app)
    const workflowId = await createWorkflow(app, owner.token)
    const invite = await createInvite(app, owner.token, 'workflow', workflowId, 'viewer')
    await acceptInvite(app, guest.token, invite.token)

    const leave = await app.request(
      '/api/collab/collaborators',
      authed(guest.token, {
        body: JSON.stringify({ resourceType: 'workflow', resourceId: workflowId, userId: guest.userId }),
        headers: { 'Content-Type': 'application/json' },
        method: 'DELETE',
      }),
    )
    expect(leave.status).toBe(200)

    const read = await app.request(`/api/workflows/${workflowId}`, authed(guest.token, { method: 'GET' }))
    expect(read.status).toBe(404)
  })
})
