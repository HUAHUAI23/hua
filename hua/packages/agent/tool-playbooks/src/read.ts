/** 只投影当次定位、版本与诊断。正文和候选分别由 DOC 和 CHN 分页读取。 */
import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { InferArgs } from '@deepseek-ai/dsh-tools'
import type { DocumentScope } from '@hua/documents'
import {
  BUILTIN_METHOD_ID, writingReasons, builtinSnapshot, previewStep, PlaybookError, type AutoWriteView, type CharacterSync, type Checkpoint, type MethodId, type ScriptId, type MethodSnapshot, type Playbooks, type RunView, type ScriptView,
} from '@hua/playbooks'
import { focus, integer, position, text } from './input.ts'

const syncReasons: Record<NonNullable<CharacterSync['reason']>, string> = {
  model_unavailable: '未整理。请检查作品的对话模型和连接后重试。',
  budget_exceeded: '未整理。作品会话剩余预算不足，请在预算足够后重试。',
  budget_unavailable: '未整理。请核对模型价格和会话用量后重试。',
  not_started: '未整理。任务未启动，可以重试。',
  invalid_result: '未整理。请核对人物姓名和原文依据后重试。',
  chain_failed: '未整理。写作链未完成，请核对用量后重试。',
  outcome_unknown: '整理结果未知。请核对用量，不能重复派发。',
}

/** 未完成稿单独保存时作品修订号不变，每页都携带同一份全文的标识。
 * @param content - 当前运行保留的完整正文。
 * @returns 供选段改写核对的正文标识。
 */
export function unfinishedVersion(content: string) {
  return createHash('sha256').update(content, 'utf16le').digest('hex')
}

/** 助手访问内置原文时可指定与界面相同的语言。 */
export const builtinLanguage = {
  type: 'string', enum: ['zh-Hans', 'en'], description: '仅用于内置方法 builtin，默认中文，英文传 en。',
} as const

export const read = {
  language: builtinLanguage,
  view: { ...text, enum: ['models', 'methods', 'scripts', 'method', 'prompt', 'script', 'history', 'candidates', 'unfinished', 'episodes', 'changes', 'materials', 'characters', 'references', 'affected', 'suggestions'] },
  id: { type: 'string', description: '列表以外必填，method 和 prompt 传方法 ID，其余传作品 ID。' },
  position,
  limit: { type: 'integer', description: '每页 1–20 条，默认 2。' },
  before: { type: 'object', additionalProperties: false, properties: { updatedAt: integer, id: text }, description: '列表续读用 next.before。' },
  offset: { type: 'integer', description: '详情续读用 next.offset，从 0 开始。' },
} as const

/** 正文每页的字符数。 */
const TEXT_PAGE = 4000

function invalid(): never {
  throw new PlaybookError('HUA_PLY_INVALID_POSITION')
}

/** @param scope - 会话绑定域。
 * @param value - 由 Host 返回的记录。
 * @returns 域内记录。
 */
export function scoped<T extends { scope: DocumentScope }>(scope: DocumentScope, value: T): T {
  if (scope.kind !== value.scope.kind || scope.id !== value.scope.id) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  return value
}

function page<T>(rows: readonly T[], offset: number, limit: number) {
  const end = offset + limit
  return { items: rows.slice(offset, end), ...(end < rows.length && { next: { offset: end, limit } }) }
}

/**
 * @param service - 工作台服务。
 * @param scope - 会话绑定域。
 * @param id - 方法库入口。
 * @param language - 内置原文的语言。
 * @returns 内置原文或域内已发布的方法。
 */
export function libraryMethod(service: Playbooks, scope: DocumentScope, id: string, language: MethodSnapshot['language'] = 'zh-Hans') {
  if (id === BUILTIN_METHOD_ID) return builtinSnapshot(scope, language)
  return scoped(scope, service.method(brandString<MethodId>(id)))
}

/** @param method - 内置原文或已发布的方法。
 * @param offset - 步骤起点。
 * @param limit - 单页步骤数。
 * @returns 阶段与步骤索引，省略写作指令。
 */
export function preview(method: MethodSnapshot, offset = 0, limit = 2) {
  const steps = method.stages.flatMap(stage => stage.steps.map(step => ({
    ...(step.model && { model: { ...step.model } }),
    ...(method.formatVersion === 2 && {
      modules: [...step.modules ?? []], mayActivate: [...step.mayActivate ?? []], checkpoint: step.checkpoint ?? 'required',
      ...(stage.steps.at(-1) === step && { deliverable: stage.deliverable ?? step.title }),
    }),
    stageId: stage.id, stage: stage.title.slice(0, 24), stepId: step.id, title: step.title.slice(0, 24), scope: step.scope,
  })))
  return { status: 'method', methodId: method.id, formatVersion: method.formatVersion, stageCount: method.stageCount, ...page(steps, offset, limit) }
}

/** @param cp - 已落库的检查点。
 * @returns 固定到该次保存的文档版本。
 */
export function receipt(cp: Checkpoint) {
  return { checkpointId: cp.id, document: { documentId: cp.documentId, version: cp.version } }
}

