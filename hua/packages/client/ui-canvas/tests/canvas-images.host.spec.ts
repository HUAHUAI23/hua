import { Context } from '@deepseek-ai/cordis'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { Peer, type HostConnectionRpc } from '@deepseek-ai/dsh-client-connection'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import type { CanvasOp, CanvasOrigin } from '@hua/canvas'
import * as canvasYjs from '@hua/canvas-yjs'
import * as connections from '@hua/connections'
import { ConnectionSelector, type ConnectionsService } from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import * as flows from '@hua/flows'
import { createFakeFlows, newFlowRunId, type FlowRunView, type NodeRunState } from '@hua/flows'
import { HuaGenerationService } from '@hua/generation'
import { GenTaskError, type GenTask, type GenTasks } from '@hua/gen-tasks'

type GenTaskCreateInput = Parameters<GenTasks['create']>[0]
import { newCanvasId, newConnectionId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId } from '@hua/ids'
import { ModelKeySchema, ScriptIdSchema, type ModelKey } from '@hua/contracts'
import { z } from 'zod'
import {
  GOOGLE_GENAI_MODEL_SPECS,
  volcengineSeedance20MiniSpec,
  volcengineSeedance20Spec,
  volcengineSeedance25FlashSpec,
  volcengineSeedance25Spec,
  volcengineSeedream55Spec,
} from '@hua/model-catalog'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { paramsForMedia, videoMediaRules } from '../src/model-media.ts'
import { CanvasImages } from '../src/index.ts'
import {
  collectValidatedModelParams,
  parseSelectOptionValue,
  reconcileModelParams,
  resolveEffectiveParamFields,
  validateModelParams,
} from '../src/model-params.ts'

const submittedImage = { model: volcengineSeedream55Spec.key, prompt: 'A red kite', references: [] }
const submittedVideo = { model: volcengineSeedance20MiniSpec.key, prompt: 'A red kite', references: [] }
const veo31Spec = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.key === 'video/google/veo-3.1-generate-preview')
const veo31FastSpec = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.key === 'video/google/veo-3.1-fast-generate-preview')

describe('ModelSpec parameter validation & reconciliation against real catalog specs', () => {
  const frameModels = [volcengineSeedance20MiniSpec, volcengineSeedance25Spec, volcengineSeedance25FlashSpec]
  const first = { kind: 'image', role: 'first_frame', mediaObjectId: newMediaObjectId() } as const
  const last = { ...first, role: 'last_frame', mediaObjectId: newMediaObjectId() } as const
  const reference = { ...first, role: 'reference', mediaObjectId: newMediaObjectId() } as const
  const item = { id: newSlotItemId(), order: 0, required: true,
    source: { type: 'media_object', mediaObjectId: first.mediaObjectId } } as const
  const prompt = 'Waves'
  const previous = { durationSeconds: 6, resolution: '720p', ratio: '16:9' }

  it.each(frameModels)('applies the first-frame ratio required by $displayName', target => {
    const media = [first]
    expect(() => volcengineSeedance20Spec.prepareConfig({ params: { prompt, ...previous }, media })).not.toThrow()
    const ui = target.ui!
    const reconciled = reconcileModelParams(previous, ui, target.paramsSchema)
    const params = paramsForMedia({ mediaSlots: { firstFrame: [item] } }, target, reconciled)
    expect(paramsForMedia({ targetSlot: 'firstFrame' }, target, reconciled)).toEqual(params)
    expect(params).toMatchObject({ ...previous, ratio: 'adaptive' })
    expect(validateModelParams(params, ui, target.paramsSchema).valid).toBe(true)
    expect(() => target.prepareConfig({ params: { prompt, ...params }, media })).not.toThrow()
    expect(() => target.prepareConfig({ params: { prompt, ...params, ratio: '16:9' }, media })).toThrow()
    expect(paramsForMedia({ mediaSlots: {} }, target, reconciled, true)).toEqual(params)
  })

  it.each([...frameModels, veo31Spec!, veo31FastSpec!])('matches $displayName frame combinations', target => {
    const params = { prompt, ...paramsForMedia({ mediaSlots: { firstFrame: [item] } }, target, { ...target.ui!.defaults }) }
    for (const { slots, media } of [
      { slots: { firstFrame: [item], referenceImages: [item] }, media: [first, reference] },
      { slots: { lastFrame: [item] }, media: [last] },
    ]) {
      expect(() => volcengineSeedance20Spec.prepareConfig({ params: { prompt, ...previous }, media })).not.toThrow()
      expect(() => target.prepareConfig({ params, media })).toThrow()
      expect(videoMediaRules(slots, target.key, false).incompatible).toBe(true)
      expect(videoMediaRules(slots, volcengineSeedance20Spec.key, false).incompatible).toBe(false)
    }
    expect(videoMediaRules({ referenceImages: [item] }, target.key, true).incompatible).toBe(true)
    expect(videoMediaRules({ lastFrame: [item] }, target.key, true).incompatible).toBe(false)
    expect(() => target.prepareConfig({ params, media: [first, last] })).not.toThrow()
  })

  it.each([volcengineSeedance20Spec, ...frameModels])('matches $displayName audio pairing rules', target => {
    const audio = { ...reference, kind: 'audio', mediaObjectId: newMediaObjectId(), metadata: { durationSeconds: 6 } } as const
    const video = { ...audio, kind: 'video', mediaObjectId: newMediaObjectId() } as const
    const audioSlot = { ...item, source: { ...item.source, mediaObjectId: audio.mediaObjectId } }
    const slots = { referenceAudios: [audioSlot] }
    const params = { prompt, ...previous }
    const prepareAudio = () => target.prepareConfig({ params, media: [audio] })
    const mini = target === volcengineSeedance20MiniSpec
    if (mini) expect(prepareAudio).toThrow(/require an image or video reference/)
    else expect(prepareAudio).not.toThrow()
    expect(videoMediaRules(slots, target.key, false).incompatible).toBe(mini)
    for (const [slot, visual] of [['referenceImages', reference], ['referenceVideos', video]] as const) {
      expect(() => target.prepareConfig({ params, media: [audio, visual] })).not.toThrow()
      expect(videoMediaRules({ ...slots, [slot]: [item] }, target.key, false).incompatible).toBe(false)
    }
  })

  it.each([veo31Spec!, veo31FastSpec!])('defers incompatible person generation to $displayName on switch', target => {
    for (const { mediaSlots, media, allowed, rejected } of [
      { mediaSlots: {}, media: [], allowed: 'allow_all', rejected: 'allow_adult' },
      { mediaSlots: { referenceImages: [item] }, media: [reference], allowed: 'allow_adult', rejected: 'allow_all' },
    ]) {
      const reconciled = reconcileModelParams({ ...previous, personGeneration: rejected }, target.ui!, target.paramsSchema)
      const params = paramsForMedia({ mediaSlots }, target, reconciled)
      expect(params).not.toHaveProperty('personGeneration')
      expect(videoMediaRules(mediaSlots, target.key, false).personGeneration).toBe(allowed)
      expect(target.prepareConfig({ params: { prompt, ...params }, media })).toMatchObject({ params: { personGeneration: allowed } })
      expect(() => target.prepareConfig({ params: { prompt, ...params, personGeneration: rejected }, media })).toThrow()
    }
    const incoming = paramsForMedia({ targetSlot: 'referenceImages' }, target, { durationSeconds: 4, personGeneration: 'allow_all' })
    expect(incoming).toEqual({ durationSeconds: 8 })
    expect(videoMediaRules({}, target.key, true).personGeneration).toBe('allow_adult')
  })

  it('keeps shared Gemini fields and resets incompatible count, size and ratio on switching to Imagen', () => {
    const imagen = GOOGLE_GENAI_MODEL_SPECS.find(model => model.displayName === 'Imagen 4')!
    const previous = { count: 10, aspectRatio: '21:9', imageSize: '4K', webSearch: true }
    expect(reconcileModelParams(previous, imagen.ui!, imagen.paramsSchema)).toEqual({
      count: 1, aspectRatio: '1:1', imageSize: '1K', personGeneration: 'allow_adult',
    })
    expect(reconcileModelParams({ ...previous, count: 3, aspectRatio: '9:16' }, imagen.ui!, imagen.paramsSchema))
      .toMatchObject({ count: 3, aspectRatio: '9:16' })
  })

  it('permits automatic size only for layer decomposition when reconciling and validating', () => {
    const { ui, paramsSchema } = volcengineSeedream55Spec
    const params = { size: 'auto', layerDecomposition: true }
    expect(validateModelParams(params, ui!, paramsSchema).valid).toBe(true)
    expect(validateModelParams({ size: 'auto' }, ui!, paramsSchema).valid).toBe(false)
    expect(reconcileModelParams(params, ui!, paramsSchema).size).toBe('auto')
  })

  it('validates defaults and converts numeric select options for Seedance 2.0 mini, 2.5 and 2.5 Flash', () => {
    const specs = [
      volcengineSeedance20MiniSpec,
      volcengineSeedance25Spec,
      volcengineSeedance25FlashSpec,
    ]
    for (const spec of specs) {
      expect(spec.ui).toBeDefined()
      const ui = spec.ui!
      expect(validateModelParams({}, ui)).toEqual({ valid: true, missingKeys: [], invalidKeys: [] })
      expect(validateModelParams(ui.defaults, ui)).toEqual({ valid: true, missingKeys: [], invalidKeys: [] })
      expect(spec.paramsSchema.safeParse({ prompt: 'A red kite over the bay', ...ui.defaults }).success).toBe(true)

      expect(validateModelParams({ durationSeconds: '6' }, ui).invalidKeys).toContain('durationSeconds')

      const durationField = ui.fields.find(field => field.key === 'durationSeconds')
      expect(durationField).toBeDefined()
      const parsedSix = parseSelectOptionValue(durationField!, '6', ui.defaults)
      expect(parsedSix).toBe(6)
      expect(spec.paramsSchema.safeParse({ prompt: 'A red kite over the bay', ...ui.defaults, durationSeconds: parsedSix }).success).toBe(true)
    }
  })

  it('enforces integer min and step when switching from Seedance 2.0 mini to Veo 3.1', () => {
    expect(veo31Spec?.ui).toBeDefined()
    const veoSpec = veo31Spec!
    const veoUi = veoSpec.ui!
    const miniDefaults = volcengineSeedance20MiniSpec.ui!.defaults
    expect(miniDefaults.durationSeconds).toBe(5)

    // 5s violates Veo 3.1's min=4, step=2 constraint (valid values: 4, 6, 8).
    expect(validateModelParams({ durationSeconds: 5, resolution: '720p' }, veoUi)).toEqual({
      valid: false,
      missingKeys: [],
      invalidKeys: ['durationSeconds'],
    })
    expect(veoSpec.paramsSchema.safeParse({ prompt: 'A kite', durationSeconds: 5, resolution: '720p' }).success).toBe(false)

    // Switching from Seedance 2.0 mini default (5s) resets durationSeconds to Veo's default 8s.
    const fromDefault = reconcileModelParams(miniDefaults, veoUi)
    expect(fromDefault.durationSeconds).toBe(8)
    expect(validateModelParams(fromDefault, veoUi)).toEqual({ valid: true, missingKeys: [], invalidKeys: [] })
    expect(veoSpec.paramsSchema.safeParse({ prompt: 'A kite', ...fromDefault }).success).toBe(true)

    // Switching with 6s keeps 6s because (6 - 4) % 2 === 0 and 6 is within [4, 8].
    const fromSix = reconcileModelParams({ ...miniDefaults, durationSeconds: 6 }, veoUi)
    expect(fromSix.durationSeconds).toBe(6)
    expect(validateModelParams(fromSix, veoUi)).toEqual({ valid: true, missingKeys: [], invalidKeys: [] })
    expect(veoSpec.paramsSchema.safeParse({ prompt: 'A kite', ...fromSix }).success).toBe(true)
  })

  it('preserves ui.frame params across real Veo 3.1/Fast and Imagen 4 specs and deduplicates Seedance controls', () => {
    const veo31 = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.key === 'video/google/veo-3.1-generate-preview')
    const veo31Fast = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.key === 'video/google/veo-3.1-fast-generate-preview')
    const imagen4 = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.key === 'image/google/imagen-4.0-generate-001')
    expect(veo31?.ui).toBeDefined()
    expect(veo31Fast?.ui).toBeDefined()
    expect(imagen4?.ui).toBeDefined()
    expect(volcengineSeedance20MiniSpec.ui).toBeDefined()

    const veoInput = { aspectRatio: '9:16', resolution: '4k', durationSeconds: 8 }
    expect(veo31!.paramsSchema.safeParse({ prompt: 'Drone flyover', ...veoInput }).success).toBe(true)
    expect(veo31Fast!.paramsSchema.safeParse({ prompt: 'Drone flyover', ...veoInput }).success).toBe(true)

    const switched = reconcileModelParams(veoInput, veo31Fast!.ui!)
    expect(switched).toEqual(veoInput)
    expect(veo31Fast!.paramsSchema.safeParse({ prompt: 'Drone flyover', ...switched }).success).toBe(true)
    expect(validateModelParams(switched, veo31Fast!.ui!).valid).toBe(true)

    const seedanceFields = resolveEffectiveParamFields(volcengineSeedance20MiniSpec.ui!)
    expect(seedanceFields.filter(field => field.key === 'ratio')).toHaveLength(1)
    expect(seedanceFields.filter(field => field.key === 'resolution')).toHaveLength(1)

    const imagenInput = { aspectRatio: '16:9', imageSize: '2K', count: 2 }
    const collected = collectValidatedModelParams(imagenInput, imagen4!.ui!)
    expect(collected).toEqual(imagenInput)
    expect(imagen4!.paramsSchema.safeParse({ prompt: 'Portrait study', ...collected }).success).toBe(true)
  })
})

