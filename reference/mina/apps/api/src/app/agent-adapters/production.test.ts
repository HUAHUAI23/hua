import { assetStyleRevision } from '@mina/contracts/modules/story-assets'
import { describe, expect, test } from 'bun:test'

import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { SessionRef } from '../../modules/agent-kernel/public/capability'
import { NO_IMAGE_MEDIA, shotTextDigest, styleDigest } from '@mina/contracts/modules/series/shot-compile-inputs'
import { recordChoice, subjectFor, visualInputs } from '../../modules/agent-capabilities/video-studio/visual-inputs'
import { createProductionPorts, type ProductionAdapterDeps } from './production'
import { ToolRejectedError } from '../../modules/agent-kernel/public/capability'
import { HttpError } from '../../lib/http/http-error'

const session: SessionRef = { sessionId: 'sess_12345678', accountId: 'acct', userId: 'user', locale: 'zh-Hans' } as SessionRef
const workspace = { projectId: 'proj', episodeId: 'ep', workflowId: 'wf' }
const storyboardText = ['#shot 1 [sh_a001] - 清晨地铁站', '画面：站台。', '', '#shot 2 [sh_a002] - 产品特写', '画面：瓶身。', '', '#shot 3 [sh_a003] - 挤地铁', '画面：车厢。', '', '#shot 4 [sh_a004] - 收尾', '画面：标志。'].join('\n')

const video = (id: string, parentId?: string, compileInputs?: unknown) => ({ id, ...(parentId ? { parentId } : {}), data: { nodeType: 'video_generation', config: {
  ...(compileInputs !== undefined ? { planItemRef: { identityKey: `shot:${id}`, planId: 'plan', compileInputs } } : {}),
  task: { taskType: 'video_generation' },
} } })
const image = (id: string, parentId: string, sources: string[] = []) => ({ id, parentId, data: { nodeType: 'image_generation', config: { task: { taskType: 'image_generation' } },
  mediaSlots: { referenceImages: sources.map(nodeId => ({ source: { type: 'node_output', nodeId } })) } } })

/** Hand-written stand-ins for the platform services the adapter calls; each records what it was asked. */
function harness(options: { isolatedWatch?: (accountId: string) => boolean; targetSeconds?: number; nodes?: unknown[]; shotBindings?: Record<string, unknown>; runtime?: unknown[]; pendingRunNodes?: string[]; tasks?: Record<string, unknown>; storyboard?: boolean
  runs?: Record<string, Record<string, unknown>>; messages?: Record<string, unknown>; messageByClientId?: boolean; workflowRuns?: Record<string, { accountId: string; status: string }>
  createRunError?: (selectedNodeId: string, created: number) => Error | undefined; recordedBeforeError?: string[]; planItems?: unknown[]; receipts?: Map<string, string>; planCreatedAt?: string; planName?: string; realPersonOn?: boolean; realPersonAvailable?: boolean; continuity?: boolean; estimateError?: Error; profile?: Record<string, unknown>
  bindingRefused?: boolean; assets?: unknown[]; links?: unknown[]; assistantRunId?: string
  candidates?: Array<{ id: string; variantId: string; mediaObjectId: string; createdAt: string }>
  bindings?: Array<{ id?: number; variantId: string; status: string; reason: string | null }>; syncStates?: Record<number, 'ended' | 'pending'>; storyboardContent?: string } = {}) {
  const calls = { threads: [] as unknown[], messages: [] as Array<Record<string, unknown>>, createdRuns: [] as string[], runTargets: [] as Array<string[] | undefined>, cancelledRuns: [] as string[], cancelledMessages: [] as string[], taskReads: [] as string[], taskQueries: 0, assetWrites: [] as Array<Record<string, unknown>>, layers: [] as unknown[] }
  const recorded = new Map<string, string>()
  const snapshot = { nodes: options.nodes ?? [], edges: [], shotBindings: options.shotBindings ?? {} }
  const taskRows = Object.entries(options.tasks ?? {}).flatMap(([id, value]) => {
    const task = value as { accountId?: string; output?: unknown; media?: unknown; error?: { message?: string; code?: string; messageKey?: string } }
    return task.accountId === 'acct' ? [{ id, output: task.output, media: task.media, error: task.error?.message, code: task.error?.code, messageKey: task.error?.messageKey }] : []
  })
  const deps = {
    isolatedWatch: options.isolatedWatch,
    db: { select: () => ({ from: () => ({ where: async () => { calls.taskQueries++; return taskRows } }) }) } as never,
    chat: {
      createThread: async (_accountId: string, input: unknown) => { calls.threads.push(input); return { id: `thread_${calls.threads.length}` } },
      createMessage: async (_accountId: string, _userId: string, threadId: string, input: Record<string, unknown>) => { calls.messages.push({ threadId, ...input }); return { id: `msg_${calls.messages.length}` } },
      getMessage: async (_accountId: string, _threadId: string, messageId: string) => options.messages?.[messageId] ?? { parts: [] },
      cancelAssistantMessage: async (_accountId: string, _threadId: string, messageId: string) => { calls.cancelledMessages.push(messageId) },
    },
    chatRepository: {
      listThreads: async () => ({ items: [{ id: 'thread_1' }] }),
      findMessageByClientId: async () => options.messageByClientId ? { id: 'receipt-message', threadId: 'thread_1' } : undefined,
      findAssistantRun: async (input: { accountId: string; runId?: string; userMessageId?: string }) => {
        if (input.userMessageId) return { id: `run_for_${input.userMessageId}`, status: 'queued' }
        const run = options.runs?.[input.runId!]
        return run && (run.accountId ?? 'acct') === input.accountId ? run : undefined
      },
    },
    projects: { createProject: async () => ({ id: 'proj' }), deleteProject: async () => undefined },
    episodes: { createEpisode: async () => ({ id: 'ep', workflowId: 'wf' }), findEpisodeByWorkflow: async () => ({ id: 'ep', durationTargetSeconds: options.targetSeconds }),
      updateEpisode: async (_accountId: string, episodeId: string, input: Record<string, unknown>) => { calls.assetWrites.push({ op: 'episode', episodeId, ...input }) } },
    generationProfiles: {
      resolve: async () => { if (!options.profile) throw new Error('no profile in this harness'); return options.profile },
      setVideoFrame: async (_accountId: string, workflowId: string, aspect: string) => {
        if (aspect === '7:3') throw new HttpError(422, 'GENERATION_PROFILE_MODEL_UNKNOWN', 'Generation profile model or model parameters are invalid.')
        calls.layers.push({ workflowId, aspect })
      },
      upsertLayer: async (_accountId: string, input: Record<string, unknown>) => { calls.layers.push({ upsert: input }); return { item: input } },
      shotContinuity: async () => options.continuity ?? true,
      setShotContinuity: async (_accountId: string, workflowId: string, on: boolean) => { calls.layers.push({ workflowId, continuity: on }) },
      setRealPersonMode: async (_accountId: string, workflowId: string, on: boolean) => {
        if (on && options.realPersonAvailable === false) throw new HttpError(409, 'REAL_PERSON_UNAVAILABLE', 'Real-person mode has no video connection with working media review.')
        calls.layers.push({ workflowId, realPerson: on })
      },
      realPersonMode: async () => options.realPersonOn ?? false,
      realPersonAvailable: async () => options.realPersonAvailable ?? true,
    },
    imageCandidates: { candidates: async () => options.candidates ?? [] },
    imageBindings: { planReceipts: async () => options.receipts ?? new Map(), outcomesForRuns: async () => (options.bindings ?? []).map((row, index) => ({ id: row.id ?? index + 1, ...row })),
      jobState: async (_account: string, id: number) => options.syncStates?.[id] },
    modelRegistry: {} as never,
    documents: { findCurrentDocument: async (_accountId: string, _scope: unknown, docType: string) => docType === 'storyboard' && options.storyboard !== false
      ? { id: 'doc_board', version: 3, content: options.storyboardContent ?? storyboardText, updatedAt: '2026-11-16T08:00:00.000Z' }
      : docType === 'episode_script' ? { id: 'doc_script', version: 2, content: '文案正文', updatedAt: '2026-11-16T07:00:00.000Z' } : undefined,
      getVersion: async (_accountId: string, documentId: string, version: number) => {
        if (documentId === 'doc_script' && version === 1) return { version: 1, content: '最初的文案' }
        throw new HttpError(404, 'STORY_DOCUMENT_VERSION_NOT_FOUND', { fallbackMessage: 'Story document version not found.' })
      },
      listHistory: async () => ({ items: [
        { version: 2, actorType: 'human', authoredAt: '2026-11-16T07:00:00.000Z' }, { version: 1, actorType: 'ai', authoredAt: '2026-11-16T06:00:00.000Z' }] }) },
    assets: {
      listAssets: async () => ({ items: options.assets ?? [{ id: 'asset_1', refKey: 'char_1', name: '她', assetType: 'character',
        variants: [{ id: 'v1', refKey: 'var_char-1-base', title: '通勤装' }, { id: 'v2', refKey: 'var_char-1-2', title: '居家' }], images: [{ variantId: 'v1' }] }] }),
      createAsset: async (_accountId: string, _userId: string, _scope: unknown, input: { name: string; assetType: string }) => { calls.assetWrites.push({ op: 'create', ...input })
        return { id: 'asset_new', refKey: 'prop_1', name: input.name, variants: [{ id: 'v_new', refKey: 'var_prop-1-base' }], images: [] } },
      bindImage: async (_accountId: string, assetId: string, input: Record<string, unknown>) => {
        calls.assetWrites.push({ op: 'bind', assetId, ...input })
        return { images: options.bindingRefused ? [] : [{ ...input, id: 'picture', refKey: 'img_1', updatedAt: 'now' }] }
      },
    },
    episodeAssets: { listLinksForEpisode: async () => options.links ?? [],
      addManualLink: async (_accountId: string, episodeId: string, assetId: string) => { calls.assetWrites.push({ op: 'link', episodeId, assetId }) } },
    styles: { find: async () => ({ version: 4 }) },
    plans: {
      getPlan: async () => ({ id: 'plan', assistantRunId: options.assistantRunId, createdAt: options.planCreatedAt, workflowId: 'wf', accountId: 'acct', chainKey: 'assets.extract', planGraph: { imagePurpose: options.assistantRunId === 'edit' ? 'edit' : 'batch', items: options.planItems ?? [] } }),
      findLatestPlan: async () => ({ id: options.planName ?? 'plan', assistantRunId: options.assistantRunId, createdAt: options.planCreatedAt, workflowId: 'wf', accountId: 'acct', chainKey: 'assets.extract', planGraph: { imagePurpose: options.assistantRunId === 'edit' ? 'edit' : 'batch', items: options.planItems ?? [] } }),
    },
    workflows: {
      prepareRestrictedRuns: async (_accountId: string, _workflowId: string, inputs: { selectedNodeId: string; targetNodeIds?: string[] }[], _mode: boolean,
        project: (canvas: unknown) => { nodes: WorkflowCanvasNode[] }) => {
        const { nodes } = project(snapshot)
        return inputs.map(run => {
          const ids = run.targetNodeIds ?? [run.selectedNodeId]
          return { key: run.selectedNodeId, constraints: {
            semanticHash: JSON.stringify(nodes.filter(node => ids.includes(node.id)).map(node => node.data)),
            nodes: Object.fromEntries(ids.map(id => [id, { credits: 12, model: 'm', usageHash: 'u', usage: 1, metric: 'image' }])),
          } }
        })
      },
      createRun: async (_workflowId: string, input: { selectedNodeId: string; targetNodeIds?: string[] }) => {
        const error = options.createRunError?.(input.selectedNodeId, calls.createdRuns.length)
        if (error && options.recordedBeforeError?.includes(input.selectedNodeId)) recorded.set(input.selectedNodeId, `wfrun_${input.selectedNodeId}`)
        if (error) throw error
        calls.createdRuns.push(input.selectedNodeId); calls.runTargets.push(input.targetNodeIds)
        return { id: `wfrun_${input.selectedNodeId}` }
      },
      findRunByIdempotencyKey: async (_accountId: string, _workflowId: string, key: string) => {
        const id = recorded.get(key.split(':node:')[1] ?? '')
        return id ? { id } : undefined
      },
      getRun: async (runId: string) => { const run = options.workflowRuns?.[runId]; if (!run) throw new Error('not found'); return { id: runId, status: run.status } },
      getRunAccessFacts: async (runId: string) => { const run = options.workflowRuns?.[runId]; if (!run) throw new Error('not found'); return { accountId: run.accountId, workflowId: 'wf' } },
      cancelRun: async (runId: string) => { calls.cancelledRuns.push(runId) },
      listNodeRuntime: async () => options.runtime ?? [],
      listPendingRunNodeIds: async () => options.pendingRunNodes ?? [],
    },
    workflowDefinitions: { findById: async (id: string) => id === 'wf' ? { id: 'wf', accountId: 'acct' } : undefined },
    canvasRooms: { snapshotForWorkflow: async () => snapshot, ensureEmptyWorkflow: async () => undefined },
    tasks: {
      getTask: async (taskId: string) => { calls.taskReads.push(taskId); const task = options.tasks?.[taskId]; if (!task) throw new Error('not found'); return task },
      estimateTaskCost: async () => { if (options.estimateError) throw options.estimateError; return { estimatedCost: 80.004 } },
    },
    compositions: { create: async () => ({ id: 'comp' }), list: async () => [], status: async () => 'succeeded', cancel: async () => undefined },
  }
  return { ports: createProductionPorts(deps as unknown as ProductionAdapterDeps), calls }
}

