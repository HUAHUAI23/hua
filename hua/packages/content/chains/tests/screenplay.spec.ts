/** 剧本链离线单元测试与真实 SQLite/DOC/Session 版本回放验证。 */
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as chains from '@hua/chains'
import { openTestDatabase } from '@hua/db'
import * as documentsPlugin from '@hua/documents'
import { newProjectId } from '@hua/ids'
import { assemblePromptSnapshot, createPromptPacksService, getPromptPack, PROMPT_PACK_MIGRATIONS, type PromptLocale, type PromptModuleState } from '@hua/prompt-packs'
import { createFakeStoryAssets } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

const tokens = { inputTokens: 40, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
const rates: chains.ChainPrice = { currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 }
const model: LlmResolvedModelInfo = { provider: 'mock', id: 'mock-screenplay', name: 'mock', inputModalities: ['text'] }

async function* reply(text: string, usage = tokens): AsyncGenerator<StreamChunk> {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function registryWithScreenplay(): chains.ChainRegistry {
  const placeholder = { en: { system: 'sys', output: 'out' }, 'zh-Hans': { system: '系统', output: '输出' } }
  return new chains.ChainRegistry(chains.chainDefinitions.map(({ key }) => (
    key === 'screenplay'
      ? chains.screenplayChain
      : {
          key,
          protocols: placeholder,
          execute: async () => { throw new Error(`unexpected chain: ${key}`) },
        }
  )))
}

async function createReplayHost(options: { maxRepairs?: number } = {}) {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
  database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })

  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Jsonl, { root: join(dirname(path), 'sessions'), compression: 'none' })
  await mountAgentLoopTestHarness(ctx)

  const pendingJobs = new Map<string, Promise<undefined>>()
  let jobIndex = 0
  const start = vi.fn((spec: JobSpec) => {
    jobIndex += 1
    const id = brandString<JobId>(`job-screenplay-${jobIndex}`)
    const done = Promise.withResolvers<undefined>()
    pendingJobs.set(id, done.promise)
    const hooks = spec.run({ id, append() {}, updateProgress() {} })
    void hooks.done.then(() => { done.resolve(undefined) })
    return id
  })
  ctx.provide('jobs', { start })
  ctx.provide('huaDb', database)
  await ctx.plugin(documentsPlugin)
  await ctx.plugin(chains)

  const handle = await ctx.agents.create({
    sessionId: SessionId('screenplay-replay'),
    agentOptions: { provider: 'mock', model: 'mock-screenplay' },
  })
  const { session } = handle.agent
  const documents = ctx.documents
  const promptPacks = createPromptPacksService(database)
  const storyAssets = createFakeStoryAssets()
  const styleProfiles = createFakeStyleProfiles()
  const generation: chains.ChainInputServices['generation'] = {
    spec: key => ({
      key, kind: 'video', displayName: '视频', apiFormats: [], capabilities: { outputKind: 'video' }, pricing: { currency: 'CNY' },
    }),
  }
  const services: chains.ChainInputServices = {
    documents,
    storyAssets,
    styleProfiles,
    promptPacks,
    generation,
    chains: { get: vi.fn(), outcome: vi.fn() },
    readMedia: vi.fn(async () => []),
  }
  const targets: chains.ChainTargets = {
    documents,
    storyAssets,
    styleProfiles,
    generation,
    resolveBinding: () => undefined,
    insertPlan: () => { throw new Error('unexpected insertPlan') },
  }
  const registry = registryWithScreenplay()
  const limits: chains.ChainLimits = { maxRepairs: options.maxRepairs ?? 2, maxInputTokens: 4000, maxTokens: 1000 }
  const price = vi.fn<chains.ChainPricing['price']>(() => rates)
  const inputTokens = vi.fn<chains.ChainPricing['inputTokens']>(() => 500)
  const stream = vi.spyOn(ctx.llm, 'stream')
  const recordUsage = vi.fn<chains.ChainModelBinding['recordUsage']>()
  const contexts = new Map<chains.ChainRunId, chains.ChainContext>()
  const scope = { kind: 'project', id: newProjectId() } as const
  const initiator = { author: 'person' } as const

  async function runScreenplay(request: chains.ChainRequest<'screenplay'>) {
    const resolved = registry.resolve('screenplay', request.locale)
    const quote = await chains.prepareChainQuote({ request, initiator }, {
      protocols: resolved.protocols,
      signal: new AbortController().signal,
      session,
      services,
      model,
      limits,
      price,
      inputTokens,
    })
    const grant = { digest: quote.digest, ...quote.estimate }
    const approval = vi.fn<chains.ChainSpendPolicy['approval']>(() => grant)
    const binding: chains.ChainJobBinding = {
      registry,
      sessionId: session.id,
      currency: rates.currency,
      model: { ctx, quote, session, policy: { price, inputTokens, approval }, recordUsage },
    }
    const run = ctx.chainJobs.run(quote.input, binding)
    contexts.set(run.id, quote.units[0].context)
    if (run.jobId) await pendingJobs.get(run.jobId)
    return { run: ctx.chainJobs.get(run.id), outcome: ctx.chainJobs.outcome(run.id), quote }
  }

  function applyRun(runId: chains.ChainRunId): chains.ApplyReceipt {
    const host: chains.ChainApplicationHost = {
      authorize: () => {},
      targets,
      context: id => {
        const frozen = contexts.get(id)
        if (!frozen) throw new Error(`missing frozen context for ${id}`)
        return frozen
      },
      verify: () => undefined,
    }
    return chains.applyStoredCandidate(ctx.chainStore, host, runId, { kind: 'all' }, initiator)
  }

  return {
    database,
    ctx,
    session,
    documents,
    promptPacks,
    stream,
    scope,
    runScreenplay,
    applyRun,
  }
}

