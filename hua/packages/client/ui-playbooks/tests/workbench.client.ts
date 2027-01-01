/** 文字创作界面测试共用的内存服务与渲染入口。 */
import type { SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { Context } from '@deepseek-ai/cordis'
import type { SessionBinding, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { chainDefinitions, ChainRegistry, createFakeChains, type ChainCompletion, type ChainRequest } from '@hua/chains'
import { createFakeDocuments, type DocumentId, type DocumentScope } from '@hua/documents'
import { writingSessionId } from '@hua/playbooks/types'
import {
  createFakePlaybooks,
  previewMethodImport,
  type CreateScriptInput,
  type MethodDefinition,
  type MethodId,
  type Page,
  type PlaybookWatchFrame,
  type Position,
  type RunView,
  type ScriptId,
  type StageId,
  type StepId,
  type WritingFrame,
} from '@hua/playbooks'
import type { TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { act, fireEvent, screen } from '@testing-library/react'
import { expect, onTestFinished, vi } from 'vitest'
import { en, zh, type PlaybookCanvasSummary, type PlaybookNavigateTarget, type PlaybooksActions } from '../src/client/index.ts'

/**
 * 在 ui-kit 下拉框中选择一项。
 * @param testId - 下拉按钮。
 * @param name - 选项名称。
 */
export async function choose(testId: string, name: string | RegExp): Promise<void> {
  fireEvent.click(screen.getByTestId(testId))
  fireEvent.click(await screen.findByRole('menuitem', { name }))
}

/** 文档词典由 ui-documents 自行测试，这里只显示键名。 */
export const documentCopy: DocumentCopy = (key: string) => key

export const stageId = brandString<StageId>('drafting')
export const stepId = brandString<StepId>('episode-script')

export const SAMPLE_METHOD_DEF: MethodDefinition = {
  name: 'Short Episodic Method',
  formatVersion: 1,
  language: 'zh-Hans',
  delivery: { stageId, stepId },
  stages: [{
    id: stageId,
    title: 'Episode Drafting',
    episodic: { batchSize: 2, resumeStep: stepId, continuity: 1 },
    steps: [{
      id: stepId,
      title: 'Script Draft',
      instruction: 'Write one episode from the source text.',
      scope: 'episode',
      context: [{ kind: 'source' }, { kind: 'continuity', count: 1 }],
    }],
  }],
}

export function createTranslator(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaPlaybooks', { en, zh }), 'test: playbooks dictionaries')
  locale.setLocale(language)
  return locale.bind('huaPlaybooks')
}

/**
 * @param sessionId - 会话 ID。
 * @param ready - 接通的时刻，省略时立即接通。
 * @returns 会话引用和释放记录。
 */
export function createFakeSessionRef(sessionId: SessionId, ready = Promise.resolve()) {
  const release = vi.fn<SessionReference['release']>()
  const selection = {
    subscribe: () => () => {},
    getSnapshot: () => ({ next: { model: 'test-model' } }),
  }
  const session: Pick<SessionBinding['session'], 'sessionId' | 'projections'> = {
    sessionId,
    projections: { faceOf: key => key === 'huaCanvas' ? { ...selection, getSnapshot: () => null } : selection },
  }
  const binding = { sessionId, session } as SessionBinding
  const ref: SessionReference = {
    sessionId,
    binding,
    ready: ready.then(() => binding),
    release,
    [Symbol.dispose]: release,
  }
  return { ref, release }
}

export function createFakeWorkbench(canvases: readonly PlaybookCanvasSummary[]) {
  const documents = createFakeDocuments()
  const unused = (): never => { throw new Error('unused') }
  const execute = vi.fn(async (request: ChainRequest): Promise<ChainCompletion> => {
    if (request.chain !== 'screenplay') return unused()
    const { source, continuity = [] } = request.intent
    return {
      status: 'succeeded',
      usage: { currency: 'CNY', amount: 1, metrics: { calls: 1 } },
      diagnostics: [],
      candidate: { chain: 'screenplay', content: 'draft', basisRefs: [...(source ? [source] : []), ...continuity] },
    }
  })
  const registry = new ChainRegistry(chainDefinitions.map(({ key }) => ({
    key,
    execute,
    protocols: { en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' } },
  })))
  const price = { currency: 'CNY', amount: 1, metrics: { calls: 1 } }
  const { chains, playbooks: privileged } = createFakeChains({
    registry,
    canAccess: () => true,
    quote: () => price,
    approved: () => true,
    targets: {
      documents,
      storyAssets: { get: unused, manifest: unused, upsert: unused },
      styleProfiles: { read: unused, save: unused },
      insertPlan: unused,
      generation: { spec: unused },
      resolveBinding: unused,
    },
  })
  let version = 0
  let frame: PlaybookWatchFrame | undefined
  const waiting = new Set<() => void>()

  const playbooks = createFakePlaybooks({
    documents,
    canAccess: () => true,
    chains,
    playbookChains: privileged,
    approved: () => true,
    origin: () => ({ author: 'person' }),
    onChanged: event => {
      version += 1
      frame = { kind: 'changed', epoch: 'test', sequence: version, event }
      for (const wake of [...waiting]) wake()
    },
  })
  const changed = async (seen: number, signal: AbortSignal) => {
    while (version === seen && !signal.aborted) {
      await new Promise<void>(resolve => {
        const wake = () => { waiting.delete(wake); resolve() }
        waiting.add(wake)
        signal.addEventListener('abort', wake, { once: true })
      })
    }
  }
  const announce = async (run: RunView) => {
    version += 1
    frame = { kind: 'run', epoch: 'test', sequence: version, event: { ...run, runId: run.id } }
    await act(async () => { for (const wake of [...waiting]) wake() })
  }
  /** 等运行到达指定状态，再像 Host 一样把它推送给界面。 */
  const settle = async (scriptId: ScriptId, state: RunView['state'] = 'awaiting_checkpoint') => {
    const id = playbooks.read(scriptId).activeRun!.id
    await vi.waitFor(() => { expect(playbooks.reconcile(id).state).toBe(state) })
    await announce(playbooks.reconcile(id))
  }

  let writing: WritingFrame = { kind: 'idle' }
  let connected = true
  const wakeAll = () => act(async () => {
    version += 1
    for (const wake of [...waiting]) wake()
  })
  /** 把活动运行此刻的过程发给界面，首帧总是当前全文。 */
  const announceWriting = async (scriptId: ScriptId, live: Partial<{
    text: string, thinking: string, phase: Extract<WritingFrame, { kind: 'writing' }>['phase'], elapsedMs: number, idleMs: number
  }> = {}) => {
    const { source, activeRun } = playbooks.read(scriptId)
    const run = activeRun!
    writing = {
      kind: 'writing', runId: run.id, position: run.position, materials: [{ ...source, position: null }],
      phase: live.phase ?? 'writing', elapsedMs: live.elapsedMs ?? 0, idleMs: live.idleMs ?? 0,
      text: { offset: 0, append: live.text ?? '' }, thinking: { offset: 0, append: live.thinking ?? '' },
    }
    await wakeAll()
  }
  const watchWriting = vi.fn<NonNullable<PlaybooksActions['watchWriting']>>(async function* (_, signal) {
    for (;;) {
      if (!connected) throw new Error('offline')
      const seen = version
      yield writing
      await changed(seen, signal)
      if (signal.aborted) return
    }
  })

  const openCanvas = vi.fn<PlaybooksActions['openCanvas']>()
  const openDocuments = vi.fn<NonNullable<PlaybooksActions['openDocuments']>>().mockResolvedValue(true)
  const retainSession = vi.fn((sessionId: SessionId) => createFakeSessionRef(sessionId).ref)
  const ensureWritingSession = vi.fn(async (scriptId: ScriptId) => ({
    sessionId: writingSessionId(scriptId),
  }))

  let navigateListener: ((target: PlaybookNavigateTarget) => void) | undefined

  const publishMethod = vi.fn(async (scope: DocumentScope, definition: MethodDefinition) => playbooks.publish(scope, definition))
  const actions: PlaybooksActions = {
    listStoryAssets: async () => [],
    listCanvases: vi.fn(async () => canvases),
    listScripts: vi.fn(async (scope: DocumentScope, page?: Page) => playbooks.list(scope, page)),
    readScript: vi.fn(async (id: ScriptId, focus?: Position) => playbooks.read(id, focus)),
    readHistory: async id => playbooks.history(id),
    createScript: vi.fn(async (scope: DocumentScope, input: CreateScriptInput) => playbooks.create(scope, input)),
    listMethods: vi.fn(async (scope: DocumentScope, page?: Page) => playbooks.listMethods(scope, page)),
    readMethod: vi.fn(async (id: MethodId) => playbooks.method(id)),
    publishMethod,
    copyMethod: async (scope, id, name) => playbooks.copyMethod(scope, id, name),
    renameMethod: async (scope, id, name) => playbooks.renameMethod(scope, id, name),
    deleteMethod: async (scope, id) => { playbooks.deleteMethod(scope, id) },
    setDefaultMethod: async (scope, id) => { playbooks.setDefaultMethod(scope, id) },
    previewMethodImport: async (_scope, json) => previewMethodImport(json),
    listSourceDocuments: vi.fn(async (scope: DocumentScope) => documents.list(scope)),
    createFromText: async (scope, input) => playbooks.createFromText(scope, input, 'person'),
    updateScript: async (edit, change) => playbooks.update(edit, change),
    removeScript: async edit => { playbooks.remove(edit) },
    saveSource: vi.fn(async (id: DocumentId, content: string, expectedVersion: number) => {
      const { version } = documents.save(id, content, { expectedVersion, author: 'person' })
      return { documentId: id, version }
    }),
    readChainOutcome: async (_session, id) => chains.outcome(id) ?? null,
    readDraft: async (id, version) => documents.read(id, version === undefined ? undefined : { version }),
    draftStaleness: async id => documents.staleness(id),
    draftHistory: async id => documents.history(id),
    restoreDraft: async (id, version, expectedVersion) => {
      documents.restoreVersion(id, version, { expectedVersion, author: 'person' })
    },
    estimate: async step => playbooks.estimate(step),
    estimateAutoWrite: async request => playbooks.estimateAutoWrite(request),
    startAutoWrite: async (request, quoteId, requestId) => {
      const started = playbooks.startAutoWrite(request, quoteId, requestId)
      const pump = () => {
        const current = playbooks.read(request.scriptId)
        if (current.autoWrite?.state !== 'running') return
        const run = current.activeRun
        if (run?.chainRunId && chains.outcome(run.chainRunId)) {
          playbooks.reconcile(run.id)
          version += 1
          frame = { kind: 'changed', epoch: 'test', sequence: version, event: { scope: current.scope, methodId: current.methodId, scriptId: request.scriptId } }
          for (const wake of [...waiting]) wake()
        }
        if (playbooks.read(request.scriptId).autoWrite?.state === 'running') setTimeout(pump, 5)
      }
      setTimeout(pump, 0)
      return started
    },
    stopAutoWrite: async (id, autoId) => playbooks.stopAutoWrite(id, autoId),
    openModelPrice: vi.fn(),
    run: async (step, id, request) => playbooks.run(step, id, request),
    cancel: async id => playbooks.cancel(id),
    reconcile: async id => playbooks.reconcile(id),
    decide: async (edit, id, action) => playbooks.decide(edit, id, action),
    exportWork: async (id, options) => playbooks.exportWork(id, options),
    startProduction: async () => {},
    handoff: async (id, episode) => playbooks.handoff(id, episode),
    watchChain: async function* (_, id, signal) {
      for (;;) {
        const seen = version
        const outcome = chains.outcome(id) ?? null
        yield { run: chains.get(id), outcome }
        if (outcome) return
        await changed(seen, signal)
        if (signal.aborted) return
      }
    },
    watchScript: async function* (_, signal) {
      for (;;) {
        const seen = version
        await changed(seen, signal)
        if (signal.aborted) return
        if (frame) yield frame
      }
    },
    watchWriting,
    previewReopen: async target => playbooks.previewReopen(target),
    reopen: async (target, fingerprint) => playbooks.reopen(target, fingerprint, 'person'),
    amend: async (step, draft) => playbooks.amend(step, draft),
    ensureWritingSession,
    retainSession,
    openCanvas,
    openDocuments,
    onNavigate: listener => {
      navigateListener = listener
      return () => {
        if (navigateListener === listener) navigateListener = undefined
      }
    },
  }

  return {
    price,
    documents,
    execute,
    playbooks,
    settle,
    announceRun: announce,
    announceChange: async (event: Extract<PlaybookWatchFrame, { kind: 'changed' }>['event']) => {
      version += 1
      frame = { kind: 'changed', epoch: 'test', sequence: version, event }
      await act(async () => { for (const wake of [...waiting]) wake() })
    },
    announceWriting,
    watchWriting,
    setConnected: async (value: boolean) => {
      connected = value
      await wakeAll()
    },
    publishMethod,
    actions,
    openCanvas,
    openDocuments,
    retainSession,
    ensureWritingSession,
    emitNavigate: (target: PlaybookNavigateTarget) => { navigateListener?.(target) },
  }
}

const chained = (name: string) => ({ stageId: brandString<StageId>(name), stepId: brandString<StepId>(name) })
const synopsisAt = chained('synopsis')
const outlineAt = chained('outline')
const beatsAt = chained('beats')
const scriptAt = chained('script')

/** 梗概、大纲之后，分集剧本逐集依赖分集细纲。 */
export const FOLLOWING_METHOD: MethodDefinition = {
  name: '四步短剧', formatVersion: 1, language: 'zh-Hans',
  delivery: scriptAt,
  stages: [{
    id: synopsisAt.stageId, title: '梗概',
    steps: [{ id: synopsisAt.stepId, title: '梗概', instruction: '把原文整理成梗概：受众、主角、目标和核心冲突。保留作者已经写下的内容。', scope: 'series', context: [{ kind: 'source' }] }],
  }, {
    id: outlineAt.stageId, title: '大纲',
    steps: [{ id: outlineAt.stepId, title: '大纲', instruction: '把梗概扩展为完整大纲：主要事件、人物关系、因果和结局。', scope: 'series',
      context: [{ kind: 'source' }, { kind: 'step', ...synopsisAt }] }],
  }, {
    id: beatsAt.stageId, title: '分集细纲', episodic: { batchSize: 3, resumeStep: beatsAt.stepId, continuity: 1 },
    steps: [{ id: beatsAt.stepId, title: '分集细纲', instruction: '写本集细纲：按顺序列出场次、每场发生的变化和结尾钩子，并承接上一集。', scope: 'episode',
      context: [{ kind: 'step', ...outlineAt }, { kind: 'continuity', count: 1 }] }],
  }, {
    id: scriptAt.stageId, title: '分集剧本',
    episodic: { batchSize: 3, resumeStep: scriptAt.stepId, continuity: 1, follows: beatsAt.stageId },
    steps: [{ id: scriptAt.stepId, title: '分集剧本', instruction: '按本集细纲写可拍摄的剧本，包含场景标题、动作和对白，并承接上一集。', scope: 'episode',
      context: [{ kind: 'follows_delivery', stageId: beatsAt.stageId }, { kind: 'continuity', count: 1 }, { kind: 'step', ...outlineAt }] }],
  }],
}

const planning = brandString<StageId>('planning')
const outline = brandString<StepId>('outline')
const cast = brandString<StepId>('cast')

/** 两个阶段：全篇的梗概与人物，之后逐集写正文。 */
export const STAGED_METHOD: MethodDefinition = {
  name: '短剧写作', formatVersion: 1, language: 'zh-Hans',
  delivery: { stageId, stepId },
  stages: [{
    id: planning, title: '故事梳理',
    steps: [
      { id: outline, title: '故事梗概', instruction: '写出故事梗概。', scope: 'series', context: [{ kind: 'source' }] },
      { id: cast, title: '人物设定', instruction: '写出主要人物。', scope: 'series',
        context: [{ kind: 'source' }, { kind: 'step', stageId: planning, stepId: outline }] },
    ],
  }, {
    id: stageId, title: '分集写作', episodic: { batchSize: 2, resumeStep: stepId, continuity: 1 },
    steps: [{ id: stepId, title: '分集正文', instruction: '写出本集正文。', scope: 'episode',
      context: [{ kind: 'source' }, { kind: 'step', stageId: planning, stepId: cast }] }],
  }],
}

/** {@link STAGED_METHOD} 的位置。 */
export const at = {
  outline: { stageId: planning, stepId: outline, episode: null },
  cast: { stageId: planning, stepId: cast, episode: null },
  episode: (episode: number): Position => ({ stageId, stepId, episode }),
} as const

/** @param send - 接收选段处理后的普通消息。
 * @returns 供工作台用例模拟主输入框的注册、固定操作与普通消息提交。
 */
export function passageComposer(send: (text: string) => Promise<void>) {
  type Register = SessionInput['registerMessageReference']
  let reference: Parameters<Register>[0] | undefined
  function submit(text: string, fixed = false) {
    const message = reference?.({ text, draft: text, fixed, mode: 'queue' })
    if (!message) return
    const reject = message.onSubmit?.()
    void send(message.text).catch(() => { reject?.() })
  }
  const registerMessageReference: Register = provide => {
    reference = provide
    return {
      submit: text => { submit(text, true) },
      dispose: () => { if (reference === provide) reference = undefined },
    }
  }
  return { registerMessageReference, submit }
}
