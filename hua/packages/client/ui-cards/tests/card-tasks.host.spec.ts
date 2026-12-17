import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ModelKeySchema } from '@hua/contracts'
import { DocumentError, newDocumentId } from '@hua/documents'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId, newProjectId } from '@hua/ids'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import { AssetError, newAssetId, newAssetImageId, newVariantId, type AssetDetail, type AssetScope } from '@hua/story-assets'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import * as policy from '@hua/policy'
import { CardTasksRemote } from '../src/index.ts'

function createTask(overrides: Partial<GenTask> = {}): GenTask {
  const id = overrides.id ?? newGenTaskId()
  const canvasId = overrides.origin?.canvasId ?? newCanvasId()
  const nodeId = overrides.origin?.nodeId ?? newNodeId()
  return {
    id,
    origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
    idempotencyKey: 'session:call-1',
    model: 'openai/gpt-image-1',
    draft: { model: ModelKeySchema.parse('openai/gpt-image-1'), params: { prompt: 'secret prompt' } },
    config: {},
    source: 'byok',
    status: 'queued',
    statusVersion: 1,
    attempt: 1,
    deadlineAt: 2_000,
    estimate: { currency: 'USD', amount: 0.25, metrics: {} },
    createdAt: 1_000,
    updatedAt: 1_000,
    resources: [],
    ...overrides,
  }
}

function setup(initial?: GenTask) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  let current = initial
  const get = vi.fn((id: string) => (current?.id === id ? current : undefined))
  const retry = vi.fn((id: string, options?: { confirmUnknown?: boolean }) => {
    if (!current || current.id !== id) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    if (current.status === 'unknown' && options?.confirmUnknown !== true) {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    const { errorCode: _cleared, ...rest } = current
    current = { ...rest, status: 'queued', statusVersion: current.statusVersion + 1 }
    return current
  })
  const urlFor = vi.fn((id: string, variant?: string) => (
    variant === 'thumb' ? `/hua/media/${id}?v=thumb&rev=1` : `/hua/media/${id}`
  ))
  ctx.provide('genTasks', { get, retry })
  ctx.provide('mediaStore', { urlFor })
  ctx.provide('remoteAccess', {})
  ctx.provide('typert', {})
  ctx.provide('typertGateway', { register: vi.fn(() => () => {}) })
  const remote = new CardTasksRemote(ctx)
  return {
    ctx,
    remote,
    get,
    retry,
    urlFor,
    setTask(task: GenTask) { current = task },
  }
}