describe('Host CanvasImages dynamic params and flow orchestration', () => {
  it('forwards validated Seedream 5.5 parameters and the selected connection source', () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const taskId = newGenTaskId()
    const mediaId = newMediaObjectId()
    const createdInputs: GenTaskCreateInput[] = []
    const resolveSource = vi.fn<ConnectionsService['resolveSource']>(() => 'cloud')

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('connections', { resolveSource })
    ctx.provide('canvas', {
      get: (id: typeof canvasId) => ({ id, title: 'Main', createdAt: 0, updatedAt: 0 }),
      read: (id: typeof canvasId) => ({ id, seq: 1, nodes: [], edges: [] }),
      apply: () => ({ seq: 2, created: {} }),
    } as never)
    ctx.provide('generation', {
      models: {
        list: (kind?: string) => (kind === 'image' ? [volcengineSeedream55Spec] : []),
        get: (key: string) => {
          if (key === volcengineSeedream55Spec.key) return volcengineSeedream55Spec
          throw new Error(`Unexpected model: ${key}`)
        },
      },
    } as never)
    ctx.provide('genTasks', {
      create: vi.fn((input: GenTaskCreateInput): GenTask => {
        createdInputs.push(input)
        return {
          id: taskId,
          origin: input.origin,
          idempotencyKey: input.idempotencyKey,
          model: input.draft.model,
          draft: input.draft,
          config: {},
          source: input.source,
          status: 'succeeded',
          statusVersion: 1,
          attempt: 1,
          deadlineAt: 2_000,
          estimate: { currency: 'CNY', amount: 0.2, metrics: {} },
          createdAt: 1_000,
          updatedAt: 1_000,
          resources: [{ role: 'output', slot: 'default', mediaId, ordinal: 0 }],
        }
      }),
    } as never)
    ctx.provide('mediaStore', {
      get: () => ({ id: mediaId, mime: 'image/jpeg' }),
    } as never)

    const host = new CanvasImages(ctx)
    const result = host.run({
      canvasId,
      nodeId,
      key: 'idem-seedream-55',
      model: volcengineSeedream55Spec.key,
      prompt: 'Sunlit ceramic studio',
      size: '2K',
      params: {
        size: '2K',
        watermark: true,
        outputFormat: 'jpeg',
      },
    })

    expect(result).toEqual({ id: taskId, status: 'succeeded', mediaIds: [mediaId] })
    expect(createdInputs).toHaveLength(1)
    expect(resolveSource).toHaveBeenCalledExactlyOnceWith('image', volcengineSeedream55Spec.key)
    expect(createdInputs[0]?.source).toBe('cloud')
    expect(createdInputs[0]?.draft.model).toBe(volcengineSeedream55Spec.key)
    expect(createdInputs[0]?.draft.params).toMatchObject({
      prompt: 'Sunlit ceramic studio',
      size: '2K',
      watermark: true,
      outputFormat: 'jpeg',
    })

    // Invalid dynamic param values are rejected before reaching genTasks.create.
    expect(() => host.run({
      canvasId,
      nodeId,
      key: 'idem-seedream-invalid',
      model: volcengineSeedream55Spec.key,
      prompt: 'Sunlit ceramic studio',
      params: { outputFormat: 'gif' },
    })).toThrow(/Invalid|HUA_CANVAS_OP_INVALID|expected/i)
    expect(createdInputs).toHaveLength(1)
  })

  it('lists video models with connection status, persists updateNode, and invokes ctx.flows.run/cancel', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const appliedOps: Array<{ ops: readonly CanvasOp[]; origin: CanvasOrigin }> = []
    const events: FlowRunView[] = []
    const fakeFlows = createFakeFlows({
      emit(view) {
        events.push(view)
        ctx.emit('hua/canvas/run-state', view)
      },
    })
    const runSpy = vi.spyOn(fakeFlows, 'run')
    const cancelSpy = vi.spyOn(fakeFlows, 'cancel')

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('genTasks', {} as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('canvas', {
      get: (id: typeof canvasId) => ({ id, title: 'Main', createdAt: 0, updatedAt: 0 }),
      read: (id: typeof canvasId) => ({ id, seq: 1, nodes: [], edges: [] }),
      apply: (_id: typeof canvasId, ops: readonly CanvasOp[], origin: CanvasOrigin) => {
        appliedOps.push({ ops, origin })
        return { seq: 2, created: {} }
      },
    } as never)
    ctx.provide('generation', {
      models: {
        list: (kind?: string) => (kind === 'video' ? [volcengineSeedance20MiniSpec, volcengineSeedance25Spec] : []),
      },
    } as never)
    const selector = new ConnectionSelector()
    selector.register({
      id: newConnectionId(),
      kind: 'video',
      source: 'byok',
      upstream: 'volcengine',
      format: 'volcengine-ark',
      baseUrl: 'https://ark.example.test',
      models: [volcengineSeedance20MiniSpec.key],
      weight: 1,
      enabled: true,
      health: 'healthy',
      healthScore: 1,
    })
    ctx.provide('connections', {
      selector,
      sourceFor: () => 'byok',
      list: (kind?: Parameters<ConnectionSelector['list']>[0]) => selector.list(kind),
      select: (request: Parameters<ConnectionSelector['select']>[0]) => selector.select(request),
    })
    ctx.provide('flows', fakeFlows)

    const host = new CanvasImages(ctx)
    const models = host.generationModels()
    expect(models.map(item => ({ key: item.key, hasConnection: item.hasConnection }))).toEqual([
      { key: volcengineSeedance20MiniSpec.key, hasConnection: true },
      { key: volcengineSeedance25Spec.key, hasConnection: false },
    ])

    const frame = {
      id: newSlotItemId(), order: 0, required: true,
      source: { type: 'media_object' as const, mediaObjectId: newMediaObjectId() },
    }
    const seq = host.updateNode({
      mediaSlots: { firstFrame: [frame] },
      canvasId,
      nodeId,
      nodeType: 'video_generation',
      prompt: 'Updated prompt',
      params: { durationSeconds: 6 },
    })
    expect(seq).toBe(2)
    expect(appliedOps[0]?.ops).toMatchObject([{ op: 'update_node', patch: { mediaSlots: { firstFrame: [frame] } } }])
    expect(() => host.updateNode({
      canvasId, nodeId, nodeType: 'video_generation', mediaSlots: { lastFrame: [frame, { ...frame, id: newSlotItemId() }] },
    })).toThrow()
    expect(appliedOps).toHaveLength(1)
    expect(appliedOps[0]?.origin.author).toBe('person')

    const handle = host.runNode({ canvasId, nodeId })
    expect(runSpy).toHaveBeenCalledWith(canvasId, { nodeId }, expect.objectContaining({ author: 'person' }))
    await host.cancelRun({ runId: handle.id })
    expect(cancelSpy).toHaveBeenCalledWith(handle.id)
    expect(events.length).toBeGreaterThan(0)
  })

  it('quotes a first continuation run without generating media and requires outputs outside that plan', async () => {
    const ctx = new Context()
    const { database, cleanup } = openTestDatabase()
    onTestFinished(async () => { await ctx.fiber.dispose(); cleanup() })
    ctx.provide('huaDb', database)
    await ctx.plugin(canvasYjs)
    await ctx.plugin(connections)
    const generation = new HuaGenerationService()
    const spec = volcengineSeedance25Spec
    generation.models.register(spec)
    const quote = vi.fn(async () => ({
      amount: 24, currency: 'HUA_CREDIT', metrics: {},
      cloud: { expiresAt: Date.now() + 60_000, accountId: 'test', environment: 'test', priceVersion: '1' },
    }))
    generation.registerCloudQuoter(quote)
    ctx.provide('generation', generation)
    ctx.connections.setSourceFor('video', 'cloud')
    ctx.connections.registerCloudConnection({ kind: 'video', gatewayBaseUrl: 'https://gw.example.test', models: [spec.key] })

    const canvasId = ctx.canvas.create({ title: 'Continuation' }).id
    const a = newNodeId()
    const b = newNodeId()
    ctx.canvasYjs.transact(canvasId, { author: 'person', clientId: 'local' }, [a, b].map((id, index) => ({
      kind: 'write_node' as const,
      node: {
        id, createdBy: 'person' as const, frame: { position: { x: index * 360, y: 0 } },
        data: {
          nodeType: 'video_generation' as const, title: 'Shot', model: spec.key, prompt: 'Red kite',
          params: spec.ui?.defaults ?? {}, mediaSlots: {}, mediaView: { versions: [] },
        },
      },
    })))
    const host = new CanvasImages(ctx)
    host.connectEdge({ canvasId, edge: { kind: 'continuation', source: a, target: b } })
    const signal = new AbortController().signal
    await expect(host.quoteNode({ canvasId, nodeId: b }, signal)).rejects.toMatchObject({ code: 'HUA_FLOW_NO_OUTPUT' })
    const [first, second] = await Promise.all([
      host.quoteNode({ canvasId, nodeId: a }, signal),
      host.quoteNode({ canvasId, nodeId: b, predecessors: [a] }, signal),
    ])
    expect(first.amount + second.amount).toBe(48)
    expect(quote).toHaveBeenCalledTimes(2)
    expect(() => flows.resolveNodeTaskInput(ctx, ctx.canvas.read(canvasId), b)).toThrow(/HUA_FLOW_NO_OUTPUT/)
  })

  it.each([
    { kind: 'image', nodeType: 'image_generation', spec: volcengineSeedream55Spec },
    { kind: 'video', nodeType: 'video_generation', spec: volcengineSeedance25Spec },
  ] as const)('routes $kind node runs through the selected source', async ({ kind, nodeType, spec }) => {
    const ctx = new Context()
    const { database, cleanup } = openTestDatabase()
    onTestFinished(() => { cleanup() })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('huaDb', database)
    await ctx.plugin(canvasYjs)
    await ctx.plugin(connections)

    const canvasId = ctx.canvas.create({ title: 'Test' }).id
    const nodeId = newNodeId()
    ctx.canvasYjs.transact(canvasId, { author: 'person', clientId: 'local' }, [{
      kind: 'write_node',
      node: {
        id: nodeId, createdBy: 'person', frame: { position: { x: 0, y: 0 } },
        data: {
          nodeType, title: 'Shot', model: spec.key, prompt: 'A red kite over the bay',
          params: spec.ui?.defaults ?? {}, mediaSlots: {}, mediaView: { versions: [] },
        },
      },
    }])
    const quote = vi.fn(async () => ({ amount: 24, currency: 'HUA_CREDIT', metrics: {}, cloud: { expiresAt: 123, accountId: 'private' } }))
    ctx.provide('generation', {
      quote, validate: (draft: object) => ({ ...draft, kind }),
      spec: () => ({ kind, capabilities: spec.capabilities }),
      models: { list: (requested?: typeof kind) => requested === kind ? [spec] : [], get: () => spec },
    })
    const create = vi.fn((request: GenTaskCreateInput): GenTask => ({
      ...request, id: newGenTaskId(), model: spec.key, status: 'queued', statusVersion: 1, attempt: 0, config: {},
      createdAt: 0, updatedAt: 0, deadlineAt: 1, resources: [], estimate: { amount: 0, currency: 'USD', metrics: {} },
    }))
    ctx.provide('genTasks', { create, get: () => undefined })
    ctx.provide('mediaDerive', { derive: vi.fn() })
    ctx.provide('mediaStore', { importStream: vi.fn() })
    await ctx.plugin(flows)
    const host = new CanvasImages(ctx)

    const route = {
      kind, upstream: 'volcengine', format: 'volcengine-ark', baseUrl: 'https://provider.example.test',
      models: [spec.key], weight: 1, enabled: true, health: 'healthy', healthScore: 1,
    } as const
    ctx.connections.setSourceFor(kind, 'cloud')
    const removeCloud = ctx.connections.registerCloudConnection({
      kind, gatewayBaseUrl: 'https://gw.example.test', models: route.models,
    })
    expect(host.generationModels()).toMatchObject([{ key: spec.key, source: 'cloud', hasConnection: true }])
    const signal = new AbortController().signal
    await expect(host.quoteNode({ canvasId, nodeId }, signal)).resolves.toEqual({ amount: 24, expiresAt: 123 })
    expect(quote).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: spec.key, kind }), 'cloud', signal)
    expect(create).not.toHaveBeenCalled()
    ctx.connections.upsert({ ...route, id: newConnectionId(), source: 'byok', models: [...route.models] })
    await expect(host.estimateNode({ canvasId, nodeId }, new AbortController().signal))
      .resolves.toEqual({ amount: 24, currency: 'HUA_CREDIT' })
    expect(create).not.toHaveBeenCalled()
    const run = host.runNode({ canvasId, nodeId })
    expect(host.runNode({ canvasId, nodeId })).toEqual(run)
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      source: 'cloud', idempotencyKey: `${run.id}:${nodeId}`,
    }))
    expect(create.mock.calls[0]?.[0].draft.model).toBe(spec.key)

    removeCloud()
    expect(host.generationModels()).toMatchObject([{ key: spec.key, hasConnection: false }])
    expect(() => host.runNode({ canvasId, nodeId })).toThrow(expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }))
    expect(create).toHaveBeenCalledTimes(1)
    expect(ctx.flows.nodeState(canvasId, nodeId)?.runId).toBe(run.id)
    ctx.connections.setSourceFor(kind, 'byok')
    await expect(host.quoteNode({ canvasId, nodeId }, signal)).rejects.toMatchObject({ code: 'HUA_GEN_CONNECTION_MISSING' })
    expect(quote).toHaveBeenCalledTimes(2)
  })

  it('catches up a run settled before subscription and filters out superseded run updates', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const runA = newFlowRunId()
    const runB = newFlowRunId()
    const origin: CanvasOrigin = { author: 'person', clientId: 'local' }
    let latestState: NodeRunState | undefined

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('canvas', {
      read: () => ({ nodes: [{ id: nodeId, frame: {}, data: { nodeType: 'image_generation' } }] }),
    } as never)
    ctx.provide('generation', {} as never)
    ctx.provide('genTasks', {} as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('flows', {
      nodeState: (cid: typeof canvasId, nid: typeof nodeId) => (
        cid === canvasId && nid === nodeId ? latestState : undefined
      ),
    } as never)

    const host = new CanvasImages(ctx)
    const emitMember = (runId: typeof runA, status: NodeRunState['status'], isLatest: boolean) => {
      const member: NodeRunState = {
        runId,
        nodeId,
        status,
        createdAt: 1_000,
        updatedAt: 1_000,
      }
      if (isLatest) latestState = member
      const view: FlowRunView = {
        id: runId,
        canvasId,
        target: { nodeId },
        origin,
        status: status === 'queued' || status === 'skipped' ? 'running' : status,
        createdAt: 1_000,
        updatedAt: 1_000,
        nodes: [member],
      }
      ctx.emit('hua/canvas/run-state', view)
    }

    // A recovered task finishes between the initial RPC and the stream opening.
    const recovered = newFlowRunId()
    emitMember(recovered, 'running', true)
    expect(host.nodeRunStates({ canvasId })).toMatchObject([{ runId: recovered, status: 'running' }])
    emitMember(recovered, 'succeeded', true)

    const controller = new AbortController()
    const stream = host.followRuns({ canvasId }, controller.signal)
    const received: Array<{ runId: string; status: string }> = []
    const reader = (async () => {
      for await (const item of stream) {
        received.push({ runId: item.runId, status: item.status })
        if (item.runId === runB && item.status === 'succeeded') controller.abort()
      }
    })()
    await Promise.resolve()
    emitMember(runA, 'queued', true)
    emitMember(runB, 'running', true)
    // Stale completion of runA while flows.nodeState still points to runB must be dropped.
    emitMember(runA, 'succeeded', false)
    emitMember(runB, 'succeeded', true)

    await reader
    expect(received).toEqual([
      { runId: recovered, status: 'succeeded' },
      { runId: runA, status: 'queued' },
      { runId: runB, status: 'running' },
      { runId: runB, status: 'succeeded' },
    ])
  })

  it('preserves skipped status and projects fine-grained submitting/downloading stages from genTasks without polling', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const nodeA = newNodeId()
    const nodeB = newNodeId()
    const runId = newFlowRunId()
    const taskId = newGenTaskId()
    const origin: CanvasOrigin = { author: 'person', clientId: 'local' }

    const taskMap = new Map<typeof taskId, GenTask>()
    const makeTask = (status: GenTask['status'], updatedAt: number): GenTask => ({
      id: taskId,
      origin: { kind: 'canvas_node', canvasId, nodeId: nodeA, initiator: { author: 'person' } },
      idempotencyKey: `${runId}:${nodeA}`,
      model: volcengineSeedance20MiniSpec.key,
      draft: { model: volcengineSeedance20MiniSpec.key, params: { prompt: 'A red kite' } },
      config: {},
      source: 'byok',
      status,
      statusVersion: 1,
      attempt: 1,
      deadlineAt: 10_000,
      estimate: { currency: 'CNY', amount: 0.1, metrics: {} },
      createdAt: 1_000,
      updatedAt,
      resources: [],
    })
    taskMap.set(taskId, makeTask('submitting', 1_100))

    const memberStates = new Map<string, NodeRunState>([
      [nodeA, { runId, nodeId: nodeA, status: 'running', genTaskId: taskId, createdAt: 1_000, updatedAt: 1_000 }],
      [nodeB, {
        runId,
        nodeId: nodeB,
        status: 'skipped',
        errorCode: 'HUA_FLOW_UPSTREAM_FAILED',
        createdAt: 1_000,
        updatedAt: 1_050,
      }],
    ])

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('generation', {} as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('canvas', {
      read: () => ({
        id: canvasId,
        seq: 1,
        nodes: [
          {
            id: nodeA,
            frame: { position: { x: 0, y: 0 } },
            data: { nodeType: 'image_generation', title: 'A', prompt: '', model: '', params: {}, mediaView: { versions: [] } },
          },
          {
            id: nodeB,
            frame: { position: { x: 100, y: 0 } },
            data: { nodeType: 'image_generation', title: 'B', prompt: '', model: '', params: {}, mediaView: { versions: [] } },
          },
        ],
        edges: [],
      }),
    } as never)
    ctx.provide('genTasks', {
      get: (id: typeof taskId) => taskMap.get(id),
    } as never)
    ctx.provide('flows', {
      nodeState: (cid: typeof canvasId, nid: string) => (cid === canvasId ? memberStates.get(nid) : undefined),
    } as never)

    const host = new CanvasImages(ctx)

    // Snapshot preserves skipped and enriches running -> submitting from genTasks.
    expect(host.nodeRunStates({ canvasId })).toEqual([
      { nodeId: nodeA, runId, byok: true, submission: submittedVideo, status: 'submitting', createdAt: 1_000, updatedAt: 1_100 },
      {
        nodeId: nodeB,
        runId,
        status: 'skipped',
        errorCode: 'HUA_FLOW_UPSTREAM_FAILED',
        createdAt: 1_000,
        updatedAt: 1_050,
      },
    ])

    // Live stream forwards downloading from hua/task/updated and skipped/failed from hua/canvas/run-state,
    // while holding settled task updates until hua/canvas/run-state commits.
    const controller = new AbortController()
    const stream = host.followRuns({ canvasId }, controller.signal)
    const received: Array<{ nodeId: string; status: string; errorCode?: string }> = []
    const reader = (async () => {
      for await (const item of stream) {
        received.push({
          nodeId: item.nodeId,
          status: item.status,
          ...(item.errorCode !== undefined ? { errorCode: item.errorCode } : {}),
        })
        if (received.length >= 5) controller.abort()
      }
    })()

    await Promise.resolve()
    const downloadingTask = makeTask('downloading', 1_200)
    taskMap.set(taskId, downloadingTask)
    ctx.emit('hua/task/updated', downloadingTask, 'running')

    // Settled task update must not leak before hua/canvas/run-state commits.
    const failedTask = makeTask('failed', 1_300)
    taskMap.set(taskId, failedTask)
    ctx.emit('hua/task/updated', failedTask, 'downloading')

    const failedMember: NodeRunState = {
      runId,
      nodeId: nodeA,
      status: 'failed',
      genTaskId: taskId,
      errorCode: 'HUA_FLOW_TASK_FAILED',
      createdAt: 1_000,
      updatedAt: 1_400,
    }
    const skippedMember: NodeRunState = {
      runId,
      nodeId: nodeB,
      status: 'skipped',
      errorCode: 'HUA_FLOW_UPSTREAM_FAILED',
      createdAt: 1_000,
      updatedAt: 1_400,
    }
    memberStates.set(nodeA, failedMember)
    memberStates.set(nodeB, skippedMember)
    ctx.emit('hua/canvas/run-state', {
      id: runId,
      canvasId,
      target: { nodeId: nodeA },
      origin,
      status: 'failed',
      createdAt: 1_000,
      updatedAt: 1_400,
      nodes: [failedMember, skippedMember],
    })

    await reader
    expect(received).toEqual([
      { nodeId: nodeA, status: 'submitting' },
      { nodeId: nodeB, status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' },
      { nodeId: nodeA, status: 'downloading' },
      { nodeId: nodeA, status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED' },
      { nodeId: nodeB, status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' },
    ])
  })

  it('preserves specific TSK error codes under HUA_FLOW_TASK_FAILED while keeping independent FLW errors in snapshots and live streams', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const nodeDownload = newNodeId()
    const nodeExpired = newNodeId()
    const nodeTimeout = newNodeId()
    const nodeStorage = newNodeId()
    const runId = newFlowRunId()
    const origin: CanvasOrigin = { author: 'person', clientId: 'person-1' }

    const taskDownloadId = newGenTaskId()
    const taskExpiredId = newGenTaskId()
    const taskTimeoutId = newGenTaskId()
    const taskStorageId = newGenTaskId()

    const makeTask = (
      id: ReturnType<typeof newGenTaskId>,
      nodeId: ReturnType<typeof newNodeId>,
      status: GenTask['status'],
      errorCode: string | undefined,
      updatedAt: number,
    ): GenTask => ({
      id,
      origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
      idempotencyKey: `${runId}:${nodeId}`,
      model: volcengineSeedance20MiniSpec.key,
      draft: { model: volcengineSeedance20MiniSpec.key, params: { prompt: 'A red kite' } },
      config: { prompt: 'A red kite' },
      source: 'byok',
      status,
      statusVersion: 2,
      attempt: 1,
      ...(errorCode !== undefined ? { errorCode } : {}),
      deadlineAt: updatedAt + 60_000,
      estimate: { currency: 'USD', amount: 0, metrics: {} },
      createdAt: 1_000,
      updatedAt,
      resources: [],
    })

    const taskMap = new Map<string, GenTask>([
      [taskDownloadId, makeTask(taskDownloadId, nodeDownload, 'failed', 'HUA_TASK_DOWNLOAD_FAILED', 1_100)],
      [taskExpiredId, makeTask(taskExpiredId, nodeExpired, 'failed', 'HUA_TASK_RESULT_EXPIRED', 1_200)],
      [taskTimeoutId, makeTask(taskTimeoutId, nodeTimeout, 'failed', 'HUA_TASK_DEADLINE_EXCEEDED', 1_300)],
      [taskStorageId, makeTask(taskStorageId, nodeStorage, 'succeeded', undefined, 1_400)],
    ])

    const members: NodeRunState[] = [
      {
        runId,
        nodeId: nodeDownload,
        status: 'failed',
        genTaskId: taskDownloadId,
        errorCode: 'HUA_FLOW_TASK_FAILED',
        createdAt: 1_000,
        updatedAt: 1_150,
      },
      {
        runId,
        nodeId: nodeExpired,
        status: 'failed',
        genTaskId: taskExpiredId,
        errorCode: 'HUA_FLOW_TASK_FAILED',
        createdAt: 1_000,
        updatedAt: 1_250,
      },
      {
        runId,
        nodeId: nodeTimeout,
        status: 'failed',
        genTaskId: taskTimeoutId,
        errorCode: 'HUA_FLOW_TASK_FAILED',
        createdAt: 1_000,
        updatedAt: 1_350,
      },
      {
        runId,
        nodeId: nodeStorage,
        status: 'failed',
        genTaskId: taskStorageId,
        errorCode: 'HUA_FLOW_STORAGE_FAILED',
        createdAt: 1_000,
        updatedAt: 1_450,
      },
    ]
    const memberByNode = new Map(members.map(item => [item.nodeId, item]))

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('generation', { models: { list: () => [], get: () => volcengineSeedance20MiniSpec } } as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('canvas', {
      get: () => ({ id: canvasId }),
      read: () => ({
        id: canvasId,
        nodes: members.map(item => ({
          id: item.nodeId,
          frame: { position: { x: 0, y: 0 } },
          data: { nodeType: 'video_generation', title: '', prompt: '', model: '', params: {}, mediaView: { versions: [] } },
        })),
        edges: [],
      }),
    } as never)
    ctx.provide('genTasks', {
      get: (id: string) => taskMap.get(id),
    } as never)
    ctx.provide('flows', {
      nodeState: (_cid: unknown, nodeId: ReturnType<typeof newNodeId>) => memberByNode.get(nodeId),
    } as never)

    const host = new CanvasImages(ctx)

    // Snapshot projection preserves specific TSK error codes under HUA_FLOW_TASK_FAILED
    // while keeping independent FLW errors such as HUA_FLOW_STORAGE_FAILED.
    expect(host.nodeRunStates({ canvasId })).toEqual([
      { nodeId: nodeDownload, runId, byok: true, submission: submittedVideo, status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED', createdAt: 1_000, updatedAt: 1_150 },
      { nodeId: nodeExpired, runId, byok: true, submission: submittedVideo, status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED', createdAt: 1_000, updatedAt: 1_250 },
      { nodeId: nodeTimeout, runId, byok: true, submission: submittedVideo, status: 'failed', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED', createdAt: 1_000, updatedAt: 1_350 },
      { nodeId: nodeStorage, runId, byok: true, submission: submittedVideo, status: 'failed', errorCode: 'HUA_FLOW_STORAGE_FAILED', createdAt: 1_000, updatedAt: 1_450 },
    ])

    // Live stream projection matches the snapshot for all FLW + TSK combinations.
    const controller = new AbortController()
    const stream = host.followRuns({ canvasId }, controller.signal)
    const streamed: Array<{ nodeId: string; status: string; errorCode?: string }> = []
    const reader = (async () => {
      for await (const item of stream) {
        streamed.push({
          nodeId: item.nodeId,
          status: item.status,
          ...(item.errorCode !== undefined ? { errorCode: item.errorCode } : {}),
        })
        if (streamed.length >= 8) controller.abort()
      }
    })()

    await Promise.resolve()
    ctx.emit('hua/canvas/run-state', {
      id: runId,
      canvasId,
      target: { nodeId: nodeDownload },
      origin,
      status: 'failed',
      createdAt: 1_000,
      updatedAt: 1_450,
      nodes: members,
    })

    await reader
    const expected = [
      { nodeId: nodeDownload, status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED' },
      { nodeId: nodeExpired, status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED' },
      { nodeId: nodeTimeout, status: 'failed', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' },
      { nodeId: nodeStorage, status: 'failed', errorCode: 'HUA_FLOW_STORAGE_FAILED' },
    ]
    expect(streamed).toEqual([...expected, ...expected])
  })

  it('resumes download via genTasks.retry without re-billing generation, delivers recovered output to node, and rejects unrecoverable retries', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const runId = newFlowRunId()
    const taskId = newGenTaskId()
    const outputMediaId = newMediaObjectId()

    let nodeData: {
      nodeType: 'image_generation'
      title: string
      prompt: string
      model: typeof volcengineSeedream55Spec.key
      params: Record<string, unknown>
      mediaSlots: Record<string, unknown>
      mediaView: { versions: Array<{ taskId: ReturnType<typeof newGenTaskId>; mediaIds: Array<ReturnType<typeof newMediaObjectId>> }> }
    } = {
      nodeType: 'image_generation',
      title: 'Frame 1',
      prompt: 'A red kite',
      model: volcengineSeedream55Spec.key,
      params: {},
      mediaSlots: {},
      mediaView: { versions: [] },
    }

    let currentTask: GenTask = {
      id: taskId,
      origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
      idempotencyKey: `${runId}:${nodeId}`,
      model: volcengineSeedream55Spec.key,
      draft: { model: volcengineSeedream55Spec.key, params: { prompt: 'A red kite' } },
      config: { prompt: 'A red kite' },
      source: 'byok',
      status: 'failed',
      statusVersion: 3,
      attempt: 1,
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
      deadlineAt: 60_000,
      estimate: { currency: 'USD', amount: 0.04, metrics: {} },
      createdAt: 1_000,
      updatedAt: 1_200,
      resources: [],
    }

    let memberState: NodeRunState = {
      runId,
      nodeId,
      status: 'failed',
      genTaskId: taskId,
      errorCode: 'HUA_FLOW_TASK_FAILED',
      createdAt: 1_000,
      updatedAt: 1_250,
    }

    // Track generation submissions separately from download retries; initial failed task was submit #1.
    let generationSubmitCount = 1
    const flowRunSpy = vi.fn(() => {
      generationSubmitCount += 1
      return { id: newFlowRunId(), createdAt: 2_000 }
    })
    const retryTaskSpy = vi.fn((id: ReturnType<typeof newGenTaskId>) => {
      if (id !== taskId) throw new GenTaskError('HUA_TASK_NOT_FOUND')
      const { errorCode: _clearedErrorCode, ...withoutError } = currentTask
      currentTask = {
        ...withoutError,
        status: 'downloading',
        statusVersion: currentTask.statusVersion + 1,
        updatedAt: 2_000,
      }
      ctx.emit('hua/task/updated', currentTask, 'failed')
      return currentTask
    })
    const transactSpy = vi.fn((_cid: unknown, _origin: unknown, ops: ReadonlyArray<{ kind: string; node?: { data: typeof nodeData } }>) => {
      for (const op of ops) {
        if (op.kind === 'write_node' && op.node) {
          nodeData = op.node.data
        }
      }
    })

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('generation', { models: { list: () => [], get: () => volcengineSeedream55Spec } } as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('canvas', {
      get: () => ({ id: canvasId }),
      read: () => ({
        id: canvasId,
        nodes: [{ id: nodeId, frame: { position: { x: 0, y: 0 } }, data: nodeData }],
        edges: [],
      }),
    } as never)
    ctx.provide('canvasYjs', {
      transact: transactSpy,
    } as never)
    ctx.provide('genTasks', {
      get: (id: string) => (id === taskId ? currentTask : undefined),
      retry: retryTaskSpy,
      cancel: vi.fn(),
    } as never)
    ctx.provide('flows', {
      run: flowRunSpy,
      nodeState: (_cid: unknown, nid: unknown) => (nid === nodeId ? memberState : undefined),
    } as never)

    const host = new CanvasImages(ctx)

    // Initial snapshot surfaces HUA_TASK_DOWNLOAD_FAILED instead of generic HUA_FLOW_TASK_FAILED.
    expect(host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, submission: submittedImage, status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED', createdAt: 1_000, updatedAt: 1_250 },
    ])

    // Reject stale runId without retrying or re-submitting.
    expect(() => host.retryDownload({ canvasId, nodeId, runId: newFlowRunId() })).toThrow(/HUA_TASK_STATE_CONFLICT/)
    expect(retryTaskSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)

    const controller = new AbortController()
    const stream = host.followRuns({ canvasId }, controller.signal)
    const received: Array<{ status: string; errorCode?: string; updatedAt?: number }> = []
    const reader = (async () => {
      for await (const item of stream) {
        received.push({
          status: item.status,
          ...(item.errorCode !== undefined ? { errorCode: item.errorCode } : {}),
          ...(item.updatedAt !== undefined ? { updatedAt: item.updatedAt } : {}),
        })
        if (item.status === 'succeeded') controller.abort()
      }
    })()

    await Promise.resolve()
    const handle = host.retryDownload({ canvasId, nodeId, runId })
    expect(handle).toEqual({ id: runId, createdAt: 1_000 })
    expect(retryTaskSpy).toHaveBeenCalledWith(taskId, { downloadOnly: true })
    expect(flowRunSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)

    // During download recovery, snapshot reports downloading without errorCode.
    expect(host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, submission: submittedImage, status: 'downloading', createdAt: 1_000, updatedAt: 2_000 },
    ])

    // Download completes and settles task -> CanvasImages appends output to node and emits succeeded.
    currentTask = {
      ...currentTask,
      status: 'succeeded',
      statusVersion: currentTask.statusVersion + 1,
      updatedAt: 2_500,
      resources: [{ role: 'output', slot: 'default', mediaId: outputMediaId, ordinal: 0 }],
    }
    ctx.emit('hua/task/settled', currentTask)

    await reader
    expect(received).toEqual([
      { status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED', updatedAt: 1_250 },
      { status: 'downloading', updatedAt: 2_000 },
      { status: 'succeeded', updatedAt: 2_500 },
    ])
    expect(transactSpy).toHaveBeenCalledTimes(1)
    expect(nodeData.mediaView.versions).toEqual([{ taskId, mediaIds: [outputMediaId] }])
    expect(host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, status: 'succeeded', createdAt: 1_000, updatedAt: 2_500 },
    ])
    expect(generationSubmitCount).toBe(1)

    // Unrecoverable cases: expired result and missing provider payload reject loudly without re-submitting.
    currentTask = {
      ...currentTask,
      status: 'failed',
      errorCode: 'HUA_TASK_RESULT_EXPIRED',
      updatedAt: 3_000,
    }
    expect(() => host.retryDownload({ canvasId, nodeId, runId })).toThrow(/HUA_TASK_RESULT_EXPIRED/)
    expect(generationSubmitCount).toBe(1)

    currentTask = {
      ...currentTask,
      status: 'failed',
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
      updatedAt: 3_100,
    }
    retryTaskSpy.mockImplementationOnce(() => {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    })
    expect(() => host.retryDownload({ canvasId, nodeId, runId })).toThrow(/HUA_TASK_STATE_CONFLICT/)
    expect(generationSubmitCount).toBe(1)

    // Independent FLW storage error is not treated as download recovery.
    memberState = {
      ...memberState,
      errorCode: 'HUA_FLOW_STORAGE_FAILED',
    }
    expect(() => host.retryDownload({ canvasId, nodeId, runId })).toThrow(/HUA_TASK_STATE_CONFLICT/)
    expect(generationSubmitCount).toBe(1)
  })

  it('reconciles missing node output across Host rebuilds without reporting false success or re-billing', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const runId = newFlowRunId()
    const taskId = newGenTaskId()
    const outputMediaId = newMediaObjectId()
    let generationSubmitCount = 1

    let nodeData: {
      nodeType: 'image_generation'
      title: string
      prompt: string
      model: typeof volcengineSeedream55Spec.key
      params: Record<string, unknown>
      mediaSlots: Record<string, unknown>
      mediaView: { versions: Array<{ taskId: ReturnType<typeof newGenTaskId>; mediaIds: Array<ReturnType<typeof newMediaObjectId>> }> }
    } = {
      nodeType: 'image_generation',
      title: 'Frame 1',
      prompt: 'A red kite',
      model: volcengineSeedream55Spec.key,
      params: {},
      mediaSlots: {},
      mediaView: { versions: [] },
    }

    let currentTask: GenTask = {
      id: taskId,
      origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
      idempotencyKey: `${runId}:${nodeId}`,
      model: volcengineSeedream55Spec.key,
      draft: { model: volcengineSeedream55Spec.key, params: { prompt: 'A red kite' } },
      config: { prompt: 'A red kite' },
      source: 'byok',
      status: 'failed',
      statusVersion: 3,
      attempt: 1,
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
      deadlineAt: 60_000,
      estimate: { currency: 'USD', amount: 0.04, metrics: {} },
      createdAt: 1_000,
      updatedAt: 1_200,
      resources: [],
    }

    const memberState: NodeRunState = {
      runId,
      nodeId,
      status: 'failed',
      genTaskId: taskId,
      errorCode: 'HUA_FLOW_TASK_FAILED',
      createdAt: 1_000,
      updatedAt: 1_250,
    }

    let failWrite = true
    const transactSpy = vi.fn((_cid: unknown, _origin: unknown, ops: ReadonlyArray<{ kind: string; node?: { data: typeof nodeData } }>) => {
      if (failWrite) throw new Error('disk full')
      for (const op of ops) {
        if (op.kind === 'write_node' && op.node) nodeData = op.node.data
      }
    })
    const flowRunSpy = vi.fn(() => {
      generationSubmitCount += 1
      return { id: newFlowRunId(), createdAt: 9_000 }
    })

    const createHost = () => {
      const ctx = new Context()
      ctx.provide('remoteAccess', {} as never)
      ctx.provide('typert', {} as never)
      ctx.provide('typertGateway', {} as never)
      ctx.provide('generation', { models: { list: () => [], get: () => volcengineSeedream55Spec } } as never)
      ctx.provide('mediaStore', {} as never)
      ctx.provide('canvas', {
        get: () => ({ id: canvasId }),
        read: () => ({ id: canvasId, nodes: [{ id: nodeId, frame: { position: { x: 0, y: 0 } }, data: nodeData }], edges: [] }),
      } as never)
      ctx.provide('canvasYjs', { transact: transactSpy } as never)
      ctx.provide('genTasks', {
        get: (id: string) => (id === taskId ? currentTask : undefined),
        retry: (id: ReturnType<typeof newGenTaskId>) => {
          if (id !== taskId) throw new GenTaskError('HUA_TASK_NOT_FOUND')
          const { errorCode: _cleared, ...rest } = currentTask
          currentTask = { ...rest, status: 'downloading', statusVersion: currentTask.statusVersion + 1, updatedAt: 2_000 }
          ctx.emit('hua/task/updated', currentTask, 'failed')
          return currentTask
        },
        cancel: vi.fn(),
      } as never)
      ctx.provide('flows', {
        run: flowRunSpy,
        nodeState: (_cid: unknown, nid: unknown) => (nid === nodeId ? memberState : undefined),
      } as never)
      return { ctx, host: new CanvasImages(ctx) }
    }

    // Host 1: download succeeds, but writing the result into Y.Doc throws.
    const first = createHost()
    first.host.retryDownload({ canvasId, nodeId, runId })
    currentTask = {
      ...currentTask,
      status: 'succeeded',
      statusVersion: currentTask.statusVersion + 1,
      updatedAt: 2_500,
      resources: [{ role: 'output', slot: 'default', mediaId: outputMediaId, ordinal: 0 }],
    }
    first.ctx.emit('hua/task/settled', currentTask)

    expect(first.host.nodeRunStates({ canvasId })).toEqual([
      {
        nodeId,
        runId,
        byok: true, submission: submittedImage,
        status: 'failed',
        errorCode: 'HUA_FLOW_STORAGE_FAILED',
        error: 'disk full',
        createdAt: 1_000,
        updatedAt: 2_500,
      },
    ])
    expect(nodeData.mediaView.versions).toEqual([])
    await first.ctx.fiber.dispose()

    // Host 2: rebuilt with the same persisted state while storage still fails; must NOT report succeeded.
    const second = createHost()
    expect(second.host.nodeRunStates({ canvasId })).toEqual([
      {
        nodeId,
        runId,
        byok: true, submission: submittedImage,
        status: 'failed',
        errorCode: 'HUA_FLOW_STORAGE_FAILED',
        error: 'disk full',
        createdAt: 1_000,
        updatedAt: 2_500,
      },
    ])
    expect(nodeData.mediaView.versions).toEqual([])
    await second.ctx.fiber.dispose()

    // Host 3: rebuilt once storage recovers; idempotently writes the missing output and reports succeeded.
    failWrite = false
    transactSpy.mockClear()
    const third = createHost()
    onTestFinished(async () => { await third.ctx.fiber.dispose() })
    expect(third.host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, status: 'succeeded', createdAt: 1_000, updatedAt: 2_500 },
    ])
    expect(nodeData.mediaView.versions).toEqual([{ taskId, mediaIds: [outputMediaId] }])
    expect(transactSpy).toHaveBeenCalledTimes(1)

    // Subsequent reconnect snapshot reads keep succeeded and do not rewrite Y.Doc.
    expect(third.host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, status: 'succeeded', createdAt: 1_000, updatedAt: 2_500 },
    ])
    expect(transactSpy).toHaveBeenCalledTimes(1)
    expect(flowRunSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)
  })

  it('reconciles storage-failed output on the same Host via reconnect and retrySave without re-billing', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const runId = newFlowRunId()
    const taskId = newGenTaskId()
    const outputMediaId = newMediaObjectId()
    let generationSubmitCount = 1

    let nodeData: {
      nodeType: 'image_generation'
      title: string
      prompt: string
      model: typeof volcengineSeedream55Spec.key
      params: Record<string, unknown>
      mediaSlots: Record<string, unknown>
      mediaView: { versions: Array<{ taskId: ReturnType<typeof newGenTaskId>; mediaIds: Array<ReturnType<typeof newMediaObjectId>> }> }
    } = {
      nodeType: 'image_generation',
      title: 'Frame 1',
      prompt: 'A red kite',
      model: volcengineSeedream55Spec.key,
      params: {},
      mediaSlots: {},
      mediaView: { versions: [] },
    }

    let currentTask: GenTask = {
      id: taskId,
      origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
      idempotencyKey: `${runId}:${nodeId}`,
      model: volcengineSeedream55Spec.key,
      draft: { model: volcengineSeedream55Spec.key, params: { prompt: 'A red kite' } },
      config: { prompt: 'A red kite' },
      source: 'byok',
      status: 'failed',
      statusVersion: 3,
      attempt: 1,
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
      deadlineAt: 60_000,
      estimate: { currency: 'USD', amount: 0.04, metrics: {} },
      createdAt: 1_000,
      updatedAt: 1_200,
      resources: [],
    }

    let memberState: NodeRunState = {
      runId,
      nodeId,
      status: 'failed',
      genTaskId: taskId,
      errorCode: 'HUA_FLOW_TASK_FAILED',
      createdAt: 1_000,
      updatedAt: 1_250,
    }

    let failWrite = true
    const transactSpy = vi.fn((_cid: unknown, _origin: unknown, ops: ReadonlyArray<{ kind: string; node?: { data: typeof nodeData } }>) => {
      if (failWrite) throw new Error('disk full')
      for (const op of ops) {
        if (op.kind === 'write_node' && op.node) nodeData = op.node.data
      }
    })
    const flowRunSpy = vi.fn(() => {
      generationSubmitCount += 1
      return { id: newFlowRunId(), createdAt: 9_000 }
    })

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('generation', { models: { list: () => [], get: () => volcengineSeedream55Spec } } as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('canvas', {
      get: () => ({ id: canvasId }),
      read: () => ({ id: canvasId, nodes: [{ id: nodeId, frame: { position: { x: 0, y: 0 } }, data: nodeData }], edges: [] }),
    } as never)
    ctx.provide('canvasYjs', { transact: transactSpy } as never)
    ctx.provide('genTasks', {
      get: (id: string) => (id === taskId ? currentTask : undefined),
      retry: (id: ReturnType<typeof newGenTaskId>) => {
        if (id !== taskId) throw new GenTaskError('HUA_TASK_NOT_FOUND')
        const { errorCode: _cleared, ...rest } = currentTask
        currentTask = { ...rest, status: 'downloading', statusVersion: currentTask.statusVersion + 1, updatedAt: 2_000 }
        ctx.emit('hua/task/updated', currentTask, 'failed')
        return currentTask
      },
      cancel: vi.fn(),
    } as never)
    ctx.provide('flows', {
      run: flowRunSpy,
      nodeState: (_cid: unknown, nid: unknown) => (nid === nodeId ? memberState : undefined),
    } as never)

    const host = new CanvasImages(ctx)

    // Path A: Download recovery succeeds, initial Y.Doc write fails on the same Host.
    host.retryDownload({ canvasId, nodeId, runId })
    currentTask = {
      ...currentTask,
      status: 'succeeded',
      statusVersion: currentTask.statusVersion + 1,
      updatedAt: 2_500,
      resources: [{ role: 'output', slot: 'default', mediaId: outputMediaId, ordinal: 0 }],
    }
    ctx.emit('hua/task/settled', currentTask)
    expect(transactSpy).toHaveBeenCalledTimes(1)
    expect(nodeData.mediaView.versions).toEqual([])

    // While storage is still full, retrySave fails clearly without re-submitting generation.
    expect(() => host.retrySave({ canvasId, nodeId, runId })).toThrow(/HUA_FLOW_STORAGE_FAILED/)
    expect(transactSpy).toHaveBeenCalledTimes(2)
    expect(nodeData.mediaView.versions).toEqual([])
    expect(flowRunSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)

    // Storage recovers -> same Host reconnect snapshot idempotently backfills missing output.
    failWrite = false
    expect(host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, status: 'succeeded', createdAt: 1_000, updatedAt: 2_500 },
    ])
    expect(nodeData.mediaView.versions).toEqual([{ taskId, mediaIds: [outputMediaId] }])
    expect(transactSpy).toHaveBeenCalledTimes(3)

    // Second reconnect on the same Host does not duplicate versions or rewrite Y.Doc.
    expect(host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, status: 'succeeded', createdAt: 1_000, updatedAt: 2_500 },
    ])
    expect(nodeData.mediaView.versions).toHaveLength(1)
    expect(transactSpy).toHaveBeenCalledTimes(3)
    expect(flowRunSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)

    // Path B: Direct retrySave on a fresh storage failure (including FLW-originated HUA_FLOW_STORAGE_FAILED)
    // writes once and broadcasts succeeded to followRuns without re-billing generation.
    nodeData = { ...nodeData, mediaView: { versions: [] } }
    memberState = {
      ...memberState,
      errorCode: 'HUA_FLOW_STORAGE_FAILED',
    }
    failWrite = true
    transactSpy.mockClear()

    expect(() => host.retrySave({ canvasId, nodeId, runId })).toThrow(/HUA_FLOW_STORAGE_FAILED/)
    expect(transactSpy).toHaveBeenCalledTimes(1)
    expect(nodeData.mediaView.versions).toEqual([])
    expect(generationSubmitCount).toBe(1)

    const controller = new AbortController()
    const streamed: Array<{ status: string; errorCode?: string }> = []
    const reader = (async () => {
      for await (const item of host.followRuns({ canvasId }, controller.signal)) {
        streamed.push({
          status: item.status,
          ...(item.errorCode !== undefined ? { errorCode: item.errorCode } : {}),
        })
        if (item.status === 'succeeded') controller.abort()
      }
    })()

    await Promise.resolve()
    failWrite = false
    expect(host.retrySave({ canvasId, nodeId, runId })).toEqual({
      nodeId,
      runId,
      byok: true,
      status: 'succeeded',
      createdAt: 1_000,
      updatedAt: 2_500,
    })
    await reader
    expect(streamed).toEqual([{ status: 'failed', errorCode: 'HUA_FLOW_STORAGE_FAILED' }, { status: 'succeeded' }])
    expect(nodeData.mediaView.versions).toEqual([{ taskId, mediaIds: [outputMediaId] }])
    expect(transactSpy).toHaveBeenCalledTimes(2)
    expect(host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, status: 'succeeded', createdAt: 1_000, updatedAt: 2_500 },
    ])
    expect(transactSpy).toHaveBeenCalledTimes(2)
    expect(flowRunSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)
  })

  it('restores download-recovery tracking after Host rebuild so expired failures and cancellations stream to followRuns', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const runId = newFlowRunId()
    const taskId = newGenTaskId()
    const origin: CanvasOrigin = { author: 'person', clientId: 'person-1' }
    let generationSubmitCount = 1

    const makeTask = (status: GenTask['status'], updatedAt: number, errorCode?: string): GenTask => ({
      id: taskId,
      origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
      idempotencyKey: `${runId}:${nodeId}`,
      model: volcengineSeedream55Spec.key,
      draft: { model: volcengineSeedream55Spec.key, params: { prompt: 'A red kite' } },
      config: { prompt: 'A red kite' },
      source: 'byok',
      status,
      statusVersion: 4,
      attempt: 1,
      ...(errorCode !== undefined ? { errorCode } : {}),
      deadlineAt: 60_000,
      estimate: { currency: 'USD', amount: 0.04, metrics: {} },
      createdAt: 1_000,
      updatedAt,
      resources: [],
    })

    let currentTask = makeTask('downloading', 2_000)
    const memberState: NodeRunState = {
      runId,
      nodeId,
      status: 'failed',
      genTaskId: taskId,
      errorCode: 'HUA_FLOW_TASK_FAILED',
      createdAt: 1_000,
      updatedAt: 1_250,
    }
    const cancelTaskSpy = vi.fn(async () => undefined)
    const cancelFlowSpy = vi.fn(async () => undefined)
    const flowRunSpy = vi.fn(() => {
      generationSubmitCount += 1
      return { id: newFlowRunId(), createdAt: 9_000 }
    })

    const createHost = () => {
      const ctx = new Context()
      ctx.provide('remoteAccess', {} as never)
      ctx.provide('typert', {} as never)
      ctx.provide('typertGateway', {} as never)
      ctx.provide('generation', { models: { list: () => [], get: () => volcengineSeedream55Spec } } as never)
      ctx.provide('mediaStore', {} as never)
      ctx.provide('canvas', {
        get: () => ({ id: canvasId }),
        read: () => ({
          id: canvasId,
          nodes: [{
            id: nodeId,
            frame: { position: { x: 0, y: 0 } },
            data: { nodeType: 'image_generation', title: '', prompt: '', model: '', params: {}, mediaView: { versions: [] } },
          }],
          edges: [],
        }),
      } as never)
      ctx.provide('genTasks', {
        get: (id: string) => (id === taskId ? currentTask : undefined),
        cancel: cancelTaskSpy,
      } as never)
      ctx.provide('flows', {
        run: flowRunSpy,
        cancel: cancelFlowSpy,
        status: (id: typeof runId) => ({
          id,
          canvasId,
          target: { nodeId },
          origin,
          status: 'failed',
          createdAt: 1_000,
          updatedAt: 1_250,
          nodes: [memberState],
        }),
        nodeState: (_cid: unknown, nid: unknown) => (nid === nodeId ? memberState : undefined),
      } as never)
      return { ctx, host: new CanvasImages(ctx) }
    }

    // Rebuilt Host while task is downloading -> subsequent HUA_TASK_RESULT_EXPIRED must push to followRuns.
    const rebuiltExpired = createHost()
    expect(rebuiltExpired.host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, submission: submittedImage, status: 'downloading', createdAt: 1_000, updatedAt: 2_000 },
    ])

    const expiredController = new AbortController()
    const expiredReceived: Array<{ status: string; errorCode?: string }> = []
    const expiredReader = (async () => {
      for await (const item of rebuiltExpired.host.followRuns({ canvasId }, expiredController.signal)) {
        expiredReceived.push({
          status: item.status,
          ...(item.errorCode !== undefined ? { errorCode: item.errorCode } : {}),
        })
        if (item.status === 'failed') expiredController.abort()
      }
    })()

    await Promise.resolve()
    currentTask = makeTask('failed', 2_600, 'HUA_TASK_RESULT_EXPIRED')
    rebuiltExpired.ctx.emit('hua/task/updated', currentTask, 'downloading')
    rebuiltExpired.ctx.emit('hua/task/settled', currentTask)

    await expiredReader
    expect(expiredReceived).toEqual([{ status: 'downloading' }, { status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED' }])
    expect(rebuiltExpired.host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, submission: submittedImage, status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED', createdAt: 1_000, updatedAt: 2_600 },
    ])
    await rebuiltExpired.ctx.fiber.dispose()

    // Rebuilt Host while task is downloading -> cancelRun forwards to genTasks.cancel and settled cancellation streams.
    currentTask = makeTask('downloading', 3_000)
    const rebuiltCancelled = createHost()
    onTestFinished(async () => { await rebuiltCancelled.ctx.fiber.dispose() })

    await rebuiltCancelled.host.cancelRun({ runId })
    expect(cancelTaskSpy).toHaveBeenCalledWith(taskId)
    expect(cancelFlowSpy).not.toHaveBeenCalled()

    const cancelledController = new AbortController()
    const cancelledReceived: Array<{ status: string }> = []
    const cancelledReader = (async () => {
      for await (const item of rebuiltCancelled.host.followRuns({ canvasId }, cancelledController.signal)) {
        cancelledReceived.push({ status: item.status })
        if (item.status === 'cancelled') cancelledController.abort()
      }
    })()

    await Promise.resolve()
    currentTask = makeTask('cancelled', 3_500)
    rebuiltCancelled.ctx.emit('hua/task/updated', currentTask, 'downloading')
    rebuiltCancelled.ctx.emit('hua/task/settled', currentTask)

    await cancelledReader
    expect(cancelledReceived).toEqual([{ status: 'downloading' }, { status: 'cancelled' }])
    expect(rebuiltCancelled.host.nodeRunStates({ canvasId })).toEqual([
      { nodeId, runId, byok: true, status: 'cancelled', createdAt: 1_000, updatedAt: 3_500 },
    ])
    expect(flowRunSpy).not.toHaveBeenCalled()
    expect(generationSubmitCount).toBe(1)
  })

  it('uses ConnectionSelector.candidates for byok routing without consuming probes and updates after recovery', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-17T05:00:00Z'))
    onTestFinished(() => { vi.useRealTimers() })

    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const selector = new ConnectionSelector({ failureThreshold: 1, cooldownMs: 500 })
    const openConnId = newConnectionId()
    selector.register({
      id: openConnId,
      kind: 'video',
      source: 'byok',
      upstream: 'volcengine',
      format: 'volcengine-ark',
      baseUrl: 'https://ark.example.test',
      models: [volcengineSeedance20MiniSpec.key],
      weight: 1,
      enabled: true,
      health: 'open',
      healthScore: 1,
    })
    // A cloud-only healthy connection must not make byok routing appear available.
    selector.register({
      id: newConnectionId(),
      kind: 'video',
      source: 'cloud',
      upstream: 'volcengine',
      format: 'volcengine-ark',
      baseUrl: 'https://cloud.example.test',
      models: [volcengineSeedance25Spec.key],
      weight: 1,
      enabled: true,
      health: 'healthy',
      healthScore: 1,
    })

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('canvas', {} as never)
    ctx.provide('genTasks', {} as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('generation', {
      models: {
        list: (kind?: string) => (kind === 'video' ? [volcengineSeedance20MiniSpec, volcengineSeedance25Spec] : []),
      },
    } as never)
    ctx.provide('connections', {
      selector,
      sourceFor: () => 'byok',
      list: (kind?: Parameters<ConnectionSelector['list']>[0]) => selector.list(kind),
      select: (request: Parameters<ConnectionSelector['select']>[0]) => selector.select(request),
    })

    const host = new CanvasImages(ctx)

    // While the unique byok connection is open and cooling down, hasConnection must be false.
    expect(selector.candidates({ kind: 'video', model: volcengineSeedance20MiniSpec.key, source: 'byok' })).toEqual([])
    expect(host.generationModels().map(item => ({ key: item.key, hasConnection: item.hasConnection }))).toEqual([
      { key: volcengineSeedance20MiniSpec.key, hasConnection: false },
      { key: volcengineSeedance25Spec.key, hasConnection: false },
    ])

    // Once cooldown elapses, repeated generationModels() calls report hasConnection: true
    // without consuming the half-open probe opportunity.
    vi.advanceTimersByTime(500)
    expect(host.generationModels().find(item => item.key === volcengineSeedance20MiniSpec.key)?.hasConnection).toBe(true)
    expect(host.generationModels().find(item => item.key === volcengineSeedance20MiniSpec.key)?.hasConnection).toBe(true)

    // The probe is still available for the real selector.select() call.
    const probe = selector.select({ kind: 'video', model: volcengineSeedance20MiniSpec.key, source: 'byok' })
    expect(probe.id).toBe(openConnId)
    expect(probe.health).toBe('half_open')

    // While the single probe is in flight (half_open), no other candidate is available.
    expect(host.generationModels().find(item => item.key === volcengineSeedance20MiniSpec.key)?.hasConnection).toBe(false)

    // After the probe succeeds, the connection recovers and generationModels() reports available again.
    selector.reportSuccess(probe)
    expect(host.generationModels().find(item => item.key === volcengineSeedance20MiniSpec.key)?.hasConnection).toBe(true)
  })

  it('preserves untouched JSON params on prompt-only updateNode and accepts nested JSON values on param updateNode', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const stored: { prompt: string; params: Record<string, unknown> } = {
      prompt: 'Original prompt',
      params: {
        durationSeconds: 5,
        tags: ['wide', 'sunset'],
        nested: { seed: 7, active: true, empty: null },
        nullable: null,
      },
    }

    ctx.provide('canvas', {
      get: () => ({ id: canvasId }),
      read: () => ({ id: canvasId, nodes: [], edges: [] }),
      apply: (_id: unknown, ops: readonly CanvasOp[]) => {
        for (const op of ops) {
          if (op.op === 'update_node' && (op.patch.nodeType === 'video_generation' || op.patch.nodeType === 'image_generation')) {
            if (op.patch.prompt !== undefined) stored.prompt = op.patch.prompt
            if (op.patch.params !== undefined) stored.params = structuredClone(op.patch.params)
          }
        }
        return { seq: 1 }
      },
    } as never)
    ctx.provide('generation', { models: { list: () => [], get: () => { throw new Error('unused') } } } as never)
    ctx.provide('genTasks', {} as never)
    ctx.provide('mediaStore', {} as never)

    const host = new CanvasImages(ctx)

    // Prompt-only edit leaves JSON params untouched.
    host.updateNode({
      canvasId,
      nodeId,
      nodeType: 'video_generation',
      prompt: 'Only prompt changed',
    })
    expect(stored.prompt).toBe('Only prompt changed')
    expect(stored.params).toEqual({
      durationSeconds: 5,
      tags: ['wide', 'sunset'],
      nested: { seed: 7, active: true, empty: null },
      nullable: null,
    })

    // Param edit persists arrays, nested objects and null without stripping.
    host.updateNode({
      canvasId,
      nodeId,
      nodeType: 'video_generation',
      params: {
        ...stored.params,
        durationSeconds: 6,
      },
    })
    expect(stored.params).toEqual({
      durationSeconds: 6,
      tags: ['wide', 'sunset'],
      nested: { seed: 7, active: true, empty: null },
      nullable: null,
    })
  })

  it('reconciles and validates cross-field constraints when switching from Seedance 2.0 to Veo 3.1 and Veo 3.1 Fast', () => {
    expect(veo31Spec).toBeDefined()
    expect(veo31FastSpec).toBeDefined()
    const targetSpecs = [veo31Spec!, veo31FastSpec!]
    const specByKey = new Map([
      [volcengineSeedance20Spec.key, volcengineSeedance20Spec],
      ...targetSpecs.map(spec => [spec.key, spec] as const),
    ])

    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    let currentNodeModel = volcengineSeedance20Spec.key
    let currentNodeParams: Record<string, unknown> = { resolution: '1080p', durationSeconds: 6 }
    const fakeFlows = createFakeFlows()
    ctx.provide('connections', { resolveSource: () => 'byok' })
    const runSpy = vi.spyOn(fakeFlows, 'run')

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('genTasks', {} as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('flows', fakeFlows)
    ctx.provide('canvas', {
      get: (id: typeof canvasId) => ({ id, title: 'Main', createdAt: 0, updatedAt: 0 }),
      read: (id: typeof canvasId) => ({
        id,
        seq: 1,
        nodes: [{
          id: nodeId,
          frame: { position: { x: 0, y: 0 } },
          createdBy: 'person',
          data: {
            nodeType: 'video_generation',
            title: 'Shot',
            prompt: 'A red kite over the bay',
            model: currentNodeModel,
            params: currentNodeParams,
            mediaView: { versions: [] },
          },
        }],
        edges: [],
      }),
      apply: () => ({ seq: 2, created: {} }),
    } as never)
    ctx.provide('generation', {
      models: {
        list: (kind?: string) => (kind === 'video' ? [volcengineSeedance20Spec, ...targetSpecs] : []),
        get: (key: string) => {
          const spec = specByKey.get(key as typeof volcengineSeedance20Spec.key)
          if (!spec) throw new Error(`Unknown model ${key}`)
          return spec
        },
      },
    } as never)

    const host = new CanvasImages(ctx)

    // Seedance 2.0 accepts 1080p + 6s.
    expect(
      volcengineSeedance20Spec.paramsSchema.safeParse({
        prompt: 'A red kite over the bay',
        resolution: '1080p',
        durationSeconds: 6,
      }).success,
    ).toBe(true)

    for (const target of targetSpecs) {
      // Failing combination: 1080p + 6s is rejected by Veo 3.1 / Veo 3.1 Fast.
      expect(
        target.paramsSchema.safeParse({
          prompt: 'A red kite over the bay',
          resolution: '1080p',
          durationSeconds: 6,
        }).success,
      ).toBe(false)

      const invalidCheck = host.validateParams({
        model: target.key,
        params: { resolution: '1080p', durationSeconds: 6 },
      })
      expect(invalidCheck.valid).toBe(false)
      expect(invalidCheck.invalidKeys).toContain('durationSeconds')

      // Reconcile keeps 1080p and resets incompatible durationSeconds to default 8.
      const reconciled = host.reconcileParams({
        model: target.key,
        params: { resolution: '1080p', durationSeconds: 6, ratio: '16:9', generateAudio: true },
      })
      expect(reconciled.resolution).toBe('1080p')
      expect(reconciled.durationSeconds).toBe(8)
      expect(target.paramsSchema.safeParse({ prompt: 'A red kite over the bay', ...reconciled }).success).toBe(true)
      expect(host.validateParams({ model: target.key, params: reconciled })).toEqual({
        valid: true,
        missingKeys: [],
        invalidKeys: [],
      })

      // Control group 1: 720p + 6s is preserved and valid.
      const control720p = host.reconcileParams({
        model: target.key,
        params: { resolution: '720p', durationSeconds: 6 },
      })
      expect(control720p.resolution).toBe('720p')
      expect(control720p.durationSeconds).toBe(6)
      expect(target.paramsSchema.safeParse({ prompt: 'A red kite over the bay', ...control720p }).success).toBe(true)
      expect(host.validateParams({ model: target.key, params: control720p })).toEqual({
        valid: true,
        missingKeys: [],
        invalidKeys: [],
      })

      // Control group 2: 1080p + 8s is preserved and valid.
      const control1080p = host.reconcileParams({
        model: target.key,
        params: { resolution: '1080p', durationSeconds: 8 },
      })
      expect(control1080p.resolution).toBe('1080p')
      expect(control1080p.durationSeconds).toBe(8)
      expect(target.paramsSchema.safeParse({ prompt: 'A red kite over the bay', ...control1080p }).success).toBe(true)
      expect(host.validateParams({ model: target.key, params: control1080p })).toEqual({
        valid: true,
        missingKeys: [],
        invalidKeys: [],
      })

      // Host runNode rejects invalid 1080p + 6s before invoking ctx.flows.run.
      currentNodeModel = target.key
      currentNodeParams = { resolution: '1080p', durationSeconds: 6 }
      expect(() => host.runNode({ canvasId, nodeId })).toThrow(/HUA_GEN_INVALID_CONFIG/)
      expect(runSpy).not.toHaveBeenCalled()

      // Host runNode accepts control groups and invokes ctx.flows.run.
      currentNodeParams = { resolution: '720p', durationSeconds: 6 }
      const run720 = host.runNode({ canvasId, nodeId })
      expect(run720.id).toBeTruthy()
      currentNodeParams = { resolution: '1080p', durationSeconds: 8 }
      const run1080 = host.runNode({ canvasId, nodeId })
      expect(run1080.id).toBeTruthy()
      runSpy.mockClear()
    }
  })

  it('forwards selectOutput to ctx.flows.selectOutput with person origin and validates missing flows', () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const taskId = newGenTaskId()
    const mediaId = newMediaObjectId()

    const mediaView = {
      versions: [{ taskId, mediaIds: [mediaId] }],
    }
    const fakeFlows = createFakeFlows({
      mediaView: (cid, nid) => (cid === canvasId && nid === nodeId ? mediaView : undefined),
    })
    const selectSpy = vi.spyOn(fakeFlows, 'selectOutput')

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('genTasks', {} as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('flows', fakeFlows)
    ctx.provide('canvas', {
      get: (id: typeof canvasId) => ({ id, title: 'Main', createdAt: 0, updatedAt: 0 }),
      read: () => ({ id: canvasId, seq: 1, nodes: [], edges: [] }),
      apply: () => ({ seq: 2, created: {} }),
    } as never)
    ctx.provide('generation', { models: { list: () => [], get: () => { throw new Error('unused') } } } as never)

    const host = new CanvasImages(ctx)

    host.selectOutput({ canvasId, nodeId, selected: { taskId, index: 0 } })
    expect(selectSpy).toHaveBeenCalledWith(
      canvasId,
      nodeId,
      { taskId, index: 0 },
      { author: 'person', clientId: 'local' },
    )
    expect(fakeFlows.effectiveOutput(canvasId, nodeId)).toEqual([mediaId])

    host.selectOutput({ canvasId, nodeId, selected: null })
    expect(selectSpy).toHaveBeenLastCalledWith(
      canvasId,
      nodeId,
      null,
      { author: 'person', clientId: 'local' },
    )

    expect(() => {
      host.selectOutput({ canvasId, nodeId, selected: { taskId, index: 3 } })
    }).toThrow(/HUA_FLOW_NO_OUTPUT/)
  })

  it('forwards groupNodes, ungroupNode, runGroup and projects group run states in nodeRunStates and followRuns', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const canvasId = newCanvasId()
    const groupId = newNodeId()
    const memberA = newNodeId()
    const memberB = newNodeId()
    const appliedOps: Array<{ ops: readonly CanvasOp[]; origin: CanvasOrigin }> = []
    let seq = 10
    const canvasNodes = [
      {
        id: groupId,
        createdBy: 'person' as const,
        frame: { position: { x: 0, y: 0 } },
        data: { nodeType: 'flow_group' as const, title: '流程组' },
      },
      {
        id: memberA,
        createdBy: 'person' as const,
        frame: { position: { x: 20, y: 60 }, parentId: groupId },
        data: {
          nodeType: 'video_generation' as const,
          title: '镜头 1',
          prompt: 'Rainy street',
          model: volcengineSeedance20MiniSpec.key,
          params: {},
          mediaSlots: {},
          mediaView: { versions: [] },
        },
      },
      {
        id: memberB,
        createdBy: 'person' as const,
        frame: { position: { x: 340, y: 60 }, parentId: groupId },
        data: {
          nodeType: 'image_generation' as const,
          title: '镜头 2',
          prompt: 'Neon reflection',
          model: volcengineSeedream55Spec.key,
          params: {},
          mediaSlots: {},
          mediaView: { versions: [] },
        },
      },
    ]

    const fakeFlows = createFakeFlows({
      groupNodes: (_cid, gid) => (gid === groupId ? [memberA, memberB] : undefined),
    })
    const runSpy = vi.spyOn(fakeFlows, 'run')
    const cancelSpy = vi.spyOn(fakeFlows, 'cancel')

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('canvas', {
      get: () => ({ id: canvasId }),
      read: () => ({ id: canvasId, seq, nodes: canvasNodes, edges: [] }),
      apply: (_cid: typeof canvasId, ops: readonly CanvasOp[], origin: CanvasOrigin) => {
        seq += 1
        appliedOps.push({ ops, origin })
        return { seq, nodeIds: {} }
      },
    } as never)
    ctx.provide('generation', {
      models: {
        list: () => [],
        get: () => volcengineSeedance20MiniSpec,
      },
    } as never)
    ctx.provide('genTasks', {} as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('flows', fakeFlows)

    const host = new CanvasImages(ctx)

    expect(host.groupNodes({ canvasId, nodeIds: [memberA, memberB], kind: 'flow_group' })).toBe(11)
    expect(appliedOps[0]?.ops).toEqual([{ op: 'group', nodeIds: [memberA, memberB], kind: 'flow_group' }])
    expect(appliedOps[0]?.origin.author).toBe('person')

    expect(host.ungroupNode({ canvasId, groupId })).toBe(12)
    expect(appliedOps[1]?.ops).toEqual([{ op: 'ungroup', groupId }])

    const handle = host.runGroup({ canvasId, groupId })
    expect(runSpy).toHaveBeenCalledWith(canvasId, { groupId }, { author: 'person', clientId: 'local' })
    expect(handle.id).toBeTruthy()

    const snapshot = host.nodeRunStates({ canvasId })
    expect(snapshot.find(item => item.nodeId === groupId)).toMatchObject({
      nodeId: groupId,
      runId: handle.id,
      status: 'running',
      groupProgress: {
        total: 2,
        succeeded: 0,
        running: 2,
        queued: 0,
        failed: 0,
        cancelled: 0,
        unknown: 0,
      },
    })
    expect(snapshot.find(item => item.nodeId === memberA)?.status).toBe('running')
    expect(snapshot.find(item => item.nodeId === memberB)?.status).toBe('running')

    const controller = new AbortController()
    const stream = host.followRuns({ canvasId }, controller.signal)
    const received: Array<{ nodeId: string; status: string; error?: string; groupProgress?: unknown }> = []
    const reader = (async () => {
      for await (const update of stream) {
        received.push({
          nodeId: update.nodeId,
          status: update.status,
          ...(update.error ? { error: update.error } : {}),
          ...(update.groupProgress ? { groupProgress: update.groupProgress } : {}),
        })
        if (received.length >= snapshot.length + 3) controller.abort()
      }
    })()

    const now = Date.now()
    const failedView: FlowRunView = {
      id: handle.id as never,
      canvasId,
      target: { groupId },
      origin: { author: 'person', clientId: 'local' },
      status: 'failed',
      createdAt: now,
      updatedAt: now + 10,
      nodes: [
        { runId: handle.id as never, nodeId: memberA, status: 'failed', errorDetail: 'upstream timeout', createdAt: now, updatedAt: now + 10 },
        { runId: handle.id as never, nodeId: memberB, status: 'skipped', createdAt: now, updatedAt: now + 10 },
      ],
    }
    ctx.emit('hua/canvas/run-state', failedView)
    await reader

    expect(received.splice(0, snapshot.length)).toEqual(snapshot.map(({ nodeId, status, groupProgress }) => ({
      nodeId, status, ...(groupProgress ? { groupProgress } : {}),
    })))
    expect(received[0]).toEqual({
      nodeId: groupId,
      status: 'failed',
      error: 'upstream timeout',
      groupProgress: {
        total: 2,
        succeeded: 0,
        running: 0,
        queued: 0,
        failed: 1,
        cancelled: 1,
        unknown: 0,
      },
    })
    expect(received.find(item => item.nodeId === memberA)?.status).toBe('failed')
    expect(received.find(item => item.nodeId === memberB)?.status).toBe('skipped')

    await host.cancelRun({ runId: handle.id })
    expect(cancelSpy).toHaveBeenCalledWith(handle.id)

    const subset = host.runGroup({ canvasId, groupId, memberIds: [memberA] })
    expect(host.runGroup({ canvasId, groupId, memberIds: [memberA] })).toEqual(subset)
    expect(() => host.runGroup({ canvasId, groupId, memberIds: [memberA, memberA] })).toThrow(/HUA_FLOW_TARGET_INVALID/)
    expect(fakeFlows.nodeState(canvasId, memberA)?.runId).toBe(subset.id)
    expect(fakeFlows.nodeState(canvasId, memberB)?.runId).toBe(handle.id)
    expect(() => host.runGroup({ canvasId, groupId, memberIds: [] })).toThrow()
    expect(() => host.runGroup({ canvasId, groupId, memberIds: [newNodeId()] })).toThrow(/HUA_FLOW_TARGET_INVALID/)
  })

  it('exposes ModelSpec.capabilities in generationModels and persists connectEdge/disconnectEdge ops for media, continuation, and reference edges', async () => {
    const ctx = new Context()
    const { database, cleanup } = openTestDatabase()
    onTestFinished(() => { cleanup() })
    onTestFinished(async () => { await ctx.fiber.dispose() })

    ctx.provide('huaDb', database)
    ctx.provide('remoteAccess', { verify: () => true } as never)
    ctx.provide('typert', { register: () => () => {} } as never)
    ctx.provide('typertGateway', { register: () => () => {} } as never)
    ctx.provide('mediaStore', { get: () => undefined, urlFor: () => '' } as never)
    ctx.provide('genTasks', { get: () => undefined, list: () => [] } as never)
    ctx.provide('connections', {
      sourceFor: () => 'byok',
      selector: { candidates: () => [] },
    } as never)
    ctx.provide('generation', {
      models: {
        list: (kind?: string) => (kind === 'image' ? [volcengineSeedream55Spec] : [volcengineSeedance25Spec]),
        get: (key: string) => (key === volcengineSeedream55Spec.key ? volcengineSeedream55Spec : volcengineSeedance25Spec),
      },
    } as never)

    await ctx.plugin(canvasYjs)
    const host = new CanvasImages(ctx)

    const models = host.generationModels()
    const seedance = models.find(item => item.key === volcengineSeedance25Spec.key)
    expect(seedance?.capabilities).toEqual(volcengineSeedance25Spec.capabilities)

    const { id: canvasId } = ctx.canvas.create({ title: 'Connections test' })
    const created = ctx.canvas.apply(canvasId, [
      { op: 'add_node', tempId: 'img', node: { nodeType: 'image_generation', title: 'Frame A', prompt: 'sunset' }, frame: { position: { x: 0, y: 0 } } },
      { op: 'add_node', tempId: 'vid1', node: { nodeType: 'video_generation', title: 'Shot 1', prompt: 'pan' }, frame: { position: { x: 360, y: 0 } } },
      { op: 'add_node', tempId: 'vid2', node: { nodeType: 'video_generation', title: 'Shot 2', prompt: 'zoom' }, frame: { position: { x: 740, y: 0 } } },
      { op: 'add_node', tempId: 'txt', node: { nodeType: 'text', title: 'Note', text: 'Ref mood' }, frame: { position: { x: 0, y: 260 } } },
    ], { author: 'person', clientId: 'local' })

    const imgId = created.created.img!
    const vid1Id = created.created.vid1!
    const vid2Id = created.created.vid2!
    const txtId = created.created.txt!

    host.connectEdge({ canvasId, edge: { kind: 'media', source: imgId, target: vid1Id, targetSlot: 'firstFrame' } })
    host.connectEdge({ canvasId, edge: { kind: 'continuation', source: vid1Id, target: vid2Id } })
    host.connectEdge({ canvasId, edge: { kind: 'reference', source: txtId, target: vid1Id } })

    const afterConnect = ctx.canvas.read(canvasId)
    const mediaEdge = afterConnect.edges.find(edge => edge.kind === 'media')
    const contEdge = afterConnect.edges.find(edge => edge.kind === 'continuation')
    const refEdge = afterConnect.edges.find(edge => edge.kind === 'reference')
    expect(mediaEdge).toBeDefined()
    expect(contEdge).toBeDefined()
    expect(refEdge).toBeDefined()
    const vid1 = afterConnect.nodes.find(node => node.id === vid1Id)
    expect(vid1?.data.nodeType === 'video_generation' ? vid1.data.mediaSlots.firstFrame?.length : 0).toBe(1)

    host.disconnectEdge({ canvasId, edgeId: mediaEdge!.id })
    host.disconnectEdge({ canvasId, edgeId: contEdge!.id })
    host.disconnectEdge({ canvasId, edgeId: refEdge!.id })

    const afterDisconnect = ctx.canvas.read(canvasId)
    expect(afterDisconnect.edges).toHaveLength(0)
    const vid1After = afterDisconnect.nodes.find(node => node.id === vid1Id)
    expect(vid1After?.data.nodeType === 'video_generation' ? (vid1After.data.mediaSlots.firstFrame?.length ?? 0) : -1).toBe(0)
  })

  it('projects stale freshness in nodeRunStates/followRuns, observes canvas, and executes runDownstream in topological order', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const canvasId = newCanvasId()
    const nodeA = newNodeId()
    const nodeB = newNodeId()
    const nodeC = newNodeId()
    const modelKey = 'volcengine:seedance-2.5' as ModelKey
    const makeNode = (id: ReturnType<typeof newNodeId>, title: string) => ({
      id,
      createdBy: 'person' as const,
      frame: { position: { x: 0, y: 0 }, size: { width: 280, height: 240 } },
      data: {
        nodeType: 'video_generation' as const,
        title,
        prompt: 'rainy neon street',
        model: modelKey,
        params: {},
        mediaSlots: {},
        mediaView: { versions: [] },
      },
    })
    let currentEdges: Array<{ id: ReturnType<typeof newEdgeId>; source: ReturnType<typeof newNodeId>; target: ReturnType<typeof newNodeId>; kind: 'continuation' }> = [
      { id: newEdgeId(), source: nodeA, target: nodeB, kind: 'continuation' },
      { id: newEdgeId(), source: nodeB, target: nodeC, kind: 'continuation' },
    ]
    const currentNodes = [makeNode(nodeA, 'Shot A'), makeNode(nodeB, 'Shot B'), makeNode(nodeC, 'Shot C')]

    let runSeq = 0
    const startedTargets: ReturnType<typeof newNodeId>[] = []
    const states = new Map<ReturnType<typeof newNodeId>, NodeRunState>()
    const observeSpy = vi.fn()
    const now = 1_700_000_000_000

    const run = vi.fn((_cid: typeof canvasId, target: { readonly nodeId?: ReturnType<typeof newNodeId> }, origin: { readonly author: 'person'; readonly clientId?: string }) => {
      const id = newFlowRunId()
      const targetId = target.nodeId!
      runSeq += 1
      startedTargets.push(targetId)
      const createdAt = now + runSeq * 10
      const state: NodeRunState = {
        runId: id,
        nodeId: targetId,
        status: 'running',
        stale: false,
        createdAt,
        updatedAt: createdAt,
        startedAt: createdAt,
      }
      states.set(targetId, state)
      return { id, canvasId, target: { nodeId: targetId }, origin, status: 'running' as const, createdAt, updatedAt: createdAt }
    })

    // Seed nodeB as succeeded + stale to verify nodeRunStates projection.
    const prevRunId = newFlowRunId()
    states.set(nodeB, {
      runId: prevRunId,
      nodeId: nodeB,
      status: 'succeeded',
      stale: true,
      createdAt: now,
      updatedAt: now,
      settledAt: now,
    })

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', {} as never)
    ctx.provide('genTasks', { get: () => undefined } as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('connections', {} as never)
    ctx.provide('canvas', {
      get: (id: typeof canvasId) => ({ id, title: 'Downstream test', createdAt: 0, updatedAt: 0 }),
      read: () => ({ id: canvasId, seq: 1, nodes: currentNodes, edges: currentEdges }),
      apply: () => ({ seq: 2, created: {} }),
    } as never)
    ctx.provide('generation', {
      models: {
        list: () => [],
        get: () => ({ key: modelKey, paramsSchema: z.object({ prompt: z.string() }) }),
      },
    } as never)
    ctx.provide('flows', {
      observe: observeSpy,
      run,
      activeRuns: () => [],
      cancel: (id: FlowRunView['id']) => {
        ctx.emit('hua/canvas/run-cancel-requested', ctx.flows.status(id), new Set())
        return Promise.resolve()
      },
      status: (id: FlowRunView['id']) => {
        const state = [...states.values()].find(item => item.runId === id)!
        return {
          id, canvasId, target: { nodeId: state.nodeId }, nodes: [state],
          origin: { author: 'person', clientId: 'local' }, status: state.status,
          createdAt: state.createdAt, updatedAt: state.updatedAt,
        }
      },
      nodeState: (_cid: typeof canvasId, nid: ReturnType<typeof newNodeId>) => states.get(nid),
      effectiveOutput: () => undefined,
      selectOutput: () => {},
    } as never)

    const host = new CanvasImages(ctx)

    // 1. nodeRunStates projects stale: true.
    const snapshotStates = host.nodeRunStates({ canvasId })
    expect(snapshotStates.find(item => item.nodeId === nodeB)?.stale).toBe(true)

    // 2. followRuns calls flows.observe(canvasId) and streams stale updates.
    const ac = new AbortController()
    const streamed: Array<{ readonly nodeId: ReturnType<typeof newNodeId>; readonly stale?: boolean }> = []
    const reader = (async () => {
      for await (const update of host.followRuns({ canvasId }, ac.signal)) {
        streamed.push({ nodeId: update.nodeId, ...(update.stale !== undefined ? { stale: update.stale } : {}) })
        if (update.stale === false) ac.abort()
      }
    })()
    await Promise.resolve()
    expect(observeSpy).toHaveBeenCalledWith(canvasId)

    const updatedState: NodeRunState = { ...states.get(nodeB)!, stale: false, updatedAt: now + 5 }
    states.set(nodeB, updatedState)
    ctx.emit('hua/canvas/run-state', {
      id: prevRunId,
      canvasId,
      target: { nodeId: nodeB },
      origin: { author: 'person', clientId: 'local' },
      status: 'succeeded',
      createdAt: now,
      updatedAt: now + 5,
      settledAt: now,
      nodes: [updatedState],
    })
    await reader
    expect(streamed).toEqual([{ nodeId: nodeB, stale: true }, { nodeId: nodeB, stale: false }])

    // 3. runDownstream runs A -> B -> C sequentially as each upstream settles as succeeded.
    const firstHandle = host.runDownstream({ canvasId, nodeId: nodeA })
    expect(firstHandle.id).toBeTruthy()
    expect(host.runDownstream({ canvasId, nodeId: nodeA })).toEqual(firstHandle)
    expect(() => host.runDownstream({ canvasId, nodeId: nodeA, until: nodeB })).toThrow(/HUA_FLOW_TARGET_INVALID/)
    expect(startedTargets).toEqual([nodeA])

    const settle = (targetId: ReturnType<typeof newNodeId>, status: 'succeeded' | 'failed') => {
      const current = states.get(targetId)!
      const settledAt = current.updatedAt + 1
      const next: NodeRunState = { ...current, status, stale: false, updatedAt: settledAt, settledAt }
      states.set(targetId, next)
      ctx.emit('hua/canvas/run-state', {
        id: current.runId,
        canvasId,
        target: { nodeId: targetId },
        origin: { author: 'person', clientId: 'local' },
        status,
        createdAt: current.createdAt,
        updatedAt: settledAt,
        settledAt,
        nodes: [next],
      })
    }

    settle(nodeA, 'succeeded')
    expect(startedTargets).toEqual([nodeA, nodeB])
    expect(host.runDownstream({ canvasId, nodeId: nodeA })).toEqual(firstHandle)

    settle(nodeB, 'succeeded')
    expect(startedTargets).toEqual([nodeA, nodeB, nodeC])

    settle(nodeC, 'succeeded')
    expect(startedTargets).toEqual([nodeA, nodeB, nodeC])

    // 4. Failure at nodeA stops nodeB and nodeC from starting.
    startedTargets.length = 0
    host.runDownstream({ canvasId, nodeId: nodeA })
    expect(startedTargets).toEqual([nodeA])
    settle(nodeA, 'failed')
    expect(startedTargets).toEqual([nodeA])

    // The provider can still deliver the first output after a cancellation request.
    startedTargets.length = 0
    const stopped = host.runDownstream({ canvasId, nodeId: nodeA })
    await host.cancelRun({ runId: stopped.id })
    settle(nodeA, 'succeeded')
    expect(startedTargets).toEqual([nodeA])

    startedTargets.length = 0
    host.runDownstream({ canvasId, nodeId: nodeA })
    settle(nodeA, 'succeeded')
    await host.cancelRun({ runId: states.get(nodeB)!.runId })
    settle(nodeB, 'succeeded')
    expect(startedTargets).toEqual([nodeA, nodeB])

    const limited = host.runDownstream({ canvasId, nodeId: nodeA, until: nodeB })
    expect(host.runDownstream({ canvasId, nodeId: nodeA, until: nodeB })).toEqual(limited)
    expect(() => host.runDownstream({ canvasId, nodeId: nodeA, until: nodeC })).toThrow(/HUA_FLOW_TARGET_INVALID/)
    settle(nodeA, 'succeeded')
    settle(nodeB, 'succeeded')
    expect(startedTargets).toEqual([nodeA, nodeB, nodeA, nodeB])

    // 5. Cycle in downstream subgraph rejects with HUA_FLOW_CYCLE_DETECTED.
    currentEdges = [
      ...currentEdges,
      { id: newEdgeId(), source: nodeC, target: nodeA, kind: 'continuation' },
    ]
    expect(() => host.runDownstream({ canvasId, nodeId: nodeA })).toThrow(/HUA_FLOW_CYCLE_DETECTED/)
  })
})