describe('visual inputs at planning and admission', () => {
  const wedding = () => {
    const names = ['groom', 'bride', 'hall', 'ring', 'flowers', 'cake', 'car']
    const assets = names.map((name, i) => ({
      id: name, name, refKey: 'prop_' + (i + 1), assetType: 'prop',
      variants: [{ id: name, refKey: 'var_' + name, isDefault: true, title: name, stateKey: 'base' }],
      images: [] as Array<{ id: string; refKey: string; mediaObjectId: string; variantId: string; supplied: boolean; isPrimary: boolean }>,
    }))
    const planItems = assets.map(asset => ({
      key: 'item_' + asset.id, title: asset.name, status: 'planned', identity: { kind: 'asset_variant', variantId: asset.id },
      report: { issues: [], adjustments: [] }, edges: [],
      nodes: [{ key: 'node_' + asset.id, nodeType: 'image_generation', title: asset.name, prompt: 'new ' + asset.name, promptMentions: [],
        mediaSlots: [] as unknown[], taskDraft: { kind: 'image_generation', provider: 'p', model: 'm', prompt: 'p', params: {} },
        assetBinding: { storyAssetId: asset.id, variantId: asset.id, refKey: asset.refKey, isPrimary: true } }],
    }))
    const supply = (index: number) => {
      const owner = assets[index]!
      owner.images.push({ id: owner.id, refKey: 'img_' + owner.id, mediaObjectId: 'photo_' + owner.id,
        variantId: owner.id, supplied: true, isPrimary: true })
    }
    const h = harness({ assets, planItems })
    return { ...h, assets, planItems, supply, prepare: h.ports.canvas.prepareAssetRuns! }
  }

  test('explicitly redrawing an uploaded primary is priced as a replacement and ignores a stale supplement', async () => {
    const h = wedding()
    h.supply(0)
    const primary = h.planItems[0]!
    const stale = structuredClone(primary)
    stale.key = 'stale'
    stale.nodes[0]!.key = 'stale_node'
    Object.assign(stale.identity, { renderKey: 'side' })
    Object.assign(stale.nodes[0]!.assetBinding, { isPrimary: false,
      profile: { renderKey: 'side', sourceRevision: 'stale', styleRevision: assetStyleRevision(undefined) } })
    h.planItems.push(stale)
    const only = ['var_groom']
    expect((await h.ports.canvas.estimateAssetImages(session, workspace, { only })).units?.[0]?.count).toBe(0)
    const request = { only, regenerate: only }
    const batch = await h.prepare(session, workspace, request)
    expect(batch.targets).toHaveLength(1)
    expect(batch.targets[0]!.terms.selection.replace).toBe(true)
    expect(batch.targets[0]!.terms.label).toContain('替换主图')
    expect(batch.targets[0]!.terms.charges).toHaveLength(1)
    expect((await h.ports.canvas.estimateAssetImages(session, workspace, request)).units?.[0]?.count).toBe(1)
    expect(primary.nodes[0]!.assetBinding).not.toHaveProperty('replacePrimary')
  })

  test('regeneration cannot turn an edit candidate into a primary or bill a completed candidate twice', async () => {
    const h = wedding()
    h.supply(0)
    const item = h.planItems[0]!
    Object.assign(item.identity, { revision: 'edit' })
    Object.assign(item.report, { adjustments: [{ code: 'image_planned', params: { reason: 'explicit_edit' } }] })
    Object.assign(item.nodes[0]!.assetBinding, { isPrimary: false, request: { operation: 'edit', resultPolicy: 'candidate' } })
    const receipts = new Map<string, string>()
    const { ports } = harness({ assets: h.assets, planItems: [item], assistantRunId: 'edit', receipts })
    const prepare = ports.canvas.prepareAssetRuns!
    const args = { planId: 'plan' }
    await expect(prepare(session, workspace, { ...args, regenerate: ['var_groom'] })).rejects.toMatchObject({ code: 'plan_changed' })
    const batch = await prepare(session, workspace, args)
    expect(batch.targets[0]!.terms.selection.replace).toBe(false)
    expect(batch.targets[0]!.terms.label).toContain('等待采用')
    receipts.set('asset_variant:groom:edit', 'candidate')
    await expect(prepare(session, workspace, args)).rejects.toMatchObject({ code: 'nothing_to_do' })
  })

  test('a remake reuses a dependency supplied after planning and prices only the requested picture', async () => {
    const h = wedding()
    h.supply(0)
    h.supply(1)
    const items = h.planItems.slice(0, 2)
    for (const [i, item] of items.entries()) {
      const reason = i === 0 ? 'missing_inheritance_reference' : 'explicit_remake'
      Object.assign(item.report, { adjustments: [{ code: 'image_planned', params: { reason } }] })
    }
    items[1]!.nodes[0]!.mediaSlots.push({ key: 'base', slot: 'inputImages', order: 0, required: true,
      source: { type: 'plan_node_output', nodeKey: 'node_groom' } })
    const { ports } = harness({ assets: h.assets, planItems: items, assistantRunId: 'edit' })
    const batch = await ports.canvas.prepareAssetRuns!(session, workspace, { planId: 'plan' })
    expect(batch.targets[0]!.terms.charges).toHaveLength(1)
  })

  test('a requested remake is consumed once, even with the previous primary still in the library', async () => {
    const h = wedding()
    const asset = h.assets[0]!
    const item = h.planItems[0]!
    const remake = { ...item, report: { issues: [], adjustments: [{ code: 'image_planned', params: { reason: 'explicit_remake' } }] } }
    const picture = { id: 'old', variantId: asset.id, refKey: 'img_old', mediaObjectId: 'old', isPrimary: true,
      supplied: false, createdAt: '2026-01-01T00:00:00Z' }
    asset.images.push(picture)
    const receipts = new Map<string, string>()
    const { ports } = harness({ assets: [asset], planItems: [remake], receipts, planCreatedAt: '2026-01-02T00:00:00Z' })
    expect((await ports.reader.overview(session, workspace)).imagePlan?.remaining).toBe(1)
    const replacement = { ...picture, id: 'new', refKey: 'img_new', mediaObjectId: 'new', isPrimary: false, createdAt: '2026-01-03T00:00:00Z' }
    asset.images.push(replacement)
    // A later unrelated image cannot satisfy this request.
    expect((await ports.reader.overview(session, workspace)).imagePlan?.remaining).toBe(1)
    receipts.set('asset_variant:groom', 'bound')
    expect((await ports.reader.overview(session, workspace)).imagePlan?.remaining).toBe(0)
    await expect(ports.canvas.prepareAssetRuns!(session, workspace, {})).rejects.toMatchObject({ code: 'nothing_to_do' })
  })

  test('a succeeded canvas task without a linked output needs inspection, a failed render can be retried', async () => {
    const { assets, planItems } = wedding()
    const receipts = new Map<string, string>()
    const runtime = [{ nodeId: 'picture', status: 'succeeded' }]
    const nodes = [{ id: 'picture', position: { x: 0, y: 0 }, data: { nodeType: 'image_generation', config: {
      planItemRef: { planId: 'plan', identityKey: 'asset_variant:groom' } } } }]
    const { ports } = harness({ assets, planItems: planItems.slice(0, 1), runtime, nodes, receipts })
    const read = async () => (await ports.reader.overview(session, workspace)).imagePlan
    expect(await read()).toMatchObject({ remaining: 0, issues: [{ code: 'unavailable' }], canRetry: false })
    await expect(ports.canvas.prepareAssetRuns!(session, workspace, {})).rejects.toMatchObject({ code: 'nothing_to_do' })
    receipts.set('asset_variant:groom', 'sync_failed')
    expect(await read()).toMatchObject({ remaining: 0, issues: [{ code: 'sync_failed' }] })
    receipts.set('asset_variant:groom', 'generation_failed')
    runtime[0]!.status = 'failed'
    expect(await read()).toMatchObject({ remaining: 1, issues: [] })
    expect((await ports.canvas.prepareAssetRuns!(session, workspace, {})).targets).toHaveLength(1)
  })

  test('seven plans, then two supplied primaries and five payable targets, then no batch when all are supplied', async () => {
    const h = wedding()
    const initial = await h.ports.reader.overview(session, workspace)
    expect(initial.imagePlan).toMatchObject({ remaining: 7, ready: 7 })
    expect(visualInputs(initial, session).every(input => !input.available && input.phase === 'planned')).toBe(true)
    const seven = await h.prepare(session, workspace, {})
    h.supply(0)
    h.supply(1)
    await expect(h.prepare(session, workspace, {}, seven.targets.map(t => t.terms))).rejects.toMatchObject({ code: 'plan_changed' })
    const five = await h.prepare(session, workspace, {})
    const charges = five.targets.flatMap(t => t.terms.charges)
    expect(charges).toHaveLength(5)
    expect(charges.map(charge => charge.label).sort()).toEqual(['cake', 'car', 'flowers', 'hall', 'ring'])
    expect(charges.reduce((sum, charge) => sum + charge.credits, 0)).toBe(60)
    expect(five.summary).not.toContain('groom')
    expect(five.summary).not.toContain('bride')
    expect(five.summary).toContain('生成 5 张，已有 2 张')
    expect((await h.ports.reader.overview(session, workspace)).imagePlan?.remaining).toBe(5)
    for (let i = 2; i < 7; i++) h.supply(i)
    expect((await h.ports.reader.overview(session, workspace)).imagePlan?.remaining).toBe(0)
    await expect(h.prepare(session, workspace, {})).rejects.toMatchObject({ code: 'nothing_to_do' })
    expect(h.calls.createdRuns).toEqual([])
  })

  test('the gap and the billable line name the same requested view', async () => {
    const h = wedding()
    const variant = h.assets[0]!.variants[0]!
    Object.assign(variant, { productionContext: { references: [{ renderKey: 'side', title: '侧面', description: '' }] } })
    const item = h.planItems[0]!
    Object.assign(item.identity, { renderKey: 'side' })
    Object.assign(item.nodes[0]!.assetBinding, { profile: { renderKey: 'side', styleRevision: assetStyleRevision(undefined) } })
    const inputs = visualInputs(await h.ports.reader.overview(session, workspace), session)
    expect(inputs.find(input => input.ref === 'var_groom#side')?.label).toBe('groom · 侧面')
    const batch = await h.prepare(session, workspace, { only: ['var_groom#side'] })
    expect(batch.summary).toContain('groom · 侧面')
    expect(batch.targets[0]?.terms.charges[0]?.label).toBe('groom · 侧面')
  })

  test('an edit of a supplied image is a separate named proposal, never the implicit remaining batch', async () => {
    const h = wedding()
    h.supply(0)
    const first = h.planItems[0]!
    const edit = { ...first, identity: { ...first.identity, revision: 'edit' },
      report: { issues: [], adjustments: [{ code: 'image_planned', params: { reason: 'explicit_edit' } }] } }
    const { ports, calls } = harness({ assets: h.assets, planItems: [edit], assistantRunId: 'edit' })
    expect((await ports.reader.overview(session, workspace)).imagePlan).toBeUndefined()
    await expect(ports.canvas.prepareAssetRuns!(session, workspace, {})).rejects.toMatchObject({ code: 'plan_changed' })
    const plan = await ports.canvas.prepareAssetRuns!(session, workspace, { planId: 'plan' })
    expect(plan.targets).toHaveLength(1)
    expect(calls.createdRuns).toEqual([])
  })

  test('a scoped answer selects only requested images, ignores an excluded dependency and preserves other work', async () => {
    const h = wedding()
    const inputs = visualInputs(await h.ports.reader.overview(session, workspace), session)
    const subject = (refs: string[]) => subjectFor(inputs, refs, 'objective')!
    const skipped = recordChoice({}, session, subject(['prop_4']), 'ignore', { gate: 'g1' })
    const uploading = recordChoice(skipped, session, subject(['var_bride']), 'upload', { message: 'm1' })
    const saved = recordChoice(uploading, session, subject(['var_groom', 'prop_3']), 'generate', { gate: 'g2' })
    const scoped = { ...session, packState: () => saved }
    const batch = await h.prepare(scoped, workspace, {})
    expect(batch.targets.flatMap(t => t.terms.charges)).toHaveLength(2)
    expect(batch.summary).toContain('groom')
    expect(batch.summary).toContain('hall')
    expect((await h.prepare(scoped, workspace, { only: ['prop_1', 'prop_7'] })).targets).toHaveLength(1)
    await expect(h.prepare(scoped, workspace, { only: ['prop_7'] })).rejects.toMatchObject({ code: 'nothing_to_do' })
    await expect(h.prepare(scoped, workspace, { only: ['prop_4', 'var_bride'] })).rejects.toMatchObject({ code: 'nothing_to_do' })
    await expect(h.prepare(scoped, workspace, { only: ['var_unknown'] })).rejects.toMatchObject({ code: 'plan_changed' })
    h.planItems[0]!.nodes[0]!.mediaSlots.push({ key: 'base', slot: 'inputImages', order: 0, required: true,
      source: { type: 'plan_node_output', nodeKey: 'node_bride' } })
    expect((await h.ports.reader.overview(scoped, workspace)).imagePlan?.remaining).toBe(1)
    const independent = await h.prepare(scoped, workspace, {})
    expect(independent.targets.flatMap(t => t.terms.charges)).toHaveLength(1)
    expect(independent.summary).toContain('hall')
    h.supply(1)
    expect((await h.prepare(scoped, workspace, {})).targets.flatMap(t => t.terms.charges)).toHaveLength(2)
  })

  test('a failed plan for the requested picture cannot turn into an offer for the other six pictures', async () => {
    const h = wedding()
    const inputs = visualInputs(await h.ports.reader.overview(session, workspace), session)
    const saved = recordChoice({}, session, subjectFor(inputs, ['var_bride'], 'objective')!, 'generate', { gate: 'g' })
    const scoped = { ...session, packState: () => saved }
    h.planItems[1]!.status = 'failed'
    h.planItems[1]!.nodes = []
    const overview = await h.ports.reader.overview(scoped, workspace)
    expect(overview.imagePlan).toMatchObject({ remaining: 0, ready: 6, failed: 1 })
    await expect(h.prepare(scoped, workspace, {})).rejects.toMatchObject({ code: 'nothing_to_do' })
    expect(h.calls.createdRuns).toEqual([])
  })

  test('only a shot that actually depended on a legacy fallback through a keyframe needs recompiling', async () => {
    const source = image('old', 'assets')
    const generated = { ...source, data: { ...source.data, config: { ...source.data.config, assetBinding: { profile: { tags: ['generative-fallback'] } } } } }
    const dependent = { ...video('dep'), data: { ...video('dep').data, mediaSlots: { referenceImages: [{ source: { type: 'node_output', nodeId: 'frame' } }] } } }
    const { ports } = harness({ nodes: [generated, image('frame', 'g', ['old']), dependent, video('other')],
      shotBindings: { 'doc_board:sh_a001': { video: 'dep' }, 'doc_board:sh_a002': { video: 'other' } } })
    const shots = (await ports.reader.overview(session, workspace)).shots
    expect(shots[0]?.staleReasons).toEqual(['reference_changed'])
    expect(shots[1]?.stale).toBeUndefined()
  })

  test('an asset alias resolves to the episode state regardless of shot angles, including when compiled without an image', async () => {
    const h = wedding()
    const asset = h.assets[0]!
    const variant = { id: 'night', refKey: 'var_prop-1-night', isDefault: false, title: '夜晚', stateKey: 'night',
      productionContext: { references: [{ renderKey: 'side', title: '侧面', description: '' }] } }
    asset.variants.push(variant)
    h.supply(0)
    const withoutImage = (id: string, title: string, body: string) => video(id, undefined, {
      shot: shotTextDigest({ title, body }), refs: [{ ref: 'prop_1', media: NO_IMAGE_MEDIA }], style: styleDigest({ version: 4 } as never) })
    const { ports } = harness({ assets: [asset], links: [{ storyAssetId: asset.id, usages: [
      { shotId: 'sh_a001', variantId: 'night', renderKeys: ['side'] }, { shotId: 'sh_a002', variantId: 'groom' },
    ] }], nodes: [withoutImage('first', '清晨地铁站', '画面：站台。'), withoutImage('second', '产品特写', '画面：瓶身。')],
    shotBindings: { 'doc_board:sh_a001': { video: 'first' }, 'doc_board:sh_a002': { video: 'second' } } })
    const shots = (await ports.reader.overview(session, workspace)).shots
    expect(shots[0]?.visualRefs).toEqual(['var_prop-1-night'])
    expect(shots[0]?.stale).toBeUndefined()
    expect(shots[1]?.staleReasons).toEqual(['reference_changed'])
  })
})

