import { createHash } from 'node:crypto'
import { agentEvents, assembleContextFor } from '@deepseek-ai/dsh-agent'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { ModelKeySchema } from '@hua/contracts'
import type { ModelSpec } from '@hua/generation'
import { newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, uuidv7 } from '@hua/ids'
import type { DerivationId } from '@hua/media-store'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Playback, replay } from '../../../../evals/run.ts'
import { definition, persona, personaVersion, presetId } from '../src/index.ts'
import { generalConfig, host, registry, registryConfig, route, standardConfig } from './host.ts'

it('keeps the versioned identity and plugin list stable across locales', () => {
  expect(generalConfig).not.toHaveProperty('sessionBudget')
  expect(registry.disabled).toBe(false)
  expect(registryConfig.default).toBe('hua-general')
  const zh = definition(generalConfig, standardConfig.plugins)
  const en = definition({ ...generalConfig, locale: 'en' }, standardConfig.plugins)
  expect(zh).toMatchObject({ id: 'hua-general', name: 'Hua 助手' })
  expect(en.name).toBe('Hua assistant')
  expect(en.description).not.toBe(zh.description)
  expect(personaVersion).toBe('hua-general/v9')
  expect(createHash('sha256').update(persona).digest('hex')).toBe('c64604e8fa0c51a02b4cede8b0037d5636fc30547aad9cb343c4cb3b2e56e849')
  expect(persona).toContain('接入生成服务或修改生成插件先读 model-plugin')
  expect(persona).toContain('用户要改内置插件时，说明更新会覆盖修改，另建独立用户插件，不改安装目录')
  expect(persona).toContain('密钥仅由用户在设置中填写')
  expect(persona).not.toMatch(/\{\{|\d{4}|canvas_|generate_image|media_view|nodeId|schema|任务状态/)
  expect(zh.plugins[0]).toEqual({ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: persona } })
  expect(en.plugins).toStrictEqual(zh.plugins)
})

it('inherits every standard plugin except persona in order and appends the Hua domain', () => {
  const inherited = standardConfig.plugins.filter(row => row.id !== 'persona')
  const { plugins } = definition(generalConfig, standardConfig.plugins)
  expect(plugins.slice(1, -1)).toStrictEqual(inherited)
  expect(plugins.at(-1)).toMatchObject({ id: 'hua-domain', config: generalConfig.plugins })
})

it('requires one enabled copy of each domain plugin and the standard skill tool', () => {
  const plugins: PresetDefinition['plugins'] = generalConfig.plugins
  for (const plugin of plugins) {
    const disabled = plugins.map(row => row === plugin ? { ...row, disabled: true } : row)
    expect(() => definition({ ...generalConfig, plugins: disabled }, standardConfig.plugins)).toThrow(plugin.name)
  }
  expect(() => definition(generalConfig, [])).toThrow('dsh-tool-skill')
  expect(() => definition(generalConfig, [...standardConfig.plugins, { id: 'extra', name: '@hua/skills' }])).toThrow('@hua/skills')
  expect(() => definition(generalConfig, [...standardConfig.plugins, { id: 'hua-tool-assets', name: 'other' }])).toThrow('conflicting')
})

it('continues a logged hua-director session with the only listed assistant and keeps its history', async () => {
  const { ctx, open } = await host({ filmServices: true })
  expect((await ctx.agentPresets.list()).map(row => row.id)).toEqual([presetId])
  const legacy = 'hua-director'
  const agent = await open('old')
  agent.session.append('agent-preset/selected', { agentPreset: legacy })
  const first = new Playback({ prompt: '你好', replies: ['你好。'], tools: [], errors: [] })
  const stop = ctx.llm.registerAdapter([route.provider], first)
  const { events } = await replay(agent, first)
  stop()
  const data = await ctx.sessionData.create(SessionId('continued'), { agentPreset: legacy }, { seed: structuredClone(events) })
  const { agent: restored } = await ctx.agents.createFromData(data, {
    mode: 'restore',
    setup: async (scoped, current) => {
      const id = ctx.agentPresets.presetForSession(current.session)
      expect(id).toBe(legacy)
      await ctx.agentPresets.mount(scoped, (await ctx.agentPresets.resolve(id!)).id)
    },
  })
  expect(ctx.agentPresets.composedPreset(restored.ctx)).toBe(presetId)
  const { id } = ctx.canvas.create({ title: '继续' })
  ctx.canvas.bindSession(id, restored.session.id)
  const next = new Playback({ prompt: '看看画布', replies: [{ name: 'canvas_read', args: {} }, '已查看。'], tools: ['canvas_read'], errors: [] })
  const finish = ctx.llm.registerAdapter([route.provider], next)
  const continued = await replay(restored, next)
  finish()
  expect(continued.errors).toEqual([])
  expect(continued.tools).toEqual(['canvas_read'])
  expect(JSON.stringify(next.requests[0]?.messages)).toContain('你好。')
  expect(ctx.agentPresets.presetForSession(restored.session)).toBe(legacy)
  expect(ctx.tools.get('canvas_remove_nodes', restored)).toBeDefined()
  await expect(ctx.agentPresets.select(restored, presetId)).rejects.toMatchObject({ code: 'agent-preset/locked' })
})

it('shows the guide catalog without loading a body for ordinary questions', async () => {
  const { ctx, open } = await host()
  const agent = await open('ordinary')
  const get = vi.spyOn(ctx.skills, 'get')
  const direct = new Playback({ prompt: '给橘猫起个名字。', replies: ['叫它小橘吧。'], tools: [], errors: [] })
  const dispose = ctx.llm.registerAdapter([route.provider], direct)
  const run = await replay(agent, direct)
  dispose()
  expect(run.tools).toEqual([])
  expect(get).not.toHaveBeenCalled()
  const input = JSON.stringify(direct.requests[0]?.messages)
  for (const guide of ['director-board', 'hua-plugin', 'model-plugin']) {
    expect(input).toContain(guide)
    expect(input).not.toContain(`# ${guide}/v`)
  }
  expect(input).toContain('普通问题直接回答，不套用制片流程')
})

it('loads versioned guides through the shared skill tool and respects user restrictions', async () => {
  const { ctx, open } = await host()
  const agent = await open('director-guide')
  const loaded = await executeModelToolFixture(ctx, {
    agent, name: 'skill', callId: ToolCallId('director-guide'),
    arguments: { name: 'director-board' }, signal: new AbortController().signal,
  })
  expect(loaded.isError).toBe(false)
  expect(JSON.stringify(loaded.content)).toContain('# director-board/v6')
  agent.ctx.tools.restrict({ deny: ['skill'] })
  const restricted = await executeModelToolFixture(ctx, {
    agent, name: 'skill', callId: ToolCallId('restricted-guide'),
    arguments: { name: 'director-board' }, signal: new AbortController().signal,
  })
  expect(restricted.isError).toBe(true)
  const downstream = vi.fn(() => executeModelToolFixture(ctx, {
    agent, name: 'canvas_read', callId: ToolCallId('restricted-downstream'),
    arguments: {}, signal: new AbortController().signal,
  }))
  if (!restricted.isError) await downstream()
  expect(downstream).not.toHaveBeenCalled()
  await expect(ctx.skills.get('director-board', { scope: agent })).resolves.toMatchObject({
    metadata: { version: 'director-board/v6' },
  })
})

it('records director guide gates and downstream reachability in mock model rounds', async () => {
  const successHost = await host({ filmServices: true })
  const successful = await successHost.open('director-round-success')
  const { id: canvasId } = successHost.ctx.canvas.create({ title: '分镜' })
  successHost.ctx.canvas.bindSession(canvasId, successful.session.id)
  const successPlayback = new Playback({
    prompt: '只要分镜，不编译或生成。',
    replies: [
      { name: 'skill', args: { name: 'director-board' } },
      { name: 'canvas_read', args: {} },
      '分镜已核对，按要求停止。',
    ],
    tools: ['skill', 'canvas_read'], errors: [],
  })
  const stopSuccess = successHost.ctx.llm.registerAdapter([route.provider], successPlayback)
  const success = await replay(successful, successPlayback)
  stopSuccess()
  expect(success.tools).toEqual(['skill', 'canvas_read'])
  expect(success.errors).toEqual([])
  expect(JSON.stringify(successPlayback.requests[0]?.messages)).toContain('指南缺失、受限或加载失败时，停止该阶段并说明原因')
  const instructions = successPlayback.requests[1]?.messages.find(message => message.role === 'tool')
  expect(instructions?.content).toEqual(success.results[0]?.content)
  expect(JSON.stringify(instructions?.content)).toContain('# director-board/v6')
  expect(JSON.stringify(instructions?.content)).toContain('只要分镜时交付并停止，不编译或生成')
  expect(success.events.some(event => event.type === 'tool/call' && event.data.name === 'canvas_read')).toBe(true)

  const restrictedHost = await host({ filmServices: true })
  const restricted = await restrictedHost.open('director-round-restricted')
  restricted.ctx.tools.restrict({ deny: ['skill'] })
  const restrictedPlayback = new Playback({
    prompt: '制作分镜',
    replies: [
      { name: 'skill', args: { name: 'director-board' } },
      '指南加载失败，分镜阶段已停止。',
    ],
    tools: ['skill'], errors: [0],
  })
  const stopRestricted = restrictedHost.ctx.llm.registerAdapter([route.provider], restrictedPlayback)
  const restrictedRound = await replay(restricted, restrictedPlayback)
  stopRestricted()
  expect(restrictedRound.tools).toEqual(['skill'])
  expect(restrictedRound.errors).toEqual([0])
  expect(restrictedRound.events.some(event => event.type === 'tool/call' && event.data.name === 'canvas_read')).toBe(false)
  expect(JSON.stringify(restrictedPlayback.requests[0]?.messages)).toContain('指南缺失、受限或加载失败时，停止该阶段并说明原因')
  const restrictedFailure = restrictedPlayback.requests[1]?.messages.find(message => message.role === 'tool')
  expect(restrictedFailure?.content).toEqual([{ type: 'text', text: 'Error: unknown tool "skill"' }])
})

it.each([['director-board', 6], ['director-finish', 6]])('rebuilds recorded %s history without loading a replacement body', async (name, revision) => {
  const { ctx, open } = await host({ filmServices: true })
  const agent = await open('director-history')
  agent.session.append('turn/start', { turn: 1 })
  const decision = await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'recorded' }, messages: [], turn: 1, step: 1, signal: new AbortController().signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
  expect(decision.kind).toBe('enter')
  if (decision.kind !== 'enter') throw new Error('guide catalog step was rejected')
  for (const message of decision.messages) agent.session.append('user/message', message, { surfaceOp: 'append' })
  const callId = ToolCallId('director-history-guide')
  const loaded = await executeModelToolFixture(ctx, {
    agent, name: 'skill', callId, arguments: { name }, signal: new AbortController().signal,
  })
  expect(loaded.isError).toBe(false)
  agent.session.append('tool/result', {
    turn: 1, step: 1,
    message: createToolResultMessage({ callId, content: loaded.content, isError: loaded.isError }),
  }, { surfaceOp: 'append' })
  const events = await agent.session.readEvents()
  expect(events.some(event => event.type === 'user/message' && event.data.source.kind === 'skill-catalog')).toBe(true)
  expect(events.some(event => event.type === 'tool/result')).toBe(true)
  expect(JSON.stringify(events)).toContain(`# ${name}/v${revision}`)

  const replacement = vi.spyOn(ctx.skills, 'get').mockImplementation(async () => ({
    name, description: 'replacement', invocation: { modelInvocable: true, userInvocable: false },
    source: 'bundled', provider: 'replacement', content: `# ${name}/v9`, metadata: { version: `${name}/v9` },
  }))
  await expect(ctx.skills.get(name, { scope: agent })).resolves.toMatchObject({ metadata: { version: `${name}/v9` } })
  replacement.mockClear()
  const seed = structuredClone(events)
  const data = await ctx.sessionData.create(SessionId('director-history-restored'), { agentPreset: presetId }, { seed })
  const restored = await ctx.agents.createFromData(data, {
    mode: 'restore',
    setup: async (scoped, restoredAgent) => {
      await ctx.agentPresets.mount(scoped, ctx.agentPresets.presetForSession(restoredAgent.session) ?? presetId)
    },
  })
  const result = restored.agent.session.deriveMessages().find(message => message.role === 'tool')
  expect(result?.content).toEqual(loaded.content)
  expect(JSON.stringify(result?.content)).toContain(`# ${name}/v${revision}`)
  expect(JSON.stringify(restored.agent.session.deriveMessages())).not.toContain(`# ${name}/v9`)
  expect(replacement).not.toHaveBeenCalled()
})