async function seedanceReferenceCanvas() {
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  await ctx.plugin(canvasYjs)
  const model = volcengineSeedance20Spec.key
  ctx.provide('generation', { models: { get: () => volcengineSeedance20Spec } })
  const canvasId = ctx.canvas.create({ title: 'Downstream' }).id
  const origin = { author: 'person', clientId: 'local' } as const
  const video = (tempId: string): CanvasOp => ({
    op: 'add_node', tempId, node: { nodeType: 'video_generation', title: tempId, prompt: tempId, model },
  })
  const { created } = ctx.canvas.apply(canvasId, [video('A'), video('B')], origin)
  const nodeId = created.A!
  const until = created.B!
  ctx.canvas.apply(canvasId, [
    { op: 'connect', edge: { kind: 'media', source: nodeId, target: until, targetSlot: 'referenceVideos' } },
  ], origin)
  return { ctx, canvasId, nodeId, until, origin }
}

it('checks only the requested runDownstream plan before starting the first node', async () => {
  const { ctx, canvasId, nodeId, until, origin } = await seedanceReferenceCanvas()
  const scheduler = createFakeFlows()
  ctx.provide('flows', scheduler)
  const run = vi.spyOn(scheduler, 'run')
  const host = new CanvasImages(ctx)
  expect(() => host.runDownstream({ canvasId, nodeId })).toThrow(/公网 HTTPS/)
  expect(() => host.runDownstream({ canvasId, nodeId, until })).toThrow(expect.objectContaining({
    code: 'HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS',
  }))
  expect(run).not.toHaveBeenCalled()
  host.runDownstream({ canvasId, nodeId, until: nodeId })
  expect(run).toHaveBeenCalledExactlyOnceWith(canvasId, { nodeId }, origin)
})

