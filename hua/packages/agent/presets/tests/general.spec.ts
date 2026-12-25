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
import { definition, directorDefinition, directorId, directorPersona, directorPersonaVersion, persona, personaVersion, presetId } from '../src/index.ts'
import { generalConfig, host, registry, registryConfig, route, standardConfig } from './host.ts'

it('keeps the versioned identity static and inherits installed general tools', () => {
  expect(generalConfig).not.toHaveProperty('sessionBudget')
  expect(registry.disabled).toBe(false)
  expect(registryConfig.default).toBe('hua-general')
  const zh = definition(generalConfig, standardConfig.plugins)
  const en = definition({ ...generalConfig, locale: 'en' }, [])
  expect(zh).toMatchObject({ id: 'hua-general', name: 'Hua 通用助手' })
  expect(en.name).toBe('Hua general assistant')
  expect(en.description).not.toBe(zh.description)
  expect(personaVersion).toBe('hua-general/v1')
  expect(createHash('sha256').update(persona).digest('hex')).toBe('1a31a0f15c73e70b124a3432fcfe59ecc15a7955801e3c74bde841fa50680672')
  expect(persona).not.toMatch(/\{\{|\d{4}|canvas_|generate_image|media_view|nodeId|schema|任务状态/)
  expect(zh.plugins[0]).toEqual({ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: persona } })
  expect(en.plugins[0]).toEqual(zh.plugins[0])
  expect(zh.plugins.map(row => row.id)).toEqual(expect.arrayContaining(['tool-fs', 'tool-web', 'tool-todo', 'delegation', 'tool-skill']))
  expect(en.plugins.map(row => row.id)).toEqual(['persona', 'hua-domain'])
})

it('rejects a disabled domain plugin and duplicate scope entries', () => {
  const plugins: PresetDefinition['plugins'] = generalConfig.plugins
  expect(() => definition({ ...generalConfig, plugins: plugins.slice(1) }, [])).toThrow('@hua/facts')
  expect(() => definition(generalConfig, [{ id: 'hua-tool-assets', name: 'other' }])).toThrow('conflicting')
  for (const name of ['cordis:group', '@deepseek-ai/cordis-plugin-group']) {
    const nested = { id: 'nested', name, config: [{ id: 'guides', name: '@hua/skills' }] }
    expect(() => definition(generalConfig, [nested])).toThrow('director skills')
    expect(() => definition({ ...generalConfig, plugins: [nested, ...plugins] }, [])).toThrow('director skills')
  }
})

it('declares a separate director identity and rejects missing domain plugins', () => {
  const plugins: PresetDefinition['plugins'] = generalConfig.directorPlugins
  const director = directorDefinition(plugins)
  expect(director).toMatchObject({ id: directorId, order: 1 })
  expect(director.plugins.map(row => row.id)).toEqual(['persona', 'hua-domain'])
  expect(director.plugins[0]).toMatchObject({ config: { prefix: directorPersona } })
  expect(directorPersonaVersion).toBe('hua-director/v2')
  for (const name of ['@hua/skills', '@deepseek-ai/dsh-tool-skill']) {
    expect(() => directorDefinition(plugins.filter(row => row.name !== name))).toThrow(name)
  }
  expect(() => definition(generalConfig, [{ id: 'leak', name: '@hua/skills' }])).toThrow('director skills')
  expect(() => directorDefinition([{ id: 'hua-facts', name: '@hua/facts' }])).toThrow('@hua/agent-wake')
})

it('keeps hua-general as default while selecting and locking the director', async () => {
  const { ctx, open } = await host({ director: true })
  expect(registryConfig.default).toBe(presetId)
  expect((await ctx.agentPresets.list()).map(row => row.id)).toEqual(['hua-general', 'hua-director', 'standard'])
  const agent = await open('director-flow')
  await ctx.agentPresets.select(agent, directorId)
  const selected = (await agent.session.readEvents()).filter(event => event.type === 'agent-preset/selected')
  await ctx.agentPresets.select(agent, directorId)
  expect((await agent.session.readEvents()).filter(event => event.type === 'agent-preset/selected')).toHaveLength(selected.length)
  agent.session.append('turn/start', { turn: 1 })
  await expect(ctx.agentPresets.select(agent, presetId)).rejects.toMatchObject({ code: 'agent-preset/locked' })
  const seed = structuredClone(await agent.session.readEvents())
  const data = await ctx.sessionData.create(SessionId('director-restored'), { agentPreset: directorId }, { seed })
  const restored = await ctx.agents.createFromData(data, {
    mode: 'restore',
    setup: async (scoped, restoredAgent) => {
      await ctx.agentPresets.mount(scoped, ctx.agentPresets.presetForSession(restoredAgent.session) ?? directorId)
    },
  })
  expect(ctx.agentPresets.composedPreset(restored.agent.ctx)).toBe(directorId)
  await ctx.loader.root.update([structuredClone(ctx.loader.resolve('preset-standard').options)])
  await ctx.loader.await()
  await expect(ctx.agents.createFromData(await ctx.sessionData.create(SessionId('director-missing'), { agentPreset: directorId }, { seed }), {
    mode: 'restore',
    setup: async (scoped, restoredAgent) => {
      await ctx.agentPresets.mount(scoped, ctx.agentPresets.presetForSession(restoredAgent.session) ?? directorId)
    },
  })).rejects.toMatchObject({ code: 'agent-preset/not-found' })
  expect(ctx.agentPresets.composedPreset(restored.agent.ctx)).toBe(directorId)
})

it('loads only versioned director guides and stops when the skill tool is restricted', async () => {
  const { ctx, open } = await host({ director: true })
  const director = await open('director-guide')
  await ctx.agentPresets.select(director, directorId)
  const general = await open('general-guide')
  expect(ctx.tools.get('skill', director)).toBeDefined()
  expect(ctx.tools.get('skill', general)).toBeDefined()
  expect(await ctx.skills.list({ scope: general })).toEqual([])
  await expect(ctx.skills.get('director-board', { scope: general })).resolves.toBeUndefined()
  await expect(executeModelToolFixture(ctx, {
    agent: general, name: 'skill', callId: ToolCallId('general-guide'),
    arguments: { name: 'director-board' }, signal: new AbortController().signal,
  })).resolves.toMatchObject({ isError: true })
  const loaded = await executeModelToolFixture(ctx, {
    agent: director, name: 'skill', callId: ToolCallId('director-guide'),
    arguments: { name: 'director-board' }, signal: new AbortController().signal,
  })
  expect(loaded.isError).toBe(false)
  expect(JSON.stringify(loaded.content)).toContain('# director-board/v3')
  director.ctx.tools.restrict({ deny: ['skill'] })
  const restricted = await executeModelToolFixture(ctx, {
    agent: director, name: 'skill', callId: ToolCallId('restricted-guide'),
    arguments: { name: 'director-board' }, signal: new AbortController().signal,
  })
  expect(restricted.isError).toBe(true)
  const downstream = vi.fn(() => executeModelToolFixture(ctx, {
    agent: director, name: 'canvas_read', callId: ToolCallId('restricted-downstream'),
    arguments: {}, signal: new AbortController().signal,
  }))
  if (!restricted.isError) await downstream()
  expect(downstream).not.toHaveBeenCalled()
  await expect(ctx.skills.get('director-board', { scope: director })).resolves.toMatchObject({
    metadata: { version: 'director-board/v3' },
  })
})

it('records director guide gates and downstream reachability in mock model rounds', async () => {
  const successHost = await host({ director: true })
  const successful = await successHost.open('director-round-success')
  await successHost.ctx.agentPresets.select(successful, directorId)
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
  expect(JSON.stringify(instructions?.content)).toContain('# director-board/v3')
  expect(JSON.stringify(instructions?.content)).toContain('只要分镜时交付并停止，不编译或生成')
  expect(success.events.some(event => event.type === 'tool/call' && event.data.name === 'canvas_read')).toBe(true)

  const restrictedHost = await host({ director: true })
  const restricted = await restrictedHost.open('director-round-restricted')
  await restrictedHost.ctx.agentPresets.select(restricted, directorId)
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

it.each([['director-board', 3], ['director-finish', 2]])('rebuilds recorded %s history without loading a replacement body', async (name, revision) => {
  const { ctx, open } = await host({ director: true })
  const director = await open('director-history')
  await ctx.agentPresets.select(director, directorId)
  director.session.append('turn/start', { turn: 1 })
  const decision = await agentEvents(ctx, director).waterfall(
    'agent/pre-step',
    { modelSelection: { provider: 'mock', model: 'recorded' }, messages: [], turn: 1, step: 1, signal: new AbortController().signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
  expect(decision.kind).toBe('enter')
  if (decision.kind !== 'enter') throw new Error('guide catalog step was rejected')
  for (const message of decision.messages) director.session.append('user/message', message, { surfaceOp: 'append' })
  const callId = ToolCallId('director-history-guide')
  const loaded = await executeModelToolFixture(ctx, {
    agent: director, name: 'skill', callId, arguments: { name }, signal: new AbortController().signal,
  })
  expect(loaded.isError).toBe(false)
  director.session.append('tool/result', {
    turn: 1, step: 1,
    message: createToolResultMessage({ callId, content: loaded.content, isError: loaded.isError }),
  }, { surfaceOp: 'append' })
  const events = await director.session.readEvents()
  expect(events.some(event => event.type === 'user/message' && event.data.source.kind === 'skill-catalog')).toBe(true)
  expect(events.some(event => event.type === 'tool/result')).toBe(true)
  expect(JSON.stringify(events)).toContain(`# ${name}/v${revision}`)

  const replacement = vi.spyOn(ctx.skills, 'get').mockImplementation(async () => ({
    name, description: 'replacement', invocation: { modelInvocable: true, userInvocable: false },
    source: 'bundled', provider: 'replacement', content: `# ${name}/v9`, metadata: { version: `${name}/v9` },
  }))
  await expect(ctx.skills.get(name, { scope: director })).resolves.toMatchObject({ metadata: { version: `${name}/v9` } })
  replacement.mockClear()
  const seed = structuredClone(events)
  const data = await ctx.sessionData.create(SessionId('director-history-restored'), { agentPreset: directorId }, { seed })
  const restored = await ctx.agents.createFromData(data, {
    mode: 'restore',
    setup: async (scoped, restoredAgent) => {
      await ctx.agentPresets.mount(scoped, ctx.agentPresets.presetForSession(restoredAgent.session) ?? directorId)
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

it('exposes local composition tools in both Hua presets when the Host provides composition', async () => {
  const { ctx, open } = await host({ director: true })
  const general = await open('general-compose')
  const director = await open('director-compose', directorId)
  for (const name of ['compose_final_cut', 'compose_status', 'compose_cancel']) {
    expect(ctx.huaTools.get(name, general)).toBeDefined()
    expect(ctx.huaTools.get(name, director)).toBeDefined()
  }
})

it('isolates tools and services across switches and intersects Agent restrictions', async () => {
  const { ctx, open } = await host()
  expect(await ctx.agentPresets.resolve()).toEqual({ id: presetId })
  const agent = await open('general')
  const tools = () => ctx.tools.getAll(agent).map(row => row.name).sort()
  expect(tools()).toEqual([
    'asset_attach_image', 'asset_list', 'asset_read', 'asset_upsert', 'canvas_add_nodes',
    'canvas_connect', 'canvas_disconnect', 'canvas_export_media', 'canvas_group', 'canvas_import_media', 'canvas_move_nodes', 'canvas_read', 'canvas_remove_nodes',
    'canvas_select_output', 'canvas_ungroup', 'canvas_update_node', 'doc_create', 'doc_list', 'doc_read', 'doc_save', 'flow_run', 'flow_status', 'generate_image', 'generate_video', 'media_view',
    'reference_analyze', 'reference_attach', 'reference_cancel', 'reference_detach', 'reference_read', 'reference_sample', 'reference_save',
    'skill', 'task_cancel', 'task_status', 'todo_write',
  ])
  expect(ctx.tools.getAll()).toEqual([])
  expect(ctx.get('huaTools')).toBeDefined()
  expect(ctx.get('huaSpendPolicy')).toBeDefined()
  expect(ctx.agentPresets.inspectCompositions(agent.ctx)[0]?.leakedServices).toEqual([])
  expect(ctx.huaTools.get('generate_image', agent)?.sideEffect).toBe('spend')
  expect(ctx.huaTools.get('generate_video', agent)?.sideEffect).toBe('spend')
  expect(ctx.huaTools.get('task_status', agent)?.sideEffect).toBe('read')
  expect(ctx.huaTools.get('task_cancel', agent)?.sideEffect).toBe('draft')
  expect((await ctx.systemPrompt.assemble(assembleContextFor(agent))).sections.map(row => row.text)).toContain(persona)
  await ctx.agentPresets.select(agent, 'standard')
  expect(tools()).toEqual(['skill', 'todo_write'])
  await ctx.agentPresets.select(agent, presetId)
  agent.ctx.tools.restrict({ deny: ['generate_image', 'canvas_add_nodes'] })
  expect(tools()).not.toContain('generate_image')
  expect(tools()).not.toContain('canvas_add_nodes')
  expect(ctx.tools.get('generate_image', await open('second'))).toBeDefined()
})

it('restores the logged selection and reports an unavailable definition with the roster', async () => {
  const { ctx, open } = await host()
  const first = await open('first', 'standard')
  await ctx.agentPresets.select(first, presetId)
  const seed = structuredClone(await first.session.readEvents())
  expect(seed.some(event => event.type === 'agent-preset/selected')).toBe(true)
  async function restore(id: string) {
    const data = await ctx.sessionData.create(SessionId(id), { agentPreset: 'standard' }, { seed })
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
    code: 'agent-preset/not-found', details: { agentPreset: presetId, available: ['standard'] },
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