it('denies spend tools when the profile approval service is absent', async () => {
  const { ctx, open, create } = await host({ missing: 'approval' })
  const agent = await open('without-approval')
  const result = await executeModelToolFixture(ctx, {
    agent, name: 'generate_image', callId: ToolCallId('without-approval'),
    arguments: { nodeId: 'node-1' }, signal: new AbortController().signal,
  })
  expect(result).toMatchObject({ isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
  expect(create).not.toHaveBeenCalled()
})

it('fails binding when storyAssets is absent', async () => {
  const { ctx, open } = await host({ missing: 'storyAssets' })
  expect((await ctx.agentPresets.resolve()).broken).toContain('storyAssets')
  await expect(open('broken')).rejects.toThrow('storyAssets')
})

it('exposes local composition and chain tools when their services are available', async () => {
  const { ctx, open } = await host({ filmServices: true })
  const general = await open('general-compose')
  for (const name of ['read_cut', 'check_cut', 'export_movie', 'export_cut_materials', 'compose_final_cut', 'check_task', 'cancel_task', 'compile_shots', 'write_script']) {
    expect(ctx.huaTools.get(name, general)).toBeDefined()
  }
})

it('isolates tools and services across sessions and intersects Agent restrictions', async () => {
  const { ctx, open } = await host()
  expect(await ctx.agentPresets.resolve()).toEqual({ id: presetId })
  const agent = await open('general')
  const tools = () => ctx.tools.getAll(agent).map(row => row.name).sort()
  expect(tools()).toEqual([
    'adopt_asset_image', 'asset_attach_image', 'asset_list', 'asset_read', 'asset_video', 'asset_voice', 'cancel_task', 'canvas_add_nodes',
    'canvas_connect', 'canvas_disconnect', 'canvas_export_media', 'canvas_get_defaults', 'canvas_group', 'canvas_import_media', 'canvas_move_nodes', 'canvas_read', 'canvas_remove_nodes',
    'canvas_select_output', 'canvas_set_default', 'canvas_ungroup', 'canvas_update_node', 'check_doc_sources', 'check_task',
    'copy_asset', 'create_asset', 'create_canvas', 'create_connection', 'create_variant', 'delete_asset', 'delete_variant', 'doc_create', 'doc_list', 'doc_read', 'doc_save', 'estimate_generation', 'estimate_retry', 'flow_run', 'generate_image', 'generate_video',
    'knowledge_add', 'knowledge_always', 'knowledge_create', 'knowledge_deleted', 'knowledge_list', 'knowledge_move', 'knowledge_read', 'knowledge_reference', 'knowledge_remove', 'knowledge_restore', 'knowledge_save', 'knowledge_search',
    'list_canvases', 'list_connections', 'list_doc_versions', 'list_model_prices', 'list_models', 'list_node_attempts', 'list_reserved_refs', 'list_tasks', 'list_vendors', 'manage_canvas', 'media_view', 'open_canvas', 'prepare_asset_node', 'read_model_price', 'read_model_source', 'read_usage',
    'redo_edit', 'reference_analyze', 'reference_read', 'reference_update', 'remove_asset_image', 'remove_connection', 'remove_model_price', 'restore_doc_version', 'retry_download', 'retry_save', 'retry_task', 'run_downstream', 'save_model_price', 'select_model_source',
    'skill', 'split_text_to_canvases', 'test_connection', 'todo_write', 'undo_edit', 'update_asset', 'update_asset_image', 'update_connection', 'update_variant',
  ])
  expect(ctx.tools.getAll()).toEqual([])
  expect(ctx.get('huaTools')).toBeDefined()
  expect(ctx.get('huaSpendPolicy')).toBeDefined()
  expect(ctx.agentPresets.inspectCompositions(agent.ctx)[0]?.leakedServices).toEqual([])
  expect(ctx.huaTools.get('generate_image', agent)?.sideEffect).toBe('spend')
  expect(ctx.huaTools.get('generate_video', agent)?.sideEffect).toBe('spend')
  expect(ctx.huaTools.get('check_task', agent)?.sideEffect).toBe('read')
  expect(ctx.huaTools.get('cancel_task', agent)?.sideEffect).toBe('draft')
  expect((await ctx.systemPrompt.assemble(assembleContextFor(agent))).sections.map(row => row.text)).toContain(persona)
  agent.ctx.tools.restrict({ deny: ['generate_image', 'canvas_add_nodes'] })
  expect(tools()).not.toContain('generate_image')
  expect(tools()).not.toContain('canvas_add_nodes')
  expect(ctx.tools.get('generate_image', await open('second'))).toBeDefined()
})

it('restores the logged selection and reports an unavailable definition with the roster', async () => {
  const { ctx, open } = await host()
  const first = await open('first')
  await ctx.agentPresets.select(first, presetId)
  const seed = structuredClone(await first.session.readEvents())
  expect(seed.some(event => event.type === 'agent-preset/selected')).toBe(true)
  async function restore(id: string) {
    const data = await ctx.sessionData.create(SessionId(id), { agentPreset: presetId }, { seed })
    return ctx.agents.createFromData(data, {
      mode: 'restore',
      setup: async (scoped, agent) => {
        await ctx.agentPresets.mount(scoped, ctx.agentPresets.presetForSession(agent.session) ?? undefined)
      },
    })
  }
  const { agent } = await restore('restored')
  expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe(presetId)
  await ctx.loader.root.update([structuredClone(ctx.loader.resolve('preset-standard').options)])
  await ctx.loader.await()
  await expect(restore('unavailable')).rejects.toMatchObject({
    code: 'agent-preset/not-found', details: { agentPreset: presetId, available: [] },
  })
  expect(ctx.tools.get('canvas_read', agent)).toBeDefined()
})

// 1x1 transparent PNG used as derived tail frame in the hua-base assembly test.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

const continuationVideoSpec: ModelSpec = {
  key: ModelKeySchema.parse('mock:continuation-video'),
  kind: 'video',
  displayName: 'Mock Continuation Video',
  paramsSchema: z.object({ prompt: z.string().min(1), durationSeconds: z.number().int().positive().default(5) }),
  capabilities: { outputKind: 'video', maxInputImages: 1, supportsFirstFrame: true },
  pricingProfile: { currency: 'CNY', estimate: () => ({ currency: 'CNY', amount: 2.5, metrics: {} }) },
  prepareConfig: ({ params, media }) => ({ prompt: params.prompt, durationSeconds: params.durationSeconds, media }),
  parseConfig: config => config,
  getTaskMode: () => 'async',
  getPricingInput: () => ({}),
  collectInputResources: () => [],
}

it('quotes a continuation video node in hua-base assembly using sibling media services', async () => {
  const { ctx, open, create } = await host()
  ctx.generation.models.register(continuationVideoSpec)
  const agent = await open('continuation-assembly')
  const { id: canvasId } = ctx.canvas.create({ title: '接续测试' })
  ctx.canvas.bindSession(canvasId, agent.session.id)
  ctx.canvas.apply(canvasId, [{ op: 'set_generation_default', kind: 'video', choice: { model: continuationVideoSpec.key, params: {} } }], { author: 'person', clientId: 'assembly-test' })
  const shot1Id = newNodeId()
  const shot2Id = newNodeId()
  const videoId = newMediaObjectId()
  const origin = { author: 'person', clientId: 'assembly-test' } as const
  ctx.canvasYjs.transact(canvasId, origin, [
    {
      kind: 'write_node',
      node: {
        id: shot1Id, createdBy: 'person', frame: { position: { x: 0, y: 0 } },
        data: {
          nodeType: 'video_generation', title: '镜头一', model: continuationVideoSpec.key,
          prompt: 'shot one', params: { durationSeconds: 5 }, mediaSlots: {},
          mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [videoId] }] },
        },
      },
    },
    {
      kind: 'write_node',
      node: {
        id: shot2Id, createdBy: 'person', frame: { position: { x: 320, y: 0 } },
        data: {
          nodeType: 'video_generation', title: '镜头二', model: continuationVideoSpec.key,
          prompt: 'shot two', params: { durationSeconds: 5 }, mediaSlots: {},
          mediaView: { versions: [] },
        },
      },
    },
    {
      kind: 'write_edge',
      edge: { id: newEdgeId(), kind: 'continuation', source: shot1Id, target: shot2Id },
    },
  ])
  const derive = vi.spyOn(ctx.mediaDerive, 'derive').mockResolvedValue({
    id: uuidv7() as DerivationId,
    mediaId: videoId,
    kind: 'tail_frame',
    tailEndsFlat: false,
    bytes: ONE_PIXEL_PNG,
    sha256: createHash('sha256').update(ONE_PIXEL_PNG).digest('hex'),
    width: 1,
    height: 1,
    durationMs: 5000,
  })
  const approvalRequests: unknown[] = []
  agent.ctx.on('approval/request', request => {
    approvalRequests.push(request)
    return Promise.resolve<ApprovalOutcome>('allowed-once')
  })
  const playback = new Playback({
    prompt: '为镜头二生成接续视频',
    replies: [
      { name: 'generate_video', args: { nodeId: shot2Id } },
      '镜头二视频任务已提交。',
    ],
    tools: ['generate_video'],
    errors: [],
  })
  const dispose = ctx.llm.registerAdapter([route.provider], playback)
  const run = await replay(agent, playback)
  dispose()
  expect(run.errors).toEqual([])
  expect(derive).toHaveBeenCalledWith(videoId, { kind: 'tail_frame' }, expect.any(AbortSignal))
  expect(approvalRequests).toHaveLength(1)
  expect(create).toHaveBeenCalledOnce()
  const submittedMedia = create.mock.calls[0]?.[0].draft.media
  expect(submittedMedia).toHaveLength(1)
  expect(submittedMedia?.[0]).toMatchObject({ kind: 'image', role: 'first_frame' })
  expect(ctx.mediaStore.get(submittedMedia![0]!.mediaObjectId)).toMatchObject({ mime: 'image/png' })
  const toolResult = run.events.find(event => event.type === 'tool/result')
  expect(toolResult?.data.meta).toMatchObject({
    schema: 'hua.generate-video.v1', canvasId, nodeId: shot2Id, estimate: { currency: 'CNY', amount: 2.5 },
  })
})