it('allows a downstream reference video when the target model has a relay', async () => {
  const { ctx, canvasId, nodeId, until, origin } = await seedanceReferenceCanvas()
  const scheduler = createFakeFlows()
  ctx.provide('flows', scheduler)
  ctx.on('hua/generation/can-relay-video', model => model === volcengineSeedance20Spec.key ? true : undefined)
  const run = vi.spyOn(scheduler, 'run')
  const host = new CanvasImages(ctx)
  host.runDownstream({ canvasId, nodeId, until })
  expect(run).toHaveBeenCalledExactlyOnceWith(canvasId, { nodeId }, origin)
})

it('preserves the Seedance HTTPS error across the gateway for node and downstream runs', async () => {
  const { ctx, canvasId, nodeId, until } = await seedanceReferenceCanvas()
  const create = vi.fn()
  ctx.provide('connections', { resolveSource: () => 'byok' })
  ctx.provide('genTasks', { create, get: () => undefined, list: () => [] })
  ctx.provide('mediaDerive', { derive: vi.fn() })
  ctx.provide('mediaStore', { importStream: vi.fn() })
  await ctx.plugin(flows)
  const intercept = vi.fn<HostConnectionRpc['intercept']>(() => async () => {})
  ctx.provide('connection', { rpc: { intercept } })
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  await ctx.plugin(CanvasImages)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const [channel, matches, dispatch] = intercept.mock.calls[0]!
  expect(channel).toBe('/api')
  for (const [endpoint, request] of [
    ['canvasImages/runNode', { canvasId, nodeId: until }],
    ['canvasImages/runDownstream', { canvasId, nodeId, until }],
  ] as const) {
    expect(matches(endpoint)).toBe(true)
    const result = await dispatch(endpoint, { args: { request } }, new AbortController().signal, peer)
    if (result.ok) throw new Error(`${endpoint} accepted a local Seedance reference video`)
    expect(result.error.code).toBe('HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS')
    expect(result.error.message).toContain('公网 HTTPS')
    expect(result.error.details).toEqual({})
  }
  expect(create).not.toHaveBeenCalled()
})