/** @param run - 本次读取的运行。
 * @returns 后台任务、候选链与安全诊断。
 */
export function running(run: RunView) {
  return {
    scriptId: run.scriptId, position: { ...run.position }, runId: run.id, status: run.state,
    ...(run.jobId && { jobId: run.jobId }), ...(run.chainRunId && { chainRunId: run.chainRunId }),
    ...run.progress,
    ...(run.reason && { reason: writingReasons[run.reason] }),
    ...(run.errorCode && { errorCode: run.errorCode }), ...(run.chainErrorCode && { causeCode: run.chainErrorCode }),
    ...(run.usage && { usage: run.usage.metrics.unpriced
      ? { ...run.usage.metrics } : { amount: run.usage.amount, currency: run.usage.currency } }),
  }
}

/**
 * @param auto - 本次读取或启动的分集连写状态。
 * @returns 供模型摘要与任务核对使用的紧凑连写快照。
 */
export function autoWriting(auto: AutoWriteView) {
  return {
    autoWriteId: auto.id,
    scriptId: auto.scriptId,
    stageId: auto.stageId,
    fromEpisode: auto.fromEpisode,
    toEpisode: auto.toEpisode,
    status: auto.state,
    position: { ...auto.position },
    completedSteps: auto.completedSteps,
    totalSteps: auto.totalSteps,
    writtenEpisodes: [...auto.writtenEpisodes],
    ...(auto.currentRunId && { runId: auto.currentRunId }),
    ...(auto.reason && { reason: writingReasons[auto.reason] }),
    ...(auto.pauseReason && { pauseReason: auto.pauseReason }),
    ...(auto.missing && { missing: { ...auto.missing } }),
    ...(auto.errorCode && { errorCode: auto.errorCode }),
    ...(auto.chainErrorCode && { causeCode: auto.chainErrorCode }),
  }
}

function summary(work: ScriptView) {
  const latest = work.checkpoints.at(-1)
  const active = work.activeRun
  const here = active && active.position.stageId === work.focus.stageId && active.position.stepId === work.focus.stepId
    && active.position.episode === work.focus.episode
  return {
    status: 'script', scriptId: work.id, revision: work.revision, position: { ...work.focus }, actions: [...work.actions],
    source: { ...work.source }, episodeCount: work.episodeCount,
    ...(work.suggestedEpisodeCount && { suggestedEpisodeCount: work.suggestedEpisodeCount }),
    ...(work.creativeNotes && { creativeNotes: work.creativeNotes }),
    ...(latest && receipt(latest)),
    ...(work.affectedDrafts && { affectedCount: work.affectedDrafts.length }),
    ...(work.pendingSync && { pendingSync: [...work.pendingSync] }),
    ...(work.keepChanges && { keepChanges: work.keepChanges }),
    ...(work.references?.some(ref => ref.position && ref.pendingVersion) && { pendingReferences: true }),
    ...(here ? running(active) : active && { activeRunId: active.id }),
    ...(work.autoWrite && { autoWrite: autoWriting(work.autoWrite) }),
    ...(work.stoppedRun?.reason && { stopped: { runId: work.stoppedRun.runId, reason: writingReasons[work.stoppedRun.reason] } }),
    ...(work.unfinished && { unfinished: {
      runId: work.unfinished.runId, status: work.unfinished.state, characters: work.unfinished.text.length, continuable: work.unfinished.continuable,
      ...(here && active.state === 'awaiting_checkpoint' && { candidateRunId: active.id }),
    } }),
    ...(work.waiting.length && { waiting: work.waiting.slice(0, 2).map(p => ({ ...p })) }),
    ...(work.changes.length && { status: 'stale', changes: work.changes.slice(0, 1).map(change => ({
      ...change, position: change.position && { ...change.position },
    })) }),
  }
}

/** @param service - 共享工作台。
 * @param scope - 会话作用域。
 * @param args - 分页和定位条件。
 * @returns 仅按要求预览时含方法指导的单页。
 */