describe('CardTasksRemote', () => {
  it('projects persistent task state with same-origin thumbnail URLs from mediaStore.urlFor', () => {
    const mediaA = newMediaObjectId()
    const mediaB = newMediaObjectId()
    const task = createTask({
      status: 'succeeded',
      statusVersion: 4,
      resources: [
        { role: 'input', slot: 'ref', mediaId: newMediaObjectId(), ordinal: 0 },
        { role: 'output', slot: 'primary', mediaId: mediaB, ordinal: 1 },
        { role: 'output', slot: 'primary', mediaId: mediaA, ordinal: 0 },
      ],
    })
    const { remote, urlFor } = setup(task)
    const snapshot = remote.get({
      canvasId: task.origin.canvasId,
      nodeId: task.origin.nodeId,
      taskId: task.id,
    })
    expect(snapshot).toEqual({
      taskId: task.id,
      status: 'succeeded',
      statusVersion: 4,
      source: 'byok',
      media: [
        { id: mediaA, thumbUrl: `/hua/media/${mediaA}?v=thumb&rev=1`, fullUrl: `/hua/media/${mediaA}` },
        { id: mediaB, thumbUrl: `/hua/media/${mediaB}?v=thumb&rev=1`, fullUrl: `/hua/media/${mediaB}` },
      ],
    })
    expect(urlFor).toHaveBeenCalledWith(mediaA, 'thumb')
    expect(urlFor).toHaveBeenCalledWith(mediaA, 'original')
    expect(urlFor).toHaveBeenCalledWith(mediaB, 'thumb')
    expect(remote.get({
      canvasId: newCanvasId(),
      nodeId: task.origin.nodeId,
      taskId: task.id,
    })).toBeNull()
  })

  it('forwards retry confirmation for unknown tasks and rejects mismatched targets', () => {
    const task = createTask({ status: 'unknown', statusVersion: 2 })
    const { remote, retry } = setup(task)
    const target = { canvasId: task.origin.canvasId, nodeId: task.origin.nodeId, taskId: task.id }
    expect(() => remote.retry(target)).toThrow(GenTaskError)
    expect(retry).toHaveBeenCalledWith(task.id, undefined)
    expect(remote.retry({ ...target, confirmUnknown: true })).toMatchObject({
      taskId: task.id,
      status: 'queued',
      statusVersion: 3,
    })
    expect(retry).toHaveBeenLastCalledWith(task.id, { confirmUnknown: true })
    expect(() => remote.retry({ ...target, nodeId: newNodeId() })).toThrow(GenTaskError)
  })

  it('streams initial snapshot and matching task events until aborted', async () => {
    const task = createTask({ status: 'queued', statusVersion: 1 })
    const { ctx, remote } = setup(task)
    const controller = new AbortController()
    const stream = remote.watch({
      canvasId: task.origin.canvasId,
      nodeId: task.origin.nodeId,
      taskId: task.id,
    }, controller.signal)[Symbol.asyncIterator]()
    const first = await stream.next()
    expect(first.value).toMatchObject({ taskId: task.id, status: 'queued', statusVersion: 1 })

    const unrelated = createTask({ status: 'running', statusVersion: 9 })
    ctx.emit('hua/task/updated', unrelated)
    const running = { ...task, status: 'running' as const, statusVersion: 2 }
    ctx.emit('hua/task/updated', running)
    const second = await stream.next()
    expect(second.value).toMatchObject({ taskId: task.id, status: 'running', statusVersion: 2 })

    const mediaId = newMediaObjectId()
    const settled = {
      ...task,
      status: 'succeeded' as const,
      statusVersion: 3,
      resources: [{ role: 'output', slot: 'primary', mediaId, ordinal: 0 }],
    }
    ctx.emit('hua/task/settled', settled)
    const third = await stream.next()
    expect(third.value).toMatchObject({
      taskId: task.id,
      status: 'succeeded',
      statusVersion: 3,
      media: [{ id: mediaId, thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`, fullUrl: `/hua/media/${mediaId}` }],
    })

    controller.abort()
    const end = await stream.next()
    expect(end.done).toBe(true)
  })

  it('resolves live story assets across canvas and project scopes and returns null when deleted', () => {
    const { ctx, remote, urlFor } = setup()
    const projectId = newProjectId()
    const canvasId = newCanvasId()
    const assetId = newAssetId()
    const variantId = newVariantId()
    const primaryMediaId = newMediaObjectId()
    const attachedMediaId = newMediaObjectId()
    const scope: AssetScope = { kind: 'project', id: projectId }
    const detail: AssetDetail = {
      id: assetId,
      scope,
      type: 'character',
      refKey: '@char_lin',
      name: 'Lin',
      description: null,
      voiceMediaId: null,
      defaultVariantId: variantId,
      origin: { author: 'person' },
      variants: [{ id: variantId, assetId, stateKey: 'base', title: 'Base', refKey: '@var_lin_base' }],
      images: [{
        id: newAssetImageId(),
        assetId,
        variantId,
        mediaId: primaryMediaId,
        refKey: '@img_lin_1',
        caption: null,
        isPrimary: true,
      }],
    }
    let deleted = false
    ctx.provide('canvas', {
      list: () => [
        { id: canvasId, projectId, title: 'Main', updatedAt: 1 },
        { id: newCanvasId(), projectId, title: 'Sibling', updatedAt: 2 },
      ],
    })
    ctx.provide('storyAssets', {
      resolveRef: (s: AssetScope, ref: string) => (
        !deleted && s.kind === 'project' && s.id === projectId && ref === '@char_lin'
          ? { kind: 'asset', assetId, refKey: '@char_lin' }
          : undefined
      ),
      get: (id: string) => {
        if (deleted || id !== assetId) throw new AssetError('HUA_ASSET_NOT_FOUND')
        return detail
      },
    })

    expect(remote.getAsset({ ref: '@char_lin' })).toEqual({
      assetId,
      scope,
      ref: '@char_lin',
      name: 'Lin',
      type: 'character',
      media: {
        id: primaryMediaId,
        thumbUrl: `/hua/media/${primaryMediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${primaryMediaId}`,
      },
    })
    expect(remote.getAsset({ ref: '@char_lin', mediaId: attachedMediaId })).toMatchObject({
      assetId,
      media: {
        id: attachedMediaId,
        thumbUrl: `/hua/media/${attachedMediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${attachedMediaId}`,
      },
    })
    expect(urlFor).toHaveBeenCalledWith(primaryMediaId, 'thumb')
    expect(urlFor).toHaveBeenCalledWith(attachedMediaId, 'thumb')

    deleted = true
    expect(remote.getAsset({ ref: '@char_lin' })).toBeNull()
    expect(remote.getAsset({ ref: '   ' })).toBeNull()
  })

  it('reads live document metadata without transferring body text and returns null when deleted', () => {
    const { ctx, remote } = setup()
    const documentId = newDocumentId()
    const canvasId = newCanvasId()
    const scope = { kind: 'canvas' as const, id: canvasId }
    let deleted = false
    const read = vi.fn((id: string, options?: { range?: { from: number; to: number } }) => {
      if (deleted || id !== documentId) throw new DocumentError('HUA_DOC_NOT_FOUND')
      expect(options).toEqual({ range: { from: 0, to: 0 } })
      return {
        document: {
          id: documentId,
          scope,
          kind: 'script' as const,
          title: 'Episode 1',
          currentVersion: 3,
          createdAt: 1,
          updatedAt: 2,
        },
      }
    })
    ctx.provide('documents', { read })

    expect(remote.getDocument(documentId)).toEqual({
      documentId,
      scope,
      kind: 'script',
      title: 'Episode 1',
      currentVersion: 3,
    })

    deleted = true
    expect(remote.getDocument(documentId)).toBeNull()
    expect(remote.getDocument('not-a-uuid' as typeof documentId)).toBeNull()
  })

  it('binds session-scoped spend approval to an active responder lease and rejects missing fields or services', () => {
    const { ctx, remote } = setup()
    expect(remote.claimSessionApproval({ sessionId: 'sess-1', callId: 'call-1', toolName: 'generate_image' })).toBeNull()
    expect(remote.grantSessionApproval({
      sessionId: 'sess-1', callId: 'call-1', toolName: 'generate_image', responderToken: 'tok-1',
    })).toBe(false)
    expect(remote.getSpendApprovalStatus({ sessionId: 'sess-1', callId: 'call-1', toolName: 'generate_image' })).toBe('unknown')

    const session = { id: 'sess-1' }
    const claimSessionGrantResponder = vi.fn((_session: unknown, callId: string, toolName: string) => (
      callId === 'call-1' && toolName === 'generate_image' ? 'tok-1' : null
    ))
    const releaseSessionGrantResponder = vi.fn((_session: unknown, callId: string, toolName: string, token: string) => (
      callId === 'call-1' && toolName === 'generate_image' && token === 'tok-1'
    ))
    const requestSessionGrant = vi.fn((_session: unknown, callId: string, toolName: string, token: string) => (
      callId === 'call-1' && toolName === 'generate_image' && token === 'tok-1'
    ))
    const getSpendApprovalStatus = vi.fn(() => 'allowed-session' as const)
    ctx.provide('huaPolicy', {
      evaluate: vi.fn(),
      grant: vi.fn(),
      claimSessionGrantResponder,
      releaseSessionGrantResponder,
      requestSessionGrant,
      getSpendApprovalStatus,
      revoke: vi.fn(),
    } as never)
    ctx.provide('agents', { get: vi.fn((id: string) => (id === 'sess-1' ? { session } : undefined)) } as never)

    expect(remote.grantSessionApproval({ sessionId: '   ', callId: 'call-1', toolName: 'generate_image', responderToken: 'tok-1' })).toBe(false)
    expect(remote.grantSessionApproval({ sessionId: 'sess-1', callId: '   ', toolName: 'generate_image', responderToken: 'tok-1' })).toBe(false)
    expect(remote.grantSessionApproval({ sessionId: 'sess-1', callId: 'call-1', toolName: '', responderToken: 'tok-1' })).toBe(false)
    expect(remote.grantSessionApproval({ sessionId: 'sess-1', callId: 'call-1', toolName: 'generate_image', responderToken: '   ' })).toBe(false)
    expect(remote.grantSessionApproval({ sessionId: 'missing', callId: 'call-1', toolName: 'generate_image', responderToken: 'tok-1' })).toBe(false)
    expect(remote.grantSessionApproval({ sessionId: 'sess-1', callId: 'stale-call', toolName: 'generate_image', responderToken: 'tok-1' })).toBe(false)
    expect(remote.claimSessionApproval({ sessionId: 'sess-1', callId: 'call-1', toolName: 'generate_image' })).toBe('tok-1')
    expect(remote.grantSessionApproval({ sessionId: 'sess-1', callId: 'call-1', toolName: 'generate_image', responderToken: 'tok-1' })).toBe(true)
    expect(remote.releaseSessionApproval({ sessionId: 'sess-1', callId: 'call-1', toolName: 'generate_image', responderToken: 'tok-1' })).toBe(true)
    expect(remote.getSpendApprovalStatus({ sessionId: 'sess-1', callId: 'call-1', toolName: 'generate_image' })).toBe('allowed-session')
    expect(requestSessionGrant).toHaveBeenCalledWith(session, 'call-1', 'generate_image', 'tok-1')
  })

  it('binds CardTasksRemote session grant to real @hua/policy pending request across cancel, delegation, failure, and accept', async () => {
    const { ctx, remote } = setup()
    const recorded: Array<{ type: string; data: Record<string, unknown> }> = []
    const sessionId = SessionId('sess-live-policy')
    let failResultCallId: string | null = null
    const session = {
      id: sessionId,
      append(type: string, data: Record<string, unknown>) {
        if (
          type === 'hua/approval'
          && failResultCallId !== null
          && data.callId === failResultCallId
          && data.stage === 'result'
        ) {
          throw new Error('simulated append failure')
        }
        recorded.push({ type, data })
      },
    }
    const agent = { session }
    const estimate = { currency: 'USD', amount: 0.25, metrics: { images: 1 } }

    ctx.provide('huaUsage', {
      summary: () => ({ groups: [], totals: {} }),
    } as never)
    ctx.provide('huaTools', {
      get: (name: string) => (name === 'generate_image'
        ? {
          kind: 'job',
          sideEffect: 'spend',
          estimate: async () => estimate,
          approvalDetails: async () => ({ target: 'Shot 9', model: 'GPT Image 1', quotaSource: 'byok' as const }),
        }
        : undefined),
    } as never)
    ctx.provide('approval', {
      request: async (req: { agent: object; callId?: string; toolName: string; signal?: AbortSignal }) => {
        if (req.signal?.aborted) return 'cancelled'
        const answer = ctx.waterfall(
          req.agent as never,
          'approval/request' as never,
          req as never,
          () => Promise.resolve('unavailable'),
        ) as Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>
        if (!req.signal) return await answer
        return await new Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>((resolve) => {
          const onAbort = () => {
            req.signal?.removeEventListener('abort', onAbort)
            resolve('cancelled')
          }
          req.signal?.addEventListener('abort', onAbort, { once: true })
          void answer.then((outcome) => {
            req.signal?.removeEventListener('abort', onAbort)
            resolve(outcome)
          })
        })
      },
    } as never)
    ctx.provide('agents', {
      get: (id: string) => (id === sessionId ? agent : undefined),
    } as never)

    await ctx.plugin(policy)

    // 1. Cancelled before answer -> current call fails, late grant is rejected, next evaluate still requires approval.
    const cancelController = new AbortController()
    const disposeCancel = ctx.on('approval/request' as never, (async (req: { callId?: string; toolName: string }) => {
      const token = remote.claimSessionApproval({ sessionId, callId: req.callId!, toolName: req.toolName })
      expect(token).toBeTruthy()
      cancelController.abort(new Error('cancelled before answer'))
      expect(remote.grantSessionApproval({
        sessionId,
        callId: req.callId!,
        toolName: req.toolName,
        responderToken: token!,
      })).toBe(false)
      return 'cancelled'
    }) as never)
    const cancelledOutcome = await ctx.huaSpendPolicy.approve({
      agent: agent as never,
      name: 'generate_image',
      callId: 'call-cancel-after-grant',
      arguments: {},
      signal: cancelController.signal,
    } as never, estimate)
    disposeCancel()
    expect(cancelledOutcome).toBe(false)
    expect(ctx.huaPolicy.evaluate(session as never, 'generate_image', estimate)).toEqual({ kind: 'require_approval' })

    // 2. First responder delegates with dropped release -> A's in-flight grant arrives BEFORE B claims ->
    // stale grant fails immediately, B remains answerable and rejects.
    let staleToken: string | null = null
    const disposeDelegate1 = ctx.on('approval/request' as never, (async (req: { callId?: string; toolName: string }, next: () => Promise<string>) => {
      staleToken = remote.claimSessionApproval({ sessionId, callId: req.callId!, toolName: req.toolName })
      expect(staleToken).toBeTruthy()
      return await next()
    }) as never)
    const disposeDelegate2 = ctx.on('approval/request' as never, (async (req: { callId?: string; toolName: string; signal?: AbortSignal }) => {
      // Deliver A's in-flight grant BEFORE B claims a new token.
      expect(remote.grantSessionApproval({
        sessionId,
        callId: req.callId!,
        toolName: req.toolName,
        responderToken: staleToken!,
      })).toBe(false)
      expect(req.signal?.aborted).toBe(false)
      const tokenB = remote.claimSessionApproval({ sessionId, callId: req.callId!, toolName: req.toolName })
      expect(tokenB).toBeTruthy()
      expect(remote.grantSessionApproval({
        sessionId,
        callId: req.callId!,
        toolName: req.toolName,
        responderToken: staleToken!,
      })).toBe(false)
      expect(req.signal?.aborted).toBe(false)
      return 'rejected'
    }) as never)
    const delegatedOutcome = await ctx.huaSpendPolicy.approve({
      agent: agent as never,
      name: 'generate_image',
      callId: 'call-delegated-reject',
      arguments: {},
      signal: new AbortController().signal,
    } as never, estimate)
    disposeDelegate1()
    disposeDelegate2()
    expect(delegatedOutcome).toBe(false)
    expect(ctx.huaPolicy.evaluate(session as never, 'generate_image', estimate)).toEqual({ kind: 'require_approval' })
    expect(remote.getSpendApprovalStatus({
      sessionId,
      callId: 'call-delegated-reject',
      toolName: 'generate_image',
    })).toBe('rejected')

    // 2b. Timed-out grant status check invalidates in-flight token before returning 'pending' -> late grant fails.
    const disposeTimeoutReconcile = ctx.on('approval/request' as never, (async (req: { callId?: string; toolName: string; signal?: AbortSignal }) => {
      const token = remote.claimSessionApproval({ sessionId, callId: req.callId!, toolName: req.toolName })
      expect(token).toBeTruthy()
      expect(remote.getSpendApprovalStatus({
        sessionId,
        callId: req.callId!,
        toolName: req.toolName,
        invalidateResponderToken: token!,
      })).toBe('pending')
      expect(remote.grantSessionApproval({
        sessionId,
        callId: req.callId!,
        toolName: req.toolName,
        responderToken: token!,
      })).toBe(false)
      expect(req.signal?.aborted).toBe(false)
      return 'allowed-once'
    }) as never)
    const timeoutReconcileOutcome = await ctx.huaSpendPolicy.approve({
      agent: agent as never,
      name: 'generate_image',
      callId: 'call-timeout-reconcile',
      arguments: {},
      signal: new AbortController().signal,
    } as never, estimate)
    disposeTimeoutReconcile()
    expect(timeoutReconcileOutcome).toBe(true)
    expect(ctx.huaPolicy.evaluate(session as never, 'generate_image', estimate)).toEqual({ kind: 'require_approval' })
    expect(remote.getSpendApprovalStatus({
      sessionId,
      callId: 'call-timeout-reconcile',
      toolName: 'generate_image',
    })).toBe('allowed-once')

    // 3. Result append throws after session grant -> approve rejects and leaves no session grant.
    failResultCallId = 'call-append-failed'
    const disposeAppendFail = ctx.on('approval/request' as never, (async (req: { callId?: string; toolName: string }) => {
      const token = remote.claimSessionApproval({ sessionId, callId: req.callId!, toolName: req.toolName })
      expect(token).toBeTruthy()
      expect(remote.grantSessionApproval({
        sessionId,
        callId: req.callId!,
        toolName: req.toolName,
        responderToken: token!,
      })).toBe(true)
      return new Promise(() => {})
    }) as never)
    await expect(ctx.huaSpendPolicy.approve({
      agent: agent as never,
      name: 'generate_image',
      callId: 'call-append-failed',
      arguments: {},
      signal: new AbortController().signal,
    } as never, estimate)).rejects.toThrow('simulated append failure')
    disposeAppendFail()
    failResultCallId = null
    expect(ctx.huaPolicy.evaluate(session as never, 'generate_image', estimate)).toEqual({ kind: 'require_approval' })

    // 4. Grant atomically settles request, aborts interaction signal, appends allowed-session, and commits grant.
    let acceptedSignal: AbortSignal | undefined
    const disposeAccept = ctx.on('approval/request' as never, (async (req: { callId?: string; toolName: string; signal?: AbortSignal }) => {
      acceptedSignal = req.signal
      const token = remote.claimSessionApproval({ sessionId, callId: req.callId!, toolName: req.toolName })
      expect(token).toBeTruthy()
      expect(remote.grantSessionApproval({
        sessionId,
        callId: req.callId!,
        toolName: req.toolName,
        responderToken: token!,
      })).toBe(true)
      return new Promise(() => {})
    }) as never)
    const acceptedOutcome = await ctx.huaSpendPolicy.approve({
      agent: agent as never,
      name: 'generate_image',
      callId: 'call-accept-session',
      arguments: {},
      signal: new AbortController().signal,
    } as never, estimate)
    disposeAccept()
    expect(acceptedOutcome).toBe(true)
    expect(acceptedSignal?.aborted).toBe(true)
    expect(ctx.huaPolicy.evaluate(session as never, 'generate_image', estimate)).toEqual({ kind: 'allow' })
    expect(remote.getSpendApprovalStatus({
      sessionId,
      callId: 'call-accept-session',
      toolName: 'generate_image',
    })).toBe('allowed-session')
    expect(recorded.filter(e => e.type === 'hua/approval' && e.data.stage === 'result').map(e => ({
      callId: e.data.callId,
      userConclusion: e.data.userConclusion,
    }))).toEqual([
      { callId: 'call-cancel-after-grant', userConclusion: 'cancelled' },
      { callId: 'call-delegated-reject', userConclusion: 'rejected' },
      { callId: 'call-timeout-reconcile', userConclusion: 'allowed-once' },
      { callId: 'call-accept-session', userConclusion: 'allowed-session' },
    ])
  })
})