describe('screenplay chain unit behavior', () => {
  it('双语协议可通过 ChainRegistry 校验并与 writing.screenplay 提示词包完成三层组装', () => {
    const registry = registryWithScreenplay()
    for (const locale of ['zh-Hans', 'en'] as readonly PromptLocale[]) {
      const { execute, protocols } = registry.resolve('screenplay', locale)
      expect(execute).toBe(chains.executeScreenplayChain)
      expect(protocols).toEqual(chains.screenplayProtocols[locale])
      const pack = getPromptPack('writing.screenplay', locale)
      const modules: readonly PromptModuleState[] = pack.order.map(key => ({
        ...pack.byKey[key]!,
        source: 'default',
        rev: null,
      }))
      const assembled = assemblePromptSnapshot(locale, modules, protocols)
      expect(assembled).toContain(protocols.system)
      expect(assembled).toContain(protocols.output)
      expect(assembled).toContain(pack.byKey['continuity']!.name)
      expect(assembled).not.toContain('DeepSeek')
    }
  })

  it('按原文、上一稿、承接稿顺序提取 basisRefs 并剥离读取区间', () => {
    const sourceId = documentsPlugin.newDocumentId()
    const draftId = documentsPlugin.newDocumentId()
    const contA = documentsPlugin.newDocumentId()
    const contB = documentsPlugin.newDocumentId()
    const refs = chains.screenplayBasisRefs({
      instruction: '续写第二场',
      target: { kind: 'create', title: '第二场' },
      source: { documentId: sourceId, version: 2, range: { from: 4, to: 20 } },
      draft: { documentId: draftId, version: 1, range: { from: 0, to: 10 } },
      continuity: [
        { documentId: contA, version: 3 },
        { documentId: contB, version: 1, range: { from: 1, to: 8 } },
      ],
    })
    expect(refs).toEqual([
      { documentId: sourceId, version: 2 },
      { documentId: draftId, version: 1 },
      { documentId: contA, version: 3 },
      { documentId: contB, version: 1 },
    ])
    expect(chains.screenplayBasisRefs({ instruction: '新开场', target: { kind: 'create', title: '开场' } })).toEqual([])
  })

  it('确定性校验纯 Markdown 剧本输出：剥离单层围栏、保留普通符号、拒绝空稿/包装/围栏/超长/@ref', () => {
    expect(chains.parseScreenplayOutput('\uFEFF  # 第一场 渡口 夜 外\n\n△ 林舟推门，信箱写着 a@example.com 与 @alice。\n[旁白] 雨没停。\n  ')).toEqual({
      ok: true,
      value: '# 第一场 渡口 夜 外\n\n△ 林舟推门，信箱写着 a@example.com 与 @alice。\n[旁白] 雨没停。',
    })

    expect(chains.parseScreenplayOutput('```markdown\n# 第一场 渡口\n林舟靠岸。\n```')).toEqual({
      ok: true,
      value: '# 第一场 渡口\n林舟靠岸。',
    })

    expect(chains.parseScreenplayOutput('   \n\u200B  ')).toMatchObject({
      ok: false, kind: 'format', issues: [{ code: 'EMPTY_SCREENPLAY', path: '$' }],
    })
    expect(chains.parseScreenplayOutput('```markdown\n   \n```')).toMatchObject({
      ok: false, kind: 'format', issues: [{ code: 'EMPTY_SCREENPLAY', path: '$' }],
    })

    for (const badFence of [
      '```markdown\n# 第一场\n林舟靠岸。',
      '```json\n{"script":"# 第一场"}\n```',
      '```markdown\n# 第一场\n```\n补充说明',
      '```markdown\n# 第一场\n```\n```markdown\n# 第二场\n```',
    ]) {
      expect(chains.parseScreenplayOutput(badFence)).toMatchObject({
        ok: false, kind: 'format', issues: [{ code: 'UNEXPECTED_CODE_FENCE', path: '$' }],
      })
    }

    for (const wrapped of [
      '{"script":"# 第一场"}',
      '[{"scene":1}]',
      '```\n{"script":"# 第一场"}\n```',
      '<mina-script>\n# 第一场\n</mina-script>',
      '说明：\n<hua-outline>[]</hua-outline>',
    ]) {
      expect(chains.parseScreenplayOutput(wrapped)).toMatchObject({
        ok: false, kind: 'format', issues: [{ code: 'UNEXPECTED_WRAPPER', path: '$' }],
      })
    }

    const oversized = '戏'.repeat(chains.MAX_SCREENPLAY_CHARS + 1)
    expect(chains.parseScreenplayOutput(oversized)).toMatchObject({
      ok: false,
      kind: 'unrepairable',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      issues: [{ code: 'SCREENPLAY_TOO_LARGE', path: '$' }],
    })

    const withRefs = chains.parseScreenplayOutput('# 第一场\n@char_lin 走到 @scene_dock，举起 @prop_prop_lantern。')
    expect(withRefs).toMatchObject({
      ok: false,
      kind: 'semantic',
      issues: [{
        code: 'FORBIDDEN_REF_TOKEN',
        path: '$',
        message: '剧本正文不允许包含 @ref 引用标记，请使用自然名称。',
      }],
    })
    if (!withRefs.ok) {
      expect(withRefs.issues[0].message).not.toContain('@char_lin')
      expect(withRefs.issues[0].repairMessage).toContain('@char_lin')
      expect(withRefs.issues[0].repairMessage).toContain('@scene_dock')
      expect(withRefs.issues[0].repairMessage).toContain('@prop_prop_lantern')
    }
  })

  it('非 screenplay 请求或缺少模型流时拒绝执行', async () => {
    const scope = { kind: 'project', id: newProjectId() } as const
    const signal = new AbortController().signal
    const baseExec = {
      runId: chains.newChainRunId(),
      signal,
      progress: () => {},
      protocols: chains.screenplayProtocols['zh-Hans'],
    }
    await expect(chains.executeScreenplayChain(
      { scope, locale: 'zh-Hans', idempotencyKey: 'wrong', chain: 'style', intent: { description: '冷调' } },
      baseExec,
    )).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })

    await expect(chains.executeScreenplayChain(
      {
        scope, locale: 'zh-Hans', idempotencyKey: 'no-model', chain: 'screenplay',
        intent: { instruction: '写一场戏', target: { kind: 'create', title: '渡口' } },
      },
      baseExec,
    )).rejects.toMatchObject({ code: 'HUA_CHAIN_MODEL_UNAVAILABLE' })
  })
})