export function lookup(service: Playbooks, scope: DocumentScope, args: InferArgs<typeof read>) {
  const { view, id, before, limit = 2, offset = 0 } = args
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20 || !Number.isSafeInteger(offset) || offset < 0) invalid()
  if (view === 'models') {
    if (id !== undefined || args.position || before) invalid()
    return service.listModels?.(scope).then(models => ({
      status: view, ...page(models.map(item => ({ ...item })), offset, limit),
    })) ?? { status: view, items: [] }
  }
  if (view === 'methods' || view === 'scripts') {
    if (id !== undefined || args.position || args.offset !== undefined) invalid()
    if (view === 'scripts') {
      const result = service.list(scope, { limit, ...(before && { before: { updatedAt: before.updatedAt, id: brandString<ScriptId>(before.id) } }) })
      const items = result.items.map(item => ({ id: item.id, title: item.title.slice(0, 24), revision: item.revision,
        archived: item.archived, episodeCount: item.episodeCount, excerpt: item.excerpt }))
      const next = result.next?.before
      return { status: view, items, ...(next && { next: { limit, before: { ...next } } }) }
    }
    const first = !before
    const personalLimit = first ? limit - 1 : limit
    const result = service.listMethods(scope, {
      limit: Math.max(1, personalLimit),
      ...(before && before.id !== BUILTIN_METHOD_ID && { before: { updatedAt: before.updatedAt, id: brandString<MethodId>(before.id) } }),
    })
    const active = result.defaultMethod?.id ?? BUILTIN_METHOD_ID
    const rows = result.items.slice(0, personalLimit)
    if (first) rows.unshift(builtinSnapshot(scope, args.language ?? 'zh-Hans'))
    const items = rows.map(item => ({
      id: item.id, name: item.name.slice(0, 24), stageCount: item.stageCount,
      ...(item.id === active && { isDefault: true }), ...(item.id === BUILTIN_METHOD_ID && { builtin: true }),
    }))
    const next = personalLimit === 0 && result.items.length
      ? { id: BUILTIN_METHOD_ID, updatedAt: 0 }
      : result.next?.before
    return { status: view, items, ...(next && { next: { limit, before: { ...next } } }) }
  }
  if (!id || before) invalid()
  if (view === 'prompt') {
    const position = args.position ?? invalid()
    const method = libraryMethod(service, scope, id, args.language)
    const stage = method.stages.find(item => item.id === position.stageId) ?? invalid()
    const step = stage.steps.find(item => item.id === position.stepId) ?? invalid()
    const content = previewStep(method, stage, step)
    if (offset >= content.length) invalid()
    const end = offset + TEXT_PAGE
    return { status: view, methodId: method.id, text: content.slice(offset, end),
      ...(end < content.length && { next: { offset: end, position, ...(args.language && { language: args.language }) } }) }
  }
  if (view === 'method') {
    if (args.position) invalid()
    const result = preview(libraryMethod(service, scope, id, args.language), offset, limit)
    if (id === BUILTIN_METHOD_ID && args.language && result.next) {
      return { ...result, next: { ...result.next, language: args.language } }
    }
    return result
  }
  const work = scoped(scope, service.read(brandString<ScriptId>(id), args.position && focus(args.position), view === 'suggestions'))
  if (view === 'script') {
    if (args.offset !== undefined || args.limit !== undefined) invalid()
    return summary(work)
  }
  const key = {
    status: view, scriptId: work.id, revision: work.revision,
    ...(view !== 'episodes' && { position: { ...work.focus } }),
  }
  if (view === 'unfinished') {
    const { runId, text: content } = work.unfinished ?? invalid()
    const end = offset + TEXT_PAGE
    const draft = { runId, expectedRevision: work.revision, textVersion: unfinishedVersion(content) }
    return { ...key, runId, draft, text: content.slice(offset, end), ...(end < content.length && { next: { offset: end } }) }
  }
  if (view === 'candidates') return { ...key, ...page((work.candidateVersions ?? []).map(item => ({ ...item })), offset, limit) }
  if (view === 'characters') return {
    ...key, sync: (work.characterSync ?? []).map(job => ({
      ...job, ...(job.reason && { message: syncReasons[job.reason] }),
    })),
    ...page((work.characters ?? []).map(item => ({
      ...item, edited: [...item.edited], differences: item.differences.map(d => ({ ...d })),
      sources: Object.fromEntries(Object.entries(item.sources).map(([key, source]) => [key, { ...source }])),
    })), offset, limit),
  }
  if (view === 'suggestions') {
    const changes = work.suggestions ?? invalid()
    return { ...key, runId: work.activeRun?.id ?? invalid(), ...page(changes.map((change, i) => ({
      index: i + 1, ...change,
    })), offset, limit) }
  }
  if (view === 'affected') return {
    ...key, ...page((work.affectedDrafts ?? []).map(item => ({
      ...item, position: { ...item.position },
      changes: item.changes.map(c => ({ ...c, position: c.position && { ...c.position } })),
    })), offset, limit),
  }
  if (view === 'references') return {
    ...key, ...(work.referenceKey && { referenceKey: work.referenceKey }),
    ...(work.referencesConfirmed !== undefined && { referencesConfirmed: work.referencesConfirmed }),
    ...page((work.references ?? []).map(ref => ({
      title: ref.title, documentId: ref.documentId, version: ref.version, position: ref.position && { ...ref.position },
      ...(ref.position && ref.pendingVersion && { pendingVersion: ref.pendingVersion }),
    })), offset, limit),
  }
  if (view === 'materials') return { ...key, ...page((work.supplements ?? []).map(item => ({ ...item })), offset, limit) }
  if (view === 'episodes') return { ...key, ...page(work.episodes.map(e => ({ ...e })), offset, limit) }
  if (view === 'changes') return { ...key, ...page(work.changes.map(c => ({ ...c, position: c.position && { ...c.position } })), offset, limit) }
  return { ...key, ...page(work.checkpoints.map(cp => ({ ...receipt(cp), seq: cp.seq, kind: cp.kind })), offset, limit) }
}