describe('production ports over the platform services', () => {
  test('reconciles an accepted chain from its idempotency receipt without creating another message', async () => {
    const { ports, calls } = harness({ messageByClientId: true })
    await expect(ports.chains.reconcile(session, workspace, { chain: 'storyboard', idempotencyKey: 'sess:call-1' })).resolves.toEqual({ runId: 'run_for_receipt-message', status: 'pending' })
    expect(calls.messages).toEqual([])
  })

  test('a missing chain receipt remains unknown and has no write side effect', async () => {
    const { ports, calls } = harness()
    await expect(ports.chains.reconcile(session, workspace, { chain: 'storyboard', idempotencyKey: 'sess:missing' })).resolves.toBeUndefined()
    expect(calls.messages).toEqual([])
  })

  test('the watch queue can revert independently while keeping the same task and billing identity', async () => {
    const { ports, calls } = harness({ isolatedWatch: () => false })
    const items = [{ id: 'scene', mediaObjectId: 'img-1' }]
    await ports.chains.invoke(session, workspace, { chain: 'watch', request: '', intent: { kind: 'watch', items }, idempotencyKey: 'fallback-watch' })
    expect(calls.threads).toEqual([{ ensure: true, workflowId: 'wf', purpose: 'episode' }])
    expect(calls.messages[0]).toMatchObject({ clientMessageId: 'fallback-watch', chainKey: 'production.watch', runIntent: { mode: 'watch_media', items } })
  })

  test('watch has an isolated bounded workflow queue and pins its material', async () => {
    const { ports, calls } = harness()
    const items = [{ id: 'scene', mediaObjectId: 'img-1' }]
    await ports.chains.invoke(session, workspace, { chain: 'watch', request: '', intent: { kind: 'watch', items }, idempotencyKey: 'call-watch' })
    await ports.chains.invoke(session, workspace, { chain: 'assets_revise', request: '修订', intent: { kind: 'revise', assetEdits: ['char_1'], priorImagePlanId: 'plan-1' }, idempotencyKey: 'call-revise' })
    expect(calls.threads).toEqual([{ ensure: true, workflowId: 'wf', purpose: 'production_watch' }, { ensure: true, workflowId: 'wf', purpose: 'episode' }])
    expect(calls.messages[0]).toMatchObject({ clientMessageId: 'call-watch', chainKey: 'production.watch', runIntent: { mode: 'watch_media', items } })
    expect(calls.messages[1]).toMatchObject({ runIntent: { mode: 'revise', assetEdits: ['char_1'], priorImagePlanId: 'plan-1' } })
  })

  test('a capability chain is started as a message in the episode conversation, the person\'s words first and unchanged', async () => {
    const { ports, calls } = harness()
    const started = await ports.chains.invoke(session, workspace, { chain: 'storyboard', request: '  做一条 30 秒的防晒霜广告  ', instruction: '节奏快一点', intent: { kind: 'generate' }, idempotencyKey: 'call_1' })
    expect(started).toEqual({ runId: 'run_for_msg_1' })
    expect(calls.threads[0]).toEqual({ ensure: true, workflowId: 'wf', purpose: 'episode' })
    expect(calls.messages[0]).toMatchObject({
      threadId: 'thread_1', clientMessageId: 'call_1', chainKey: 'writing.storyboard', runIntent: { mode: 'write_episode_storyboard' },
      documentTarget: { docType: 'storyboard', episodeId: 'ep' }, parts: [{ type: 'text', text: '做一条 30 秒的防晒霜广告\n\n补充说明（调用方补充；与上面用户原话不一致时，按用户原话）:\n节奏快一点' }],
    })
  })

  test('the reader opens an earlier version, lists who made each one, and says when one is not there', async () => {
    const { ports } = harness()
    expect(await ports.reader.document(session, workspace, 'script', { offset: 0, limit: 100 })).toEqual(
      { id: 'doc_script', version: 2, currentVersion: 2, text: '文案正文', totalCharacters: 4 })
    expect(await ports.reader.document(session, workspace, 'script', { offset: 0, limit: 100, version: 1, history: true })).toEqual({
      id: 'doc_script', version: 1, currentVersion: 2, text: '最初的文案', totalCharacters: 5,
      versions: [{ version: 2, by: 'person', at: '2026-11-16T07:00:00.000Z' }, { version: 1, by: 'agent', at: '2026-11-16T06:00:00.000Z' }] })
    await expect(ports.reader.document(session, workspace, 'script', { offset: 0, limit: 100, version: 5 })).rejects.toThrow('The script is at v2; there is no v5.')
    await expect(ports.reader.document(session, workspace, 'storyboard', { offset: 0, limit: 100, version: 1 })).rejects.toThrow('storyboard v1 is no longer kept.')
  })

  test('a look at rendered shots runs the review chain with the shots in its intent and no document target', async () => {
    const { ports, calls } = harness()
    await ports.chains.invoke(session, workspace, { chain: 'review', request: '', instruction: 'hair looks stiff', idempotencyKey: 'call_r',
      intent: { kind: 'review', shots: [{ id: 'sh_a', label: '#1 sh_a', mediaObjectId: 'media_a' }] } })
    expect(calls.messages[0]).toMatchObject({ chainKey: 'production.review', runIntent: { mode: 'review_shots', shots: [{ id: 'sh_a', label: '#1 sh_a', mediaObjectId: 'media_a' }] },
      parts: [{ type: 'text', text: '补充说明:\nhair looks stiff' }] })
    expect(calls.messages[0]).not.toHaveProperty('documentTarget')
  })

  test('what the agent makes or changes in its workspace is used by the workspace\'s episode', async () => {
    const { ports, calls } = harness()
    await ports.assets.useImage(session, workspace, { asset: 'var_char-1-2', imageRef: 'media_photo' })
    expect(calls.assetWrites.filter(write => write.op === 'link')).toEqual([{ op: 'link', episodeId: 'ep', assetId: 'asset_1' }])
    await ports.assets.useImage(session, workspace, { name: '同事', type: 'character', imageRef: 'media_c' })
    expect(calls.assetWrites.filter(write => write.op === 'link').at(-1)).toEqual({ op: 'link', episodeId: 'ep', assetId: 'asset_new' })
    // Revision membership is applied by the delegated chain (agent-responder.test.ts), never by a completion probe.
    expect(calls.assetWrites.filter(write => write.op === 'link')).toHaveLength(2)
  })

  test('a script revision from an earlier version carries that version in its run intent', async () => {
    const { ports, calls } = harness()
    await ports.chains.invoke(session, workspace, { chain: 'screenplay', request: '在第 1 版上缩短到 75 秒', intent: { kind: 'revise', baseVersion: 1 }, idempotencyKey: 'call_2' })
    expect(calls.messages[0]).toMatchObject({ runIntent: { mode: 'revise', baseVersion: 1 }, documentTarget: { docType: 'episode_script', episodeId: 'ep' },
      parts: [{ type: 'text', text: '在第 1 版上缩短到 75 秒' }] })
  })

  test('attached files travel as the chain message\'s own parts; an image edit carries its pictures and replace rule', async () => {
    const { ports, calls } = harness()
    await ports.chains.invoke(session, workspace, { chain: 'assets_revise', request: '用这张脸', intent: { kind: 'revise' }, idempotencyKey: 'call_a',
      attachments: [{ mediaObjectId: 'media_face', name: 'face.png', kind: 'image' }, { mediaObjectId: 'media_doc', name: 'brief.pdf', kind: 'file' }] })
    expect(calls.messages[0]).toMatchObject({ parts: [{ type: 'text', text: '用这张脸' }, { type: 'image', mediaObjectId: 'media_face', alt: 'face.png' }, { type: 'file', mediaObjectId: 'media_doc', name: 'brief.pdf' }] })
    await ports.chains.invoke(session, workspace, { chain: 'assets_revise', request: '换标签', idempotencyKey: 'call_e',
      intent: { kind: 'edit_image', target: 'var_prop-1-base', sources: [{ kind: 'current', role: 'base' }, { kind: 'media', ref: 'media_label', role: 'reference', note: '配色' }], replace: true } })
    expect(calls.messages[1]).toMatchObject({ runIntent: { mode: 'edit_asset_image', target: 'var_prop-1-base', replace: true,
      sources: [{ kind: 'current', role: 'base' }, { kind: 'media', ref: 'media_label', role: 'reference', note: '配色' }] } })
  })

  test('a declared re-division reaches the storyboard chain', async () => {
    const { ports, calls } = harness()
    await ports.chains.invoke(session, workspace, { chain: 'storyboard', request: '镜头内切', intent: { kind: 'generate', redivide: true }, idempotencyKey: 'call_r1' })
    await ports.chains.invoke(session, workspace, { chain: 'storyboard', request: '', intent: { kind: 'generate' }, idempotencyKey: 'call_r2' })
    expect(calls.messages.map(message => message.runIntent)).toEqual([
      { mode: 'write_episode_storyboard', skipReview: true, documentOnly: true, redivide: true }, { mode: 'write_episode_storyboard', skipReview: true, documentOnly: true },
    ])
  })

  test('the style chain talks in the project\'s style conversation, and an empty request falls back to the chain\'s own wording', async () => {
    const { ports, calls } = harness()
    await ports.chains.invoke(session, workspace, { chain: 'style', request: '', intent: { kind: 'generate' }, idempotencyKey: 'call_2' })
    expect(calls.threads[0]).toEqual({ ensure: true, projectId: 'proj', purpose: 'series_style' })
    expect(calls.messages[0]).toMatchObject({ chainKey: 'style.bind', runIntent: { mode: 'generate' }, parts: [{ type: 'text', text: '为这条视频设定画面风格。' }] })
    expect(calls.messages[0]).not.toHaveProperty('documentTarget')
    await ports.chains.invoke(session, workspace, { chain: 'shot_revise', request: '第二镜换成窗边', intent: { kind: 'revise', targetIds: ['sh_a002'] }, idempotencyKey: 'call_3' })
    expect(calls.messages[1]).toMatchObject({ chainKey: 'production.storyboard_to_video', runIntent: { mode: 'revise', targetIds: ['sh_a002'] } })
  })

  test('a replaced image candidate changes the review identity independently of the catalogue and listing order', async () => {
    const candidates = ['a', 'b'].map(id => ({ id, variantId: 'v1', mediaObjectId: 'media_' + id, createdAt: '2026-01-01' }))
    const { ports } = harness({ candidates })
    const read = async () => (await ports.reader.overview(session, workspace)).assets[0]!
    const before = await read()
    expect(before.states[0]!.candidates).toBe(2)
    candidates.reverse()
    expect((await read()).mediaDigest).toBe(before.mediaDigest)
    candidates[0]!.mediaObjectId = 'media_new'
    const after = await read()
    expect(after.sourceDigest).toBe(before.sourceDigest)
    expect(after.mediaDigest).not.toBe(before.mediaDigest)
    expect(after.states[0]!.candidates).toBe(2)
  })

  test('the workspace and the outcome expose the same partial image plan without upstream diagnostics', async () => {
    const planItems = Array.from({ length: 28 }, (_, index) => {
      const ready = index < 24
      return { key: 'key-' + index, title: 'State ' + index, status: ready ? 'planned' : index === 27 ? 'blocked' : 'failed',
        identity: { kind: 'asset_variant', variantId: 'v' + index }, nodes: ready ? [{ nodeType: 'image_generation' }] : [],
        report: { adjustments: [], blockedRefs: [], issues: ready ? [] : [{ severity: 'error', code: 'image_plan_generation_failed',
          message: 'private upstream detail', params: { errorCode: index === 26 ? 'not a safe code' : 'AI_PROVIDER_UNAVAILABLE', debug: 'secret header' } }] } }
    })
    const { ports } = harness({ planItems, runs: { run: { id: 'run', threadId: 't', assistantMessageId: 'a', status: 'succeeded' } },
      messages: { a: { parts: [{ type: 'asset_changes', applied: [], rejected: [] },
        { type: 'plan', chainKey: 'assets.extract', planId: 'plan', itemCount: 28, blockedCount: 1, failedCount: 3 }] } } })
    const outcome = await ports.chains.outcome(session, 'run')
    const overview = await ports.reader.overview(session, workspace)
    for (const summary of [outcome.imagePlan, overview.imagePlan]) {
      expect(summary).toMatchObject({ planId: 'plan', total: 28, ready: 24, failed: 3, blocked: 1 })
      expect(summary?.issues.map(issue => issue.title)).toEqual(['State 24', 'State 25', 'State 26', 'State 27'])
      expect(summary?.issues[0]?.errorCode).toBe('AI_PROVIDER_UNAVAILABLE')
      expect(summary?.issues[2]?.errorCode).toBeUndefined()
      expect(JSON.stringify(summary)).not.toMatch(/private upstream|secret header|not a safe/)
    }
  })

  test('a finished chain reports what it committed; a proposal, an error part and a cancelled run are told apart', async () => {
    const run = (status: string, messageId: string, extra: Record<string, unknown> = {}) => ({ id: messageId, threadId: 't', assistantMessageId: messageId, status, ...extra })
    const { ports } = harness({
      runs: {
        ok: run('succeeded', 'm_ok', { documentTarget: { docType: 'storyboard' } }), proposal: run('succeeded', 'm_proposal'),
        sync: run('succeeded', 'm_sync', { documentTarget: { docType: 'storyboard' } }), errored: run('succeeded', 'm_error'), dead: run('failed', 'm_dead', { errorDebugMessage: 'upstream closed' }), stopped: run('cancelled', 'm_stopped'),
        foreign: { ...run('succeeded', 'm_ok'), accountId: 'someone_else' },
        refused: run('failed', 'm_refused', { errorCode: 'CHAT_ASSISTANT_RESPONSE_FAILED', errorDebugMessage: 'Shot 1: No supported video input mode was available for this item.' }),
        upstream: run('failed', 'm_upstream', { errorCode: 'AI_PROVIDER_UNAVAILABLE', errorDebugMessage: 'relay.example 502 from channel 7' }),
      },
      messages: {
        m_ok: { parts: [{ type: 'text', text: '分镜已写好。' }, { type: 'document', text: 'x'.repeat(640), landing: { kind: 'committed', documentId: 'doc_board', fromVersion: 2, toVersion: 3 } },
          { type: 'plan', planId: 'plan_1', itemCount: 6, blockedCount: 1, failedCount: 0, warningCount: 2 }, { type: 'style_change', toVersion: 5 }] },
        m_proposal: { parts: [{ type: 'document', text: 'y', landing: { kind: 'proposal', documentId: 'doc_board', proposalId: 'p1', baseVersion: 2 } }] },
        m_sync: { parts: [{ type: 'document', text: 'synced', videoSync: { planId: 'plan_sync', items: [{ status: 'planned', report: { issues: [{ code: 'source_reference_omitted', severity: 'warning', params: {} }] } }], expectedBindings: [], documentId: 'doc_board', workflowId: 'wf', baseVersion: 3 }, videoFailures: [{ shot: 2, reason: 'invalid ref', repairAttempts: 0 }] }] },
        m_error: { parts: [{ type: 'text', text: '写到一半' }, { type: 'error', message: '模型拒绝了这段内容' }] },
        m_dead: { parts: [] }, m_stopped: { parts: [{ type: 'text', text: '已停止' }] },
        m_refused: { parts: [{ type: 'error', message: 'The assistant could not complete this response.' }] },
        m_upstream: { parts: [{ type: 'error', message: 'The AI service is unavailable.' }] },
      },
    })
    expect(await ports.chains.outcome(session, 'ok')).toEqual({ status: 'succeeded', text: '分镜已写好。',
      document: { id: 'doc_board', version: 3, characters: 640, kind: 'storyboard' }, plan: { planId: 'plan_1', items: 6, blocked: 1, failed: 0, warnings: 2 }, styleVersion: 5 })
    expect(await ports.chains.outcome(session, 'sync')).toMatchObject({ status: 'succeeded', plan: { planId: 'plan_sync', items: 2, blocked: 0, failed: 1, warnings: 1 } })
    const proposal = await ports.chains.outcome(session, 'proposal')
    expect(proposal).not.toHaveProperty('document')
    expect(proposal.needs).toContain('kept as a proposal')
    expect(await ports.chains.outcome(session, 'errored')).toEqual({ status: 'failed', text: '写到一半', error: '模型拒绝了这段内容' })
    expect(await ports.chains.outcome(session, 'dead')).toEqual({ status: 'failed', text: '', error: 'upstream closed' })
    // The platform's own refusal carries its reason; a provider failure keeps to the public message and its code, never the upstream's words.
    expect(await ports.chains.outcome(session, 'refused')).toEqual({ status: 'failed', text: '', error: 'The assistant could not complete this response. — Shot 1: No supported video input mode was available for this item.' })
    expect(await ports.chains.outcome(session, 'upstream')).toEqual({ status: 'failed', text: '', error: 'The AI service is unavailable. — AI_PROVIDER_UNAVAILABLE' })
    expect(await ports.chains.outcome(session, 'stopped')).toEqual({ status: 'cancelled', text: '已停止' })
    // A run of another account does not exist as far as this session is concerned.
    expect(await ports.chains.outcome(session, 'foreign')).toMatchObject({ status: 'failed', error: 'The run no longer exists.' })
    expect(await ports.chains.status(session, 'foreign')).toBe('failed')
    expect(await ports.chains.status(session, 'ok')).toBe('succeeded')
  })

  test('the overview derives each shot from its binding, the node\'s latest task, and that task\'s result', async () => {
    const { ports, calls } = harness({
      nodes: [video('n1', 'g1'), { id: 'g1', data: { nodeType: 'flow_group' } }, video('n2'), video('n3')],
      shotBindings: { 'doc_board:sh_a001': { video: 'n1', group: 'g1' }, 'doc_board:sh_a002': { video: 'n2' }, 'doc_board:sh_a003': { video: 'n3' }, 'doc_board:sh_a004': { video: 'deleted' }, 'other_doc:sh_a001': { video: 'n2' } },
      runtime: [{ nodeId: 'n1', status: 'succeeded', latestTaskId: 't1' }, { nodeId: 'n2', status: 'running', latestTaskId: 't2' }, { nodeId: 'n3', status: 'failed', latestTaskId: 't3' }],
      tasks: {
        t1: { accountId: 'acct', status: 'succeeded', output: { resources: [{ kind: 'image', mediaObjectId: 'cover' }, { kind: 'video', mediaObjectId: 'media_1' }] } },
        t3: { accountId: 'acct', status: 'failed', error: { message: '画面包含未备案的真人面部', code: 'InputImageSensitiveContentDetected.PrivacyInformation' } },
      },
    })
    const overview = await ports.reader.overview(session, workspace)
    expect(overview.shots).toEqual([
      { id: 'sh_a001', index: 1, title: '清晨地铁站', inputDigest: expect.any(String), target: 'g1', node: 'n1', status: 'succeeded', videoMediaObjectId: 'media_1', unreferenced: true },
      { id: 'sh_a002', index: 2, title: '产品特写', inputDigest: expect.any(String), target: 'n2', node: 'n2', status: 'running', phase: 'queued', unreferenced: true },
      { id: 'sh_a003', index: 3, title: '挤地铁', inputDigest: expect.any(String), target: 'n3', node: 'n3', status: 'failed', error: '画面包含未备案的真人面部', rejection: 'real_person', unreferenced: true },
      // A binding to a node that is gone reads as not compiled.
      { id: 'sh_a004', index: 4, title: '收尾', status: 'not_compiled', unreferenced: true },
    ])
    expect(overview).toMatchObject({ script: { id: 'doc_script', version: 2, characters: 4 }, storyboard: { id: 'doc_board', version: 3 }, style: { version: 4 },
      assets: [{ ref: 'char_1', name: '她', type: 'character', states: [{ ref: 'var_char-1-base', title: '通勤装', images: 1 }, { ref: 'var_char-1-2', title: '居家', images: 0 }] }] })
    expect(overview).not.toHaveProperty('finalCut')
    // Finished task facts are fetched in one account-scoped query, not one query per shot.
    expect(calls.taskQueries).toBe(1)
    await ports.reader.overview(session, workspace)
    expect(calls.taskQueries).toBe(2)
  })

  test('a continued shot says what it continues, and when it rendered from an earlier version of that shot (design 36)', async () => {
    const content = ['#shot 1 [sh_a001] - 站台', 'duration: 4s', '---', '画面：站台。', '',
      '#shot 2 [sh_a002] - 进站', 'duration: 4s', '接续: sh_a001｜同一个跟拍镜头', '---', '画面：进站。'].join('\n')
    const options = (continuity: boolean) => ({ storyboardContent: content, continuity,
      nodes: [video('n1'), video('n2')], shotBindings: { 'doc_board:sh_a001': { video: 'n1' }, 'doc_board:sh_a002': { video: 'n2' } },
      runtime: [{ nodeId: 'n1', status: 'succeeded', latestTaskId: 't1_new' }, { nodeId: 'n2', status: 'succeeded', latestTaskId: 't2' }],
      tasks: {
        t1_new: { accountId: 'acct', status: 'succeeded', output: { resources: [{ kind: 'video', mediaObjectId: 'media_1b' }] } },
        t2: { accountId: 'acct', status: 'succeeded', output: { resources: [{ kind: 'video', mediaObjectId: 'media_2' }] },
          media: { referenceImages: [{ source: { type: 'node_output', nodeId: 'n1', taskId: 't1_old' } }] } },
      } })
    const on = await harness(options(true)).ports.reader.overview(session, workspace)
    expect(on.continuity).toBe(true)
    expect(on.shots.find(shot => shot.id === 'sh_a002')).toMatchObject({ continues: { shot: 'sh_a001', basis: '同一个跟拍镜头' }, continuedFromEarlierVersion: true })
    const off = await harness(options(false)).ports.reader.overview(session, workspace)
    expect(off.continuity).toBe(false)
    expect(off.shots.find(shot => shot.id === 'sh_a002')).not.toHaveProperty('continues')
    expect(off.shots.find(shot => shot.id === 'sh_a002')).not.toHaveProperty('continuedFromEarlierVersion')
  })

  test('a continuation a run has yet to start waits for the shot it continues; one rendered before continuing says so (design 38)', async () => {
    const content = ['#shot 1 [sh_a001] - 站台', 'duration: 4s', '---', '画面：站台。', '',
      '#shot 2 [sh_a002] - 进站', 'duration: 4s', '接续: sh_a001｜同一个跟拍镜头', '---', '画面：进站。'].join('\n')
    const base = { storyboardContent: content, continuity: true,
      nodes: [video('n1'), video('n2')], shotBindings: { 'doc_board:sh_a001': { video: 'n1' }, 'doc_board:sh_a002': { video: 'n2' } },
      tasks: {
        t1: { accountId: 'acct', status: 'succeeded', output: { resources: [{ kind: 'video', mediaObjectId: 'media_1' }] } },
        t2: { accountId: 'acct', status: 'succeeded', output: { resources: [{ kind: 'video', mediaObjectId: 'media_2' }] }, media: { referenceImages: [] } },
      } }
    const waiting = await harness({ ...base, pendingRunNodes: ['n2'],
      runtime: [{ nodeId: 'n1', status: 'running', latestTaskId: 't1_next', latestSucceededTaskId: 't1' }, { nodeId: 'n2', status: 'succeeded', latestTaskId: 't2' }] }).ports.reader.overview(session, workspace)
    expect(waiting.shots.find(shot => shot.id === 'sh_a002')).toMatchObject({ status: 'running', waitingFor: 'sh_a001', waitingForIndex: 1 })
    const before = await harness({ ...base,
      runtime: [{ nodeId: 'n1', status: 'succeeded', latestTaskId: 't1' }, { nodeId: 'n2', status: 'succeeded', latestTaskId: 't2' }] }).ports.reader.overview(session, workspace)
    expect(before.shots.find(shot => shot.id === 'sh_a002')).toMatchObject({ status: 'succeeded', renderedWithoutContinuation: true })
    expect(before.shots.find(shot => shot.id === 'sh_a002')).not.toHaveProperty('waitingFor')
  })

  test('marks only the shot whose own inputs changed out of date', async () => {
    const style = styleDigest({ version: 4 } as never)
    const { ports } = harness({
      nodes: [
        video('edited', undefined, { shot: shotTextDigest({ body: '画面：旧站台。', title: '清晨地铁站' }), refs: [], ...(style ? { style } : {}) }),
        video('current', undefined, { shot: shotTextDigest({ body: '画面：瓶身。', title: '产品特写' }), refs: [], ...(style ? { style } : {}) }),
        video('restyled', undefined, { shot: shotTextDigest({ body: '画面：车厢。', title: '挤地铁' }), refs: [], style: 'old-style' }),
        // A node compiled before inputs were recorded has nothing to compare and is never reported.
        video('legacy'),
      ],
      shotBindings: { 'doc_board:sh_a001': { video: 'edited' }, 'doc_board:sh_a002': { video: 'current' }, 'doc_board:sh_a003': { video: 'restyled' }, 'doc_board:sh_a004': { video: 'legacy' } },
    })
    const overview = await ports.reader.overview(session, workspace)
    expect(overview.shots.find(shot => shot.id === 'sh_a001')).toMatchObject({ status: 'ready', stale: true, staleReasons: ['shot_changed'] })
    expect(overview.shots.find(shot => shot.id === 'sh_a002')).not.toHaveProperty('stale')
    expect(overview.shots.find(shot => shot.id === 'sh_a003')).toMatchObject({ stale: true, staleReasons: ['style_changed'] })
    expect(overview.shots.find(shot => shot.id === 'sh_a004')).not.toHaveProperty('stale')
  })

  test('the target length is the episode\'s own duration target, read and written through the studio\'s service', async () => {
    const { ports, calls } = harness({ targetSeconds: 30 })
    expect((await ports.reader.overview(session, workspace)).targetSeconds).toBe(30)
    // Without a resolvable generation profile there is simply no model fact; nothing else is affected.
    expect(await ports.reader.overview(session, workspace)).not.toHaveProperty('video')
    expect(await harness().ports.reader.overview(session, workspace)).not.toHaveProperty('targetSeconds')
    await ports.workspaces.setTargetLength(session, workspace, 45)
    expect(calls.assetWrites).toEqual([{ op: 'episode', episodeId: 'ep', durationTargetSeconds: 45 }])
  })

  test('a task of another account contributes nothing to the overview', async () => {
    const { ports } = harness({
      nodes: [video('n1')], shotBindings: { 'doc_board:sh_a001': { video: 'n1' } }, runtime: [{ nodeId: 'n1', status: 'succeeded', latestTaskId: 't1' }],
      tasks: { t1: { accountId: 'someone_else', status: 'succeeded', output: { resources: [{ kind: 'video', mediaObjectId: 'not_yours' }] } } },
    })
    expect((await ports.reader.overview(session, workspace)).shots[0]).toEqual({ id: 'sh_a001', index: 1, title: '清晨地铁站', inputDigest: expect.any(String), target: 'n1', node: 'n1', status: 'succeeded', unreferenced: true })
  })

  test('reference images run as one section run, holding only what is pending, in dependency order', async () => {
    const nodes = [{ id: 'sec', data: { nodeType: 'flow_group' } }, image('a', 'sec'), image('b', 'sec', ['a']), image('c', 'sec')]
    const fresh = harness({ nodes })
    expect(await fresh.ports.canvas.runAssetImages(session, workspace, { sectionId: 'sec', nodeIds: ['a', 'b', 'c'], idempotencyKey: 'test:fresh' })).toEqual({ runIds: ['wfrun_sec'], deferred: 0, deferredNodeIds: [], rendering: 3 })
    expect(fresh.calls.runTargets).toEqual([['a', 'b', 'c']])
    // `c` is done and `a` failed: `a` and `b` (which reads `a`) run together, `c` is left alone.
    const partial = harness({ nodes, runtime: [{ nodeId: 'c', status: 'succeeded' }, { nodeId: 'a', status: 'failed' }] })
    expect(await partial.ports.canvas.runAssetImages(session, workspace, { sectionId: 'sec', nodeIds: ['a', 'b', 'c'], idempotencyKey: 'test:partial' })).toEqual({ runIds: ['wfrun_sec'], deferred: 0, deferredNodeIds: [], rendering: 2 })
    expect(partial.calls.runTargets).toEqual([['a', 'b']])
    const busy = harness({ nodes, runtime: [{ nodeId: 'a', status: 'running' }, { nodeId: 'b', status: 'queued' }, { nodeId: 'c', status: 'succeeded' }] })
    expect(await busy.ports.canvas.runAssetImages(session, workspace, { sectionId: 'sec', nodeIds: ['a', 'b', 'c'], idempotencyKey: 'test:busy' })).toEqual({ runIds: [], deferred: 2, deferredNodeIds: ['a', 'b'] })
    expect(busy.calls.createdRuns).toHaveLength(0)
  })

  test('a supplied image is bound to the asset it names, or to a new asset; a wrong name changes nothing', async () => {
    const { ports, calls } = harness()
    expect(await ports.assets.useImage(session, workspace, { asset: 'var_char-1-2', imageRef: 'media_photo' })).toEqual({ assetRef: 'char_1', assetName: '她', stateRef: 'var_char-1-2', created: false, selection: expect.any(String), picture: expect.any(String) })
    expect(calls.assetWrites).toEqual([{ op: 'bind', assetId: 'asset_1', mediaObjectId: 'media_photo', variantId: 'v2', isPrimary: true }, { op: 'link', episodeId: 'ep', assetId: 'asset_1' }])
    // By ref of the asset itself, the image goes to its first state.
    await ports.assets.useImage(session, workspace, { asset: 'char_1', imageRef: 'media_photo' })
    expect(calls.assetWrites.at(-2)).toMatchObject({ op: 'bind', variantId: 'v1' })
    expect(await ports.assets.useImage(session, workspace, { name: '无糖气泡水', type: 'prop', description: '薄荷绿罐装', imageRef: 'media_can' })).toEqual({ assetRef: 'prop_1', assetName: '无糖气泡水', stateRef: 'var_prop-1-base', created: true, selection: expect.any(String), picture: expect.any(String) })
    expect(calls.assetWrites.slice(-3)).toEqual([
      { op: 'create', assetType: 'prop', name: '无糖气泡水', aliases: [], attributes: {}, description: '薄荷绿罐装' },
      { op: 'bind', assetId: 'asset_new', mediaObjectId: 'media_can', variantId: 'v_new', isPrimary: true },
      { op: 'link', episodeId: 'ep', assetId: 'asset_new' }])
    const before = calls.assetWrites.length
    expect(await ports.assets.useImage(session, workspace, { asset: 'char_9', imageRef: 'media_photo' })).toMatchObject({ problem: expect.stringContaining('No asset "char_9"') })
    expect(await ports.assets.useImage(session, workspace, { asset: 'char_9', name: '她', type: 'character', imageRef: 'media_photo' })).toMatchObject({ problem: expect.stringContaining('No asset "char_9"') })
    expect(await ports.assets.useImage(session, workspace, { asset: 'char_1', state: 'var_char-1-9', imageRef: 'media_photo' })).toMatchObject({ problem: expect.stringContaining('no state') })
    expect(calls.assetWrites).toHaveLength(before)
  })

  test('a library no-op cannot create proof of a different primary', async () => {
    const h = harness({ bindingRefused: true })
    expect(await h.ports.assets.useImage(session, workspace, { asset: 'char_1', imageRef: 'media_wrong' }))
      .toMatchObject({ problem: expect.stringContaining('not selected') })
    expect(h.calls.assetWrites.some(row => row.op === 'link')).toBe(false)
  })

  test('a duplicate display name cannot select an arbitrary primary for an upload', async () => {
    const h = harness({ assets: ['first', 'second'].map(refKey => ({ id: refKey, refKey, name: '主人公', variants: [], images: [] })) })
    expect(await h.ports.assets.useImage(session, workspace, { name: '主人公', imageRef: 'media', type: 'character' }))
      .toMatchObject({ problem: expect.stringContaining('ambiguous') })
    expect(h.calls.assetWrites).toEqual([])
  })

  test('an image named to be rendered again runs although it has finished output, and one that is busy is left alone', async () => {
    const nodes = [{ id: 'sec', data: { nodeType: 'flow_group' } }, image('a', 'sec'), image('b', 'sec'), image('c', 'sec')]
    const { ports, calls } = harness({ nodes, runtime: [{ nodeId: 'a', status: 'succeeded' }, { nodeId: 'b', status: 'succeeded' }, { nodeId: 'c', status: 'running' }] })
    expect(await ports.canvas.runAssetImages(session, workspace, { sectionId: 'sec', nodeIds: ['a', 'b', 'c'], idempotencyKey: 'test:again', again: ['a', 'c'] })).toEqual({ runIds: ['wfrun_sec'], deferred: 1, deferredNodeIds: ['c'], rendering: 1 })
    expect(calls.runTargets).toEqual([['a']])
  })

  test('an image planned for an earlier description of its state is left out: it would draw the old look', async () => {
    const item = (variantId: string, sourceRevision?: string) => ({ key: `asset-${variantId}`, title: variantId, status: 'planned', identity: { kind: 'asset_variant', variantId },
      report: { issues: [], adjustments: [] }, edges: [], nodes: [{ key: `node-${variantId}`, nodeType: 'image_generation', title: variantId, prompt: 'p', promptMentions: [], mediaSlots: [],
        taskDraft: { kind: 'image_generation', provider: 'p', model: 'm', prompt: 'p', params: {} },
        assetBinding: { storyAssetId: 'asset_1', variantId, refKey: 'char_1', isPrimary: true, profile: { renderKey: 'object_anchor', styleRevision: assetStyleRevision(undefined), ...(sourceRevision ? { sourceRevision } : {}) } } }] })
    const selected = item('v2')
    const options = { planName: 'plan', runtime: [] as unknown[], planItems: [item('v1', 'asset-v1-written-before-the-change'), selected] }
    const { ports, calls } = harness(options)
    expect(await ports.canvas.estimateAssetImages(session, workspace, { planId: 'plan' })).toEqual({ credits: 80, units: [{ label: '参考图', count: 1 }] })
    // B15. Only a fresh, unspecified request may use the latest plan. The next checks use the stored plan id.
    const prepare = ports.canvas.prepareAssetRuns!
    const first = await prepare(session, workspace, {})
    expect(first.summary).toContain('var_char-1-base')
    const terms = first.targets.map(target => target.terms)
    expect(terms).toMatchObject([{ key: 'asset_section_ep', selection: { planId: 'plan', replace: false }, charges: [{ credits: 12 }] }])
    await expect(first.withoutRunning!([terms[0]!.charges[0]!.key])).rejects.toMatchObject({ code: 'already_running' })
    options.planName = 'new-plan'
    expect((await prepare(session, workspace, {}, terms)).targets[0]!.terms).toEqual(terms[0]!)
    await expect(prepare(session, workspace, { planId: 'other' })).rejects.toMatchObject({ code: 'plan_changed' })
    await expect(prepare(session, workspace, { regenerate: ['bad-state'] })).rejects.toMatchObject({ code: 'plan_changed' })
    // B16. Changing the plan in place also invalidates the original terms, even if the price stays equal.
    Object.assign(selected.nodes[0]!.assetBinding, { replacePrimary: true })
    expect((await prepare(session, workspace, {}, terms)).targets[0]!.terms.semanticHash).not.toBe(terms[0]!.semanticHash)
    options.runtime.push({ nodeId: terms[0]!.charges[0]!.key, status: 'running' })
    expect((await prepare(session, workspace, {}, terms)).targets[0]!.skip).toBe('already_running')
    expect(calls.createdRuns).toEqual([])
  })

  test('the generation settings chosen when starting become the new canvas\'s own; real-person mode is switched alone, or refused with the reason', async () => {
    const { ports, calls } = harness()
    const videoDefaults = { providerName: 'volcengine', model: 'seedance', aspectRatio: '9:16', resolution: '720p', defaultDurationSeconds: 5, characterImageFallback: false, params: {} }
    await ports.workspaces.provision(session, { videoDefaults: videoDefaults as never, realPersonMode: true })
    expect(calls.layers).toContainEqual({ upsert: { scope: { type: 'workflow', id: 'wf' }, imageDefaults: null, videoDefaults, realPersonMode: true, shotContinuity: null } })
    // Shot continuity chosen alone before starting is the new canvas's own as well (design 36).
    const continuityOff = harness()
    await continuityOff.ports.workspaces.provision(session, { shotContinuity: false })
    expect(continuityOff.calls.layers).toContainEqual({ upsert: expect.objectContaining({ scope: { type: 'workflow', id: 'wf' }, shotContinuity: false }) })
    const plain = harness()
    await plain.ports.workspaces.provision(session, {})
    expect(plain.calls.layers).toEqual([])
    await ports.workspaces.setRealPersonMode(session, workspace, true)
    expect(calls.layers).toContainEqual({ workflowId: 'wf', realPerson: true })
    const refused = await harness({ realPersonAvailable: false }).ports.workspaces.setRealPersonMode(session, workspace, true).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(ToolRejectedError)
    expect(String((refused as Error).message)).toContain('REAL_PERSON_UNAVAILABLE')
  })

  test('an estimate prices the video nodes behind the targets and rounds to cents', async () => {
    const { ports } = harness({ nodes: [{ id: 'g1', data: { nodeType: 'flow_group' } }, video('n1', 'g1'), video('n2'), video('n3')] })
    expect(await ports.canvas.estimate(session, workspace, ['g1', 'n2'])).toEqual({ credits: 160.01, units: [{ label: '镜头视频', count: 2 }] })
  })

  test('a canvas run of another account is neither reported nor cancelled', async () => {
    const { ports, calls } = harness({ workflowRuns: { mine: { accountId: 'acct', status: 'running' }, done: { accountId: 'acct', status: 'succeeded' }, theirs: { accountId: 'someone_else', status: 'running' } } })
    expect(await ports.canvas.runStatus(session, 'mine')).toBe('pending')
    expect(await ports.canvas.runStatus(session, 'done')).toBe('succeeded')
    expect(await ports.canvas.runStatus(session, 'theirs')).toBe('failed')
    expect(await ports.canvas.runStatus(session, 'gone')).toBe('failed')
    await ports.canvas.cancelRun(session, 'theirs')
    await ports.canvas.cancelRun(session, 'mine')
    expect(calls.cancelledRuns).toEqual(['mine'])
  })

  test('agent chain runs skip the advisory review report', async () => {
    const { ports, calls } = harness()
    await ports.chains.invoke(session, workspace, { chain: 'storyboard', request: '写分镜', intent: { kind: 'generate' }, idempotencyKey: 'call_r' })
    expect(calls.messages[0]).toMatchObject({ runIntent: { mode: 'write_episode_storyboard', skipReview: true } })
  })

  test('B17: checking a transient failure cannot publish a replacement chain message', async () => {
    const failed = (id: string, clientId: string) => ({ id, threadId: 't', assistantMessageId: `a_${id}`, userMessageId: `u_${id}`, status: 'failed', errorCode: 'AI_PROVIDER_NETWORK',
      chainKey: 'writing.storyboard', runIntent: { mode: 'write_episode_storyboard', skipReview: true }, documentTarget: { docType: 'storyboard', episodeId: 'ep' }, clientId })
    const { ports, calls } = harness({
      runs: { net: failed('net', 'call_9'), again: failed('again', 'call_9:retry'), refused: { ...failed('refused', 'call_8'), errorCode: 'CHAT_ASSISTANT_RESPONSE_FAILED' } },
      messages: { u_net: { clientMessageId: 'call_9', parts: [{ type: 'text', text: '写分镜' }, { type: 'image', mediaObjectId: 'media_face', alt: 'face.png' }] }, u_again: { clientMessageId: 'call_9:retry', parts: [{ type: 'text', text: '写分镜' }] },
        u_refused: { clientMessageId: 'call_8', parts: [{ type: 'text', text: '写分镜' }] } },
    })
    for (let probe = 0; probe < 3; probe++) {
      expect(await ports.chains.status(session, 'net')).toBe('failed')
      expect((await ports.chains.outcome(session, 'net')).status).toBe('failed')
    }
    expect(await ports.chains.status(session, 'again')).toBe('failed')
    expect(await ports.chains.status(session, 'refused')).toBe('failed')
    expect(await ports.chains.retry(session, 'net')).toBeUndefined()
    expect(calls.messages).toHaveLength(0)
    expect(await ports.chains.retry(session, 'again')).toBeUndefined()
    expect(await ports.chains.retry(session, 'refused')).toBeUndefined()
    expect(calls.messages).toHaveLength(0)
    expect(calls.threads).toHaveLength(0)
  })

  test('a model that stayed silent until our own wait ran out is not sent again, and the agent is told what happened', async () => {
    const silent = (id: string, clientId: string, phase: string) => ({ id, threadId: 't', assistantMessageId: `a_${id}`, userMessageId: `u_${id}`, status: 'failed', errorCode: 'AI_PROVIDER_TIMEOUT',
      errorParams: { phase, elapsedMs: 600_000, failureSource: 'local_timeout', requestOutcome: 'unknown' }, chainKey: 'writing.storyboard', clientId })
    const { ports, calls } = harness({
      runs: { quiet: silent('quiet', 'call_7', 'first_chunk'), stalled: silent('stalled', 'call_6:retry', 'idle'), live: { id: 'live', threadId: 't', assistantMessageId: 'a_live', userMessageId: 'u_live', status: 'running' } },
      messages: { u_quiet: { clientMessageId: 'call_7', parts: [{ type: 'text', text: '写分镜' }] }, a_quiet: { parts: [{ type: 'error', message: 'AI response timed out.' }] },
        u_stalled: { clientMessageId: 'call_6:retry', parts: [{ type: 'text', text: '写分镜' }] }, a_stalled: { parts: [{ type: 'error', message: 'AI response timed out.' }] } },
    })
    expect(await ports.chains.retry(session, 'quiet')).toBeUndefined()
    expect(await ports.chains.status(session, 'quiet')).toBe('failed')
    expect(calls.messages).toEqual([])
    expect(await ports.chains.outcome(session, 'quiet')).toEqual({ status: 'failed', text: '',
      error: 'AI response timed out. — AI_PROVIDER_TIMEOUT: the model sent no answer and was given up after 10 min' })
    expect((await ports.chains.outcome(session, 'stalled')).error).toBe('AI response timed out. — AI_PROVIDER_TIMEOUT: the model sent no answer for too long after it had begun and was given up after 10 min; it was sent twice and failed both times')
    // Read before it settled, a run is not reported as a failure of its own.
    expect((await ports.chains.outcome(session, 'live')).error).toContain('had not finished when the job ran out of time')
  })

  test('a refused run is reported and the rest still start; refusing every run is a rejection; other failures stay unknown', async () => {
    const refusal = new HttpError(422, 'AI_CREDENTIAL_MISSING', 'No active AI credential is selected.')
    const first = harness({ createRunError: () => refusal })
    const rejected = await first.ports.canvas.run(session, workspace, ['n1', 'n2'], 'k').catch((error: unknown) => error)
    expect(rejected).toBeInstanceOf(ToolRejectedError)
    expect(String((rejected as Error).message)).toContain('AI_CREDENTIAL_MISSING')
    // A refusal after a run started leaves the others to start, and says which target was refused.
    const later = harness({ createRunError: node => node === 'n2' ? refusal : undefined })
    const partial = await later.ports.canvas.run(session, workspace, ['n1', 'n2', 'n3'], 'k')
    expect(partial.runIds).toEqual(['wfrun_n1', 'wfrun_n3'])
    expect(partial.refused).toEqual([{ target: 'n2', reason: expect.stringContaining('AI_CREDENTIAL_MISSING') }])
    // A refusal raised after the run was recorded is a started run, not a refused one.
    const recordedRun = harness({ createRunError: node => node === 'n2' ? refusal : undefined, recordedBeforeError: ['n2'] })
    expect(await recordedRun.ports.canvas.run(session, workspace, ['n1', 'n2'], 'k')).toEqual({ runIds: ['wfrun_n1', 'wfrun_n2'] })
    const crash = new Error('connection reset')
    const unknown = await harness({ createRunError: (_node, created) => created === 1 ? crash : undefined }).ports.canvas.run(session, workspace, ['n1', 'n2'], 'k').catch((error: unknown) => error)
    expect(unknown).toBe(crash)
  })

  test('an estimate says when no connection can run the model; a missing price only hides the amount', async () => {
    const nodes = [{ id: 'g1', data: { nodeType: 'flow_group' } }, { ...video('n1', 'g1'), data: { nodeType: 'video_generation', config: { task: { taskType: 'video_generation', model: 'seedance-x' } } } }]
    const missing = harness({ nodes, estimateError: new HttpError(422, 'AI_CREDENTIAL_MISSING', 'No active AI credential is selected.') })
    expect(await missing.ports.canvas.estimate(session, workspace, ['g1']).catch((error: Error) => error.message)).toContain('No AI connection can run the model seedance-x')
    const unpriced = harness({ nodes, estimateError: new Error('no price') })
    expect(await unpriced.ports.canvas.estimate(session, workspace, ['g1'])).toEqual({ units: [{ label: '镜头视频', count: 1 }] })
  })

  test('the frame is set on this canvas; a frame the model does not take is a rejection', async () => {
    const { ports, calls } = harness()
    await ports.workspaces.setFrame(session, workspace, '9:16')
    expect(calls.layers).toEqual([{ workflowId: 'wf', aspect: '9:16' }])
    expect(await ports.workspaces.setFrame(session, workspace, '7:3').catch((error: unknown) => error)).toBeInstanceOf(ToolRejectedError)
  })

  test('image bindings are reported per asset state with their outcome', async () => {
    const { ports } = harness({ bindings: [{ variantId: 'v1', status: 'done', reason: 'updated' }, { variantId: 'v2', status: 'skipped', reason: 'requirements_changed' }, { variantId: 'gone', status: 'done', reason: null }] })
    expect(await ports.canvas.imageBindings!(session, workspace, ['r1'])).toEqual([
      { id: '1', variantId: 'v1', ref: 'var_char-1-base', asset: '她', state: '通勤装', status: 'done', reason: 'updated' },
      { id: '2', variantId: 'v2', ref: 'var_char-1-2', asset: '她', state: '居家', status: 'skipped', reason: 'requirements_changed' },
      { id: '3', variantId: 'gone', ref: 'gone', asset: '', state: '', status: 'done', reason: undefined }])
  })

  test('the storyboard facts say how many shots hold a single composition', async () => {
    const content = [
      '#shot 1 [sh_a001]', 'duration: 12s', '---', '【构图1｜0–4秒｜双人中景】主持人提问。', '【构图2｜4–8秒｜受访者近景】受访者回答。', '【构图3｜8–12秒｜主持人近景】主持人点头。', '',
      '#shot 2 [sh_a002]', 'duration: 4s', '---', '【构图1｜0–4秒｜受访者近景】受访者回答。', '',
      '#shot 3 [sh_a003]', 'duration: 5s', '---', '[Comp 1 | 0–5s | two-shot] They talk.',
    ].join('\n')
    const { ports } = harness({ storyboardContent: content })
    expect((await ports.reader.overview(session, workspace)).storyboard?.singleComposition).toBe(2)
  })

  test('an attachment a job waits on is pending until it ended, attached or not; an unknown one fails the wait', async () => {
    const { ports } = harness({ syncStates: { 527: 'pending', 528: 'ended' } })
    expect(await ports.canvas.imageSyncStatus!(session, '527')).toBe('pending')
    expect(await ports.canvas.imageSyncStatus!(session, '528')).toBe('succeeded')
    expect(await ports.canvas.imageSyncStatus!(session, '999')).toBe('failed')
    expect(await ports.canvas.imageSyncStatus!(session, 'not-a-number')).toBe('failed')
  })
})