it('regroups members atomically and refuses nested conversions', async () => {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  await ctx.plugin(canvasYjs)
  const host = new CanvasImages(ctx)
  const canvasId = ctx.canvas.create({ title: 'Group mode' }).id
  const origin = { author: 'person', clientId: 'local' } as const
  const { created } = ctx.canvas.apply(canvasId, [
    { op: 'add_node', tempId: 'member', node: { nodeType: 'text', title: 'A' } },
    { op: 'group', tempId: 'group', kind: 'node_group', title: 'B', nodeIds: [], memberTempIds: ['member'] },
  ], origin)
  const { nodeId: groupId } = host.changeGroupMode({ canvasId, groupId: created.group!, kind: 'flow_group' })
  expect(groupId).not.toBe(created.group)
  const { nodes } = ctx.canvas.read(canvasId)
  expect(nodes.find(node => node.id === groupId)?.data).toEqual({ nodeType: 'flow_group', title: 'B' })
  expect(nodes.find(node => node.id === created.member)?.frame.parentId).toBe(groupId)
  const outer = ctx.canvas.apply(canvasId, [{ op: 'group', tempId: 'outer', kind: 'node_group', nodeIds: [groupId] }], origin)
  const nested = host.changeGroupMode({ canvasId, groupId, kind: 'node_group' })
  expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === nested.nodeId)?.frame.parentId).toBe(outer.created.outer)
  expect(() => host.changeGroupMode({ canvasId, groupId: outer.created.outer!, kind: 'flow_group' })).toThrow('Cannot change group mode')
})