describe('screenplay chain offline replay & DOC versioning', () => {
  it('从意图、原文切片与承接稿生成候选，确认后新建 script 版本并支持 basisRefs 与过期追溯', async () => {
    const host = await createReplayHost()
    const sourceDoc = host.documents.create(host.scope, {
      kind: 'text', title: '原著章节', content: '废话前缀雨夜渡口，林舟提灯靠岸。废话后缀', author: 'person',
    })
    const prevEp1 = host.documents.create(host.scope, {
      kind: 'script', title: '第1集', content: '# 第一场 旧码头\n林舟收起信封。', author: 'person',
    })
    const prevEp2 = host.documents.create(host.scope, {
      kind: 'script', title: '第2集', content: '# 第二场 河岸\n陈默在桥头等候。', author: 'person',
    })
    const generated = '# 第三场 渡口 夜 外\n\n△ 雨势渐大，林舟提着马灯靠岸，看见桥头等候的陈默。\n\n林舟：信还在我身上。'
    host.stream.mockImplementationOnce(() => reply(generated))

    const source = { documentId: sourceDoc.id, version: 1, range: { from: 4, to: 17 } }
    const continuity = [
      { documentId: prevEp1.id, version: 1 },
      { documentId: prevEp2.id, version: 1 },
    ]
    const request: chains.ChainRequest<'screenplay'> = {
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'screenplay-create-v1',
      chain: 'screenplay',
      intent: {
        instruction: '承接前两集，把原文改编成第三场雨夜会面。',
        target: { kind: 'create', title: '第3集 渡口夜雨' },
        source,
        continuity,
      },
    }

    const { run, outcome } = await host.runScreenplay(request)
    expect(run.status).toBe('succeeded')
    expect(outcome).toMatchObject({
      status: 'succeeded',
      candidate: {
        chain: 'screenplay',
        content: generated,
        basisRefs: [
          { documentId: sourceDoc.id, version: 1 },
          { documentId: prevEp1.id, version: 1 },
          { documentId: prevEp2.id, version: 1 },
        ],
      },
      diagnostics: [],
      receipts: [],
    })

    const snapshots = await chains.readChainInputSnapshots(host.session)
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]?.request.system).toContain(chains.screenplayProtocols['zh-Hans'].system)
    expect(snapshots[0]?.request.system).toContain(chains.screenplayProtocols['zh-Hans'].output)
    const userPayload = JSON.stringify(snapshots[0]?.request.messages)
    expect(userPayload).toContain('雨夜渡口，林舟提灯靠岸。')
    expect(userPayload).not.toContain('废话前缀')
    expect(userPayload).not.toContain('废话后缀')
    expect(userPayload).toContain('林舟收起信封。')
    expect(userPayload).toContain('陈默在桥头等候。')
    expect(userPayload).not.toContain('第3集 渡口夜雨')

    const receipt = host.applyRun(run.id)
    expect(receipt).toMatchObject({ kind: 'document', runId: run.id, version: 1 })
    if (receipt.kind !== 'document') throw new Error('expected document receipt')
    // 重放应用返回同一回执，不重复新建文档。
    expect(host.applyRun(run.id)).toEqual(receipt)
    expect(host.documents.list(host.scope, { kind: 'script' }).filter(doc => doc.id === receipt.documentId)).toHaveLength(1)

    const created = host.documents.read(receipt.documentId, { version: 1 })
    expect(created.document.kind).toBe('script')
    expect(created.document.title).toBe('第3集 渡口夜雨')
    expect(created.content).toBe(generated)
    expect(created.author).toBe('person')
    expect(created.basisRefs).toEqual([
      { documentId: sourceDoc.id, version: 1 },
      { documentId: prevEp1.id, version: 1 },
      { documentId: prevEp2.id, version: 1 },
    ])
    expect(host.documents.staleness(receipt.documentId)).toEqual({ stale: false, changes: [] })

    // 上游原文和承接稿更新后，新剧本能准确追溯失效依据。
    host.documents.save(sourceDoc.id, '新版原著内容', { expectedVersion: 1, author: 'person' })
    host.documents.save(prevEp2.id, '# 第二场 改写\n陈默提前离开。', { expectedVersion: 1, author: 'person' })
    expect(host.documents.staleness(receipt.documentId)).toEqual({
      stale: true,
      changes: [
        { documentId: sourceDoc.id, version: 1, currentVersion: 2 },
        { documentId: prevEp2.id, version: 1, currentVersion: 2 },
      ],
    })
  })

  it('在已有 script 稿件上生成修订候选，确认后追加新版本并保留历史版本与英文协议回放', async () => {
    const host = await createReplayHost()
    const scriptDoc = host.documents.create(host.scope, {
      kind: 'script', title: 'Episode 1', content: '# Scene 1 Harbor Night\nLin steps ashore.', author: 'person',
    })
    const prevDoc = host.documents.create(host.scope, {
      kind: 'script', title: 'Prologue', content: '# Prologue\nA lantern flickers in fog.', author: 'person',
    })
    const revised = '# Scene 1 Harbor Night\n\nLin steps ashore with the brass lantern, spotting Chen on the pier.\n\nLIN\nThe letter is still intact.'
    host.stream.mockImplementationOnce(() => reply(revised))

    const { run } = await host.runScreenplay({
      scope: host.scope,
      locale: 'en',
      idempotencyKey: 'screenplay-save-v2',
      chain: 'screenplay',
      intent: {
        instruction: 'Tighten the dock confrontation while keeping the prologue lantern detail.',
        draft: { documentId: scriptDoc.id, version: 1 },
        continuity: [{ documentId: prevDoc.id, version: 1 }],
        target: { kind: 'save', documentId: scriptDoc.id, expectedVersion: 1 },
      },
    })

    expect(run.status).toBe('succeeded')
    const snapshots = await chains.readChainInputSnapshots(host.session)
    expect(snapshots[0]?.request.system).toContain(chains.screenplayProtocols.en.system)
    expect(snapshots[0]?.request.system).toContain(chains.screenplayProtocols.en.output)

    const receipt = host.applyRun(run.id)
    expect(receipt).toEqual({ kind: 'document', runId: run.id, documentId: scriptDoc.id, version: 2 })
    expect(host.applyRun(run.id)).toEqual(receipt)

    const history = host.documents.history(scriptDoc.id)
    expect(history.map(item => item.version)).toEqual([2, 1])
    expect(host.documents.read(scriptDoc.id, { version: 1 }).content).toBe('# Scene 1 Harbor Night\nLin steps ashore.')
    const v2 = host.documents.read(scriptDoc.id, { version: 2 })
    expect(v2.content).toBe(revised)
    expect(v2.basisRefs).toEqual([
      { documentId: scriptDoc.id, version: 1 },
      { documentId: prevDoc.id, version: 1 },
    ])
  })

  it('离线重放格式包装错误与 @ref 语义错误的连续修复，以及修复耗尽不泄露动态标记', async () => {
    const host = await createReplayHost({ maxRepairs: 2 })
    const raw1 = '{"script":"# 第一场 渡口"}'
    const raw2 = '# 第一场 渡口\n@char_lin 提灯走近 @scene_dock。'
    const raw3 = '```markdown\n# 第一场 渡口\n林舟提灯走近渡口。\n```'
    host.stream
      .mockImplementationOnce(() => reply(raw1))
      .mockImplementationOnce(() => reply(raw2))
      .mockImplementationOnce(() => reply(raw3))

    const { run, outcome } = await host.runScreenplay({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'screenplay-repair-success',
      chain: 'screenplay',
      intent: { instruction: '写渡口开场', target: { kind: 'create', title: '渡口开场' } },
    })

    expect(run).toMatchObject({ status: 'succeeded', stage: 'repair', attempt: 3 })
    expect(outcome).toMatchObject({
      status: 'succeeded',
      candidate: { chain: 'screenplay', content: '# 第一场 渡口\n林舟提灯走近渡口。', basisRefs: [] },
      usage: { metrics: { calls: 3, unknownCalls: 0, inputTokens: 120, outputTokens: 60 } },
    })

    const snapshots = await chains.readChainInputSnapshots(host.session)
    expect(snapshots.map(item => item.attempt)).toEqual([1, 2, 3])
    expect(snapshots[1]?.request.system).toBe(snapshots[0]?.request.system)
    expect(snapshots[1]?.request.messages[0]).toEqual(snapshots[0]?.request.messages[0])
    expect(JSON.stringify(snapshots[1]?.request.messages.slice(1))).toContain('UNEXPECTED_WRAPPER')
    expect(JSON.stringify(snapshots[2]?.request.messages.slice(3))).toContain('@char_lin')
    expect(JSON.stringify(snapshots[2]?.request.messages.slice(3))).toContain('@scene_dock')

    // 修复耗尽时失败落盘，不产生候选，且不把动态 @ref 原文写入持久诊断。
    const exhaustedHost = await createReplayHost({ maxRepairs: 1 })
    exhaustedHost.stream
      .mockImplementationOnce(() => reply('# 第一场\n@char_secret-token 出场。'))
      .mockImplementationOnce(() => reply('# 第一场\n@prop_secret-999 仍未替换。'))

    const exhausted = await exhaustedHost.runScreenplay({
      scope: exhaustedHost.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'screenplay-repair-exhausted',
      chain: 'screenplay',
      intent: { instruction: '写开场', target: { kind: 'create', title: '失败稿' } },
    })

    expect(exhausted.run).toMatchObject({ status: 'failed', stage: 'repair', attempt: 2 })
    expect(exhausted.outcome).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      diagnostics: [
        { code: 'FORBIDDEN_REF_TOKEN', message: '$: 剧本正文不允许包含 @ref 引用标记，请使用自然名称。' },
        { code: 'REPAIR_EXHAUSTED' },
      ],
    })
    expect(exhausted.outcome).not.toHaveProperty('candidate')
    const row = exhaustedHost.database.read(db => db.get('SELECT outcome_json FROM chain_runs WHERE id=?', [exhausted.run.id]))
    expect(String(row?.outcome_json ?? '')).not.toContain('secret-999')
    expect(String(row?.outcome_json ?? '')).not.toContain('secret-token')
  })

  it('接着写只请求后续部分，结果保留已写好的开头，开头无法使用时不提供', async () => {
    expect(chains.splitWrittenText('# 第一场\n林舟靠岸。\n他抬')).toEqual({ text: '# 第一场\n林舟靠岸。\n他抬' })
    expect(chains.splitWrittenText('```markdown\n# 第一场\n')).toEqual({ text: '# 第一场\n' })
    expect(chains.splitWrittenText('只有半行')).toEqual({ text: '只有半行' })
    for (const text of ['', '@char_lin 出场\n']) expect(chains.splitWrittenText(text)).toBeUndefined()

    const host = await createReplayHost()
    const written = { text: '# 第一场\n林舟靠岸。\n他抬', requests: ['写雨夜'] }
    const write = (key: string, opening = written) => host.runScreenplay({
      scope: host.scope, locale: 'zh-Hans', idempotencyKey: key, chain: 'screenplay',
      intent: {
        instruction: '写渡口开场', authorRequest: '节奏快一点', target: { kind: 'create', title: '渡口开场' },
        step: { title: '开场', episode: null, result: '开场', modules: [], mayActivate: [], written: opening },
      },
    })
    host.stream.mockImplementationOnce(() => reply('@char_lin 抬头。')).mockImplementationOnce(() => reply('头。\n灯灭了。'))
    const { outcome } = await write('continue')
    expect(outcome).toMatchObject({ candidate: { content: '# 第一场\n林舟靠岸。\n他抬头。\n灯灭了。' } })
    const [snapshot] = await chains.readChainInputSnapshots(host.session)
    const [message] = snapshot!.request.messages
    expect(JSON.stringify(message)).toContain('节奏快一点')
    for (const field of ['writtenText', 'previousRequests']) expect(JSON.stringify(message)).toContain(field)
    expect(snapshot!.request.system).toContain('`writtenText` 是本步成果已写好的开头')

    const common = '夜色下的渡口。'.repeat(8)
    const original = common + '她把密信交给了船夫。'
    const changed = common + '她收起了信。'
    host.stream.mockImplementationOnce(() => reply(changed))
    expect((await write('changed', { ...written, text: original })).outcome)
      .toMatchObject({ candidate: { content: original + changed } })

    // 模型没有遵守要求而返回整份成果时，开头不重复。
    host.stream.mockImplementationOnce(() => reply('# 第一场\n林舟靠岸。\n他抬头。'))
    expect((await write('whole')).outcome).toMatchObject({ candidate: { content: '# 第一场\n林舟靠岸。\n他抬头。' } })
  })

  it('过期目标版本、过期上游依据、非 script 目标类型与跨域目标在应用时全部拒绝并保留原候选', async () => {
    const host = await createReplayHost()
    const sourceDoc = host.documents.create(host.scope, {
      kind: 'text', title: '大纲', content: '码头对峙', author: 'person',
    })
    const targetScript = host.documents.create(host.scope, {
      kind: 'script', title: '主剧本', content: '# 第一场 初稿', author: 'person',
    })
    const continuityDoc = host.documents.create(host.scope, {
      kind: 'script', title: '承接稿', content: '# 序幕 旧事', author: 'person',
    })
    const storyboardDoc = host.documents.create(host.scope, {
      kind: 'storyboard', title: '分镜', content: 's01 码头', author: 'person',
    })
    const otherProjectDoc = host.documents.create({ kind: 'project', id: newProjectId() }, {
      kind: 'script', title: '其他项目剧本', content: '# 别处', author: 'person',
    })

    // 1. 目标文档版本过期 -> HUA_CHAIN_WRITE_CONFLICT
    host.stream.mockImplementationOnce(() => reply('# 第一场 候选新稿'))
    const conflictRun = await host.runScreenplay({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'stale-target',
      chain: 'screenplay',
      intent: {
        instruction: '按大纲重写主剧本',
        source: { documentId: sourceDoc.id, version: 1 },
        target: { kind: 'save', documentId: targetScript.id, expectedVersion: 1 },
      },
    })
    host.documents.save(targetScript.id, '# 第一场 人工修改稿', { expectedVersion: 1, author: 'person' })
    expect(() => host.applyRun(conflictRun.run.id)).toThrow(expect.objectContaining({
      name: 'ChainError', code: 'HUA_CHAIN_WRITE_CONFLICT',
    }))
    expect(host.documents.read(targetScript.id).version).toBe(2)
    expect(host.documents.read(targetScript.id).content).toBe('# 第一场 人工修改稿')
    expect(host.ctx.chainStore.pendingApplications(conflictRun.run.id)).toEqual([])
    expect(host.ctx.chainJobs.outcome(conflictRun.run.id)).toMatchObject({
      status: 'succeeded', candidate: { chain: 'screenplay', content: '# 第一场 候选新稿' }, receipts: [],
    })

    // 2. 上游承接稿版本过期 -> HUA_CHAIN_STALE_INPUT
    host.stream.mockImplementationOnce(() => reply('# 第二场 承接候选'))
    const staleUpstreamRun = await host.runScreenplay({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'stale-upstream',
      chain: 'screenplay',
      intent: {
        instruction: '承接旧事写第二场',
        draft: { documentId: targetScript.id, version: 2 },
        continuity: [{ documentId: continuityDoc.id, version: 1 }],
        target: { kind: 'save', documentId: targetScript.id, expectedVersion: 2 },
      },
    })
    host.documents.save(continuityDoc.id, '# 序幕 修订', { expectedVersion: 1, author: 'person' })
    expect(() => host.applyRun(staleUpstreamRun.run.id)).toThrow(expect.objectContaining({
      name: 'ChainError', code: 'HUA_CHAIN_STALE_INPUT',
    }))
    expect(host.documents.read(targetScript.id).version).toBe(2)
    expect(host.ctx.chainStore.pendingApplications(staleUpstreamRun.run.id)).toEqual([])
    expect(host.ctx.chainJobs.outcome(staleUpstreamRun.run.id)).toMatchObject({
      status: 'succeeded', candidate: { chain: 'screenplay', content: '# 第二场 承接候选' }, receipts: [],
    })

    // 3. 非 script 目标文档 -> HUA_CHAIN_INVALID_INPUT
    host.stream.mockImplementationOnce(() => reply('# 第一场 误投分镜'))
    const wrongKindRun = await host.runScreenplay({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'wrong-kind',
      chain: 'screenplay',
      intent: {
        instruction: '写一场戏',
        target: { kind: 'save', documentId: storyboardDoc.id, expectedVersion: 1 },
      },
    })
    expect(() => host.applyRun(wrongKindRun.run.id)).toThrow(expect.objectContaining({
      name: 'ChainError', code: 'HUA_CHAIN_INVALID_INPUT',
    }))
    expect(host.documents.read(storyboardDoc.id).version).toBe(1)

    // 4. 跨域保存目标 -> HUA_CHAIN_FORBIDDEN
    host.stream.mockImplementationOnce(() => reply('# 第一场 跨域'))
    const crossScopeRun = await host.runScreenplay({
      scope: host.scope,
      locale: 'zh-Hans',
      idempotencyKey: 'cross-scope',
      chain: 'screenplay',
      intent: {
        instruction: '写一场戏',
        target: { kind: 'save', documentId: otherProjectDoc.id, expectedVersion: 1 },
      },
    })
    expect(() => host.applyRun(crossScopeRun.run.id)).toThrow(expect.objectContaining({
      name: 'ChainError', code: 'HUA_CHAIN_FORBIDDEN',
    }))
    expect(host.documents.read(otherProjectDoc.id).version).toBe(1)
  })
})