it('allows switching sub-group run modes inside a legacy group while keeping section parentId and undo/redo', async () => {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  await ctx.plugin(canvasYjs)
  const host = new CanvasImages(ctx)
  const canvasId = ctx.canvas.create({ title: 'Section group modes' }).id
  const origin = { author: 'person', clientId: 'local' } as const
  const scriptId = '01950000-0000-7000-8000-000000000001'

  for (const kind of ['episode_assets', 'episode_shots'] as const) {
    const { created } = ctx.canvas.apply(canvasId, [
      {
        op: 'ensure_section',
        tempId: 'section',
        title: kind === 'episode_assets' ? '本集资产' : '本集分镜视频',
        section: { kind, episodeId: { scriptId: scriptId as never, episode: 1 } },
      },
      { op: 'add_node', tempId: 'shotA', node: { nodeType: 'image_generation', title: 'Shot A' } },
      { op: 'add_node', tempId: 'shotB', node: { nodeType: 'video_generation', title: 'Shot B' } },
      { op: 'group', tempId: 'subGroup', kind: 'flow_group', title: '镜头组', nodeIds: [], memberTempIds: ['shotA', 'shotB'] },
      { op: 'insert_section_nodes', sectionTempId: 'section', nodeIds: [], memberTempIds: ['subGroup'] },
    ], origin)

    const sectionId = created.section!
    const flowGroupId = created.subGroup!

    // A group with subgroups cannot become a flow group.
    expect(() => host.changeGroupMode({ canvasId, groupId: sectionId, kind: 'flow_group' })).toThrow('Cannot change group mode')

    // Sub-group inside section can convert flow_group -> node_group while staying inside the section.
    const toManual = host.changeGroupMode({ canvasId, groupId: flowGroupId, kind: 'node_group' })
    const manualNodes = ctx.canvas.read(canvasId).nodes
    const manualGroup = manualNodes.find(node => node.id === toManual.nodeId)
    expect(manualGroup?.data).toEqual({ nodeType: 'node_group', title: '镜头组' })
    expect(manualGroup?.frame.parentId).toBe(sectionId)
    expect(manualNodes.find(node => node.id === created.shotA)?.frame.parentId).toBe(toManual.nodeId)
    expect(manualNodes.find(node => node.id === created.shotB)?.frame.parentId).toBe(toManual.nodeId)

    // Sub-group inside section can convert back node_group -> flow_group.
    const toFlow = host.changeGroupMode({ canvasId, groupId: toManual.nodeId, kind: 'flow_group' })
    const flowNodes = ctx.canvas.read(canvasId).nodes
    const flowGroup = flowNodes.find(node => node.id === toFlow.nodeId)
    expect(flowGroup?.data).toEqual({ nodeType: 'flow_group', title: '镜头组' })
    expect(flowGroup?.frame.parentId).toBe(sectionId)

    // Single undo reverts back to node_group; redo restores flow_group.
    ctx.canvas.undo(canvasId, origin)
    expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === toManual.nodeId)?.data.nodeType).toBe('node_group')
    ctx.canvas.redo(canvasId, origin)
    expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === toFlow.nodeId)?.data.nodeType).toBe('flow_group')
  }
})

it('restores section progress and nested member states from the single run accepted by runGroup', async () => {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  await ctx.plugin(canvasYjs)
  const model = ModelKeySchema.parse('mock')
  ctx.provide('connections', { resolveSource: () => 'byok' })
  ctx.provide('generation', { spec: () => ({ kind: 'image', capabilities: { outputKind: 'image', maxInputImages: 1 } }) })
  const create = vi.fn((request: GenTaskCreateInput): GenTask => ({
    ...request, id: newGenTaskId(), model, status: 'queued', statusVersion: 1, attempt: 0, config: {},
    createdAt: 0, updatedAt: 0, deadlineAt: 1, resources: [], estimate: { amount: 0, currency: 'USD', metrics: {} },
  }))
  ctx.provide('genTasks', { create, get: () => undefined, list: () => [] })
  ctx.provide('mediaDerive', { derive: vi.fn() })
  ctx.provide('mediaStore', { importStream: vi.fn() })
  await ctx.plugin(flows)
  const host = new CanvasImages(ctx)
  const canvasId = ctx.canvas.create({ title: 'Section run' }).id
  const origin = { author: 'person', clientId: 'local' } as const
  const image = (tempId: string): CanvasOp => ({ op: 'add_node', tempId, node: { nodeType: 'image_generation', title: tempId, prompt: tempId, model } })
  const { created } = ctx.canvas.apply(canvasId, [
    { op: 'ensure_section', tempId: 'section', title: '本集资产',
      section: { kind: 'episode_assets', episodeId: { scriptId: ScriptIdSchema.parse('01950000-0000-7000-8000-000000000001'), episode: 1 } } },
    image('scene'), image('lead'),
    { op: 'group', tempId: 'flow', kind: 'flow_group', title: '场景组', nodeIds: [], memberTempIds: ['scene'] },
    { op: 'insert_section_nodes', sectionTempId: 'section', nodeIds: [], memberTempIds: ['flow', 'lead'] },
  ], origin)
  const section = created.section!
  const scene = created.scene!
  const lead = created.lead!
  ctx.canvas.apply(canvasId, [{ op: 'connect', edge: { kind: 'media', source: lead, target: scene, targetSlot: 'inputImages' } }], origin)

  const run = host.runGroup({ canvasId, groupId: section })
  expect(host.runGroup({ canvasId, groupId: section })).toEqual(run)
  expect(create.mock.calls.map(([request]) => request.origin.nodeId)).toEqual([lead])
  const states = host.nodeRunStates({ canvasId })
  expect(states).toHaveLength(3)
  const state = (nodeId: string) => states.find(item => item.nodeId === nodeId)
  expect(state(section)).toMatchObject({ runId: run.id, status: 'running', groupProgress: { total: 2, running: 1, queued: 1 } })
  expect(state(lead)).toMatchObject({ runId: run.id, status: 'running' })
  const queued = {
    runId: run.id, status: 'queued',
    submission: { planned: true, model, prompt: 'scene', references: [{ kind: 'image', role: 'reference' }] },
  }
  expect(state(scene)).toMatchObject(queued)
  ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId: scene, patch: { nodeType: 'image_generation', prompt: 'later' } }], origin)
  expect(host.nodeRunStates({ canvasId }).find(item => item.nodeId === scene)).toMatchObject(queued)
})
