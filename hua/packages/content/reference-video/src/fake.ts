/** 可由测试显式推进 job 的内存参考片服务。 */
import type { Logger } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ModelKey } from '@hua/contracts'
import { DocumentError, type DocumentId, type Documents, type DocumentScope } from '@hua/documents'
import { uuidv7, type MediaObjectId } from '@hua/ids'
import {
  ReferenceVideoError, type AnalysisInput, type Approval, type Reference, type ReferenceChanged, type ReferenceErrorCode,
  type ReferenceId, type ReferenceVideo, type RefProgress, type RefRun, type RefRunId,
  type Sample, type SampleId,
} from './contract.ts'
import { checkApproval, checkReplayApproval, quote, requestDigest, sampleFrames, type FakeSource, type FakeVisionModel } from './fake-analysis.ts'
import { editShots, readPage, readShots, validateShots } from './fake-shots.ts'
import type { Shot } from './shots.ts'

/** 每次调用重新解析可信作用域、文档、媒体与模型能力。 */
export interface FakeReferenceVideoOptions {
  readonly current: () => { scope: DocumentScope; sessionId: SessionId }
  readonly documents: Pick<Documents, 'read' | 'save'>
  readonly media: (scope: DocumentScope, id: MediaObjectId) => FakeSource | undefined
  readonly model: (key: ModelKey) => FakeVisionModel | undefined
  /** 接收 fake 内存提交通知的测试回调，不代表 Cordis 事件。 */
  readonly changed?: (event: ReferenceChanged) => void
  /** 接收 fake 运行进度的测试回调，不代表 Cordis 事件。 */
  readonly progress?: (event: RefProgress) => void
  readonly logger?: Logger
}

/** 失败和中断可保留部分预览，但不能采纳。 */
export type FakeOutcome =
  | { readonly state: 'succeeded'; readonly shots: readonly Shot[] }
  | { readonly state: 'failed' | 'interrupted'; readonly errorCode: ReferenceErrorCode; readonly shots?: readonly Shot[] }

/** 测试控制执行时机，消费方仅需 ReferenceVideo。 */
export interface FakeReferenceVideo extends ReferenceVideo {
  /**
   * @param runId - 允许出队的运行。
   */
  start(runId: RefRunId): void
  /**
   * @param runId - 执行器完成或已响应取消的运行。
   * @param outcome - 迟到的分析结果不能覆盖取消。
   */
  settle(runId: RefRunId, outcome: FakeOutcome): void
}

interface Binding {
  readonly reference: Reference
  readonly samples: Map<SampleId, Sample>
  detached: boolean
  latest?: Run
}

interface Run {
  readonly input: AnalysisInput
  readonly approval: Approval
  readonly digest: string
  view: RefRun
  shots: readonly Shot[]
}

function sameScope(a: DocumentScope, b: DocumentScope): boolean {
  return a.kind === b.kind && a.id === b.id
}

function notFound(): never {
  throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
}

function active(run?: Run): boolean {
  return run?.view.state === 'queued' || run?.view.state === 'running' || run?.view.state === 'cancelling'
}

/**
 * @param options - 内存 DOC、当前调用方与可控媒体、模型夹具。
 * @returns 可注入 ctx.referenceVideo 的独立服务，不读取文件或调用模型。
 */
export function createFakeReferenceVideo(options: FakeReferenceVideoOptions): FakeReferenceVideo {
  const bindings = new Map<ReferenceId, Binding>()
  const runs = new Map<RefRunId, Run>()

  function notify<T>(listener: ((event: T) => void) | undefined, event: T): void {
    try {
      listener?.(structuredClone(event))
    } catch (error) {
      options.logger?.warn('Reference video listener failed after commit', { error })
    }
  }

  function document(scope: DocumentScope, id: DocumentId) {
    if (!sameScope(options.current().scope, scope)) notFound()
    let doc
    try {
      doc = options.documents.read(id)
    } catch (error) {
      if (error instanceof DocumentError && error.code === 'HUA_DOC_NOT_FOUND') notFound()
      throw error
    }
    if (!sameScope(scope, doc.document.scope)) notFound()
    if (doc.document.kind !== 'storyboard') throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE')
    return doc
  }

  function source(scope: DocumentScope, mediaId: MediaObjectId): FakeSource {
    const media = options.media(scope, mediaId)
    if (!media) notFound()
    if (!media.hasVideo || !Number.isSafeInteger(media.durationMs) || media.durationMs <= 0) {
      throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE')
    }
    return media
  }

  function lookup(id: ReferenceId) {
    const binding = bindings.get(id)
    if (!binding || binding.detached) notFound()
    const { reference } = binding
    const doc = document(reference.scope, reference.documentId)
    const media = source(reference.scope, reference.mediaId)
    if (media.sha256 !== reference.sha256 || media.durationMs !== reference.durationMs) {
      throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE')
    }
    return { binding, reference, doc, media }
  }

  function runFor(id: RefRunId, referenceId: ReferenceId): Run {
    const run = runs.get(id)
    if (!run || run.view.referenceId !== referenceId) notFound()
    return run
  }

  function ownedRun(id: RefRunId): Run {
    const run = runs.get(id)
    if (!run) notFound()
    lookup(run.view.referenceId)
    return run
  }

  function publish(run: Run, state: RefRun['state'], errorCode?: ReferenceErrorCode): void {
    const { jobId, seq, ...progress } = run.view
    const event: RefProgress = {
      ...progress, state, seq: seq + 1, done: state === 'succeeded' ? progress.total : progress.done,
      ...(errorCode ? { errorCode } : {}),
    }
    run.view = { ...event, jobId }
    notify(options.progress, event)
  }

  function estimate(input: AnalysisInput) {
    const { reference, media, binding } = lookup(input.referenceId)
    return quote(input, reference, media, binding.samples.get(input.sampleId), options.model(input.model))
  }

  return {
    list(scope) {
      if (!sameScope(scope, options.current().scope)) notFound()
      const visible: Reference[] = []
      for (const { reference, detached } of bindings.values()) {
        if (detached || !sameScope(scope, reference.scope)) continue
        try {
          visible.push(lookup(reference.referenceId).reference)
        } catch (error) {
          if (!(error instanceof ReferenceVideoError && error.code === 'HUA_REF_NOT_FOUND')) throw error
        }
      }
      return structuredClone(visible)
    },

    attach(scope, documentId, mediaId) {
      document(scope, documentId)
      const { durationMs, sha256 } = source(scope, mediaId)
      for (const { reference, detached } of bindings.values()) {
        if (detached || reference.documentId !== documentId) continue
        lookup(reference.referenceId)
        if (reference.mediaId !== mediaId) throw new ReferenceVideoError('HUA_REF_BUSY')
        return structuredClone(reference)
      }
      const referenceId = brandString<ReferenceId>(uuidv7())
      const reference = { referenceId, scope: structuredClone(scope), documentId, mediaId, durationMs, sha256, rev: 1 }
      bindings.set(referenceId, { reference, detached: false, samples: new Map() })
      notify(options.changed, { scope, referenceId, documentId, rev: 1, operation: 'attach' })
      return structuredClone(reference)
    },

    read(id, query) {
      const { binding, reference, doc } = lookup(id)
      const selected = query.runId === undefined ? undefined : runFor(query.runId, id)
      const run = selected ?? binding.latest
      const shots = selected ? selected.shots : readShots(doc.content)
      return structuredClone(readPage(shots, query, { reference, version: doc.version, ...(run && { run: run.view }) }))
    },

    sample(id, range) {
      return new Promise(resolve => {
        const { binding, reference, media } = lookup(id)
        resolve(structuredClone(sampleFrames(reference, media, range, binding.samples)))
      })
    },

    estimate,

    analyze(input, key, approval) {
      const { binding, reference } = lookup(input.referenceId)
      const { scope, referenceId } = reference
      const digest = requestDigest(input)
      for (const run of runs.values()) {
        if (run.approval.key !== key || !sameScope(scope, run.view.scope)) continue
        if (run.digest !== digest) throw new ReferenceVideoError('HUA_REF_KEY_CONFLICT')
        checkReplayApproval(run.approval, approval, options.current().sessionId)
        return structuredClone(run.view)
      }
      if (active(binding.latest)) throw new ReferenceVideoError('HUA_REF_BUSY')
      checkApproval(estimate(input), approval, key, options.current().sessionId)
      const runId = brandString<RefRunId>(uuidv7())
      const jobId = brandString<JobId>('reference-' + uuidv7().replaceAll('-', '').slice(-16))
      const run: Run = {
        input: structuredClone(input), approval: structuredClone(approval), digest, shots: [],
        view: { scope, referenceId, runId, jobId, seq: 0, state: 'queued', done: 0, total: 1 },
      }
      runs.set(runId, run)
      binding.latest = run
      publish(run, 'queued')
      return structuredClone(run.view)
    },

    start(runId) {
      const run = ownedRun(runId)
      if (run.view.state !== 'queued') return
      try {
        checkApproval(estimate(run.input), run.approval, run.approval.key, options.current().sessionId)
      } catch (error) {
        if (!(error instanceof ReferenceVideoError)) throw error
        publish(run, 'failed', error.code)
        return
      }
      publish(run, 'running')
    },

    cancel(runId) {
      const run = ownedRun(runId)
      if (run.view.state === 'queued' || run.view.state === 'running') publish(run, 'cancelling')
      return structuredClone(run.view)
    },

    settle(runId, outcome) {
      const run = ownedRun(runId)
      if (run.view.state === 'cancelling') {
        publish(run, 'cancelled')
      } else if (run.view.state === 'running') {
        run.shots = structuredClone(outcome.shots ?? [])
        publish(run, outcome.state, outcome.state === 'succeeded' ? undefined : outcome.errorCode)
      }
    },

    save(id, expectedVersion, edits, author) {
      const { reference, doc } = lookup(id)
      if (expectedVersion !== doc.version) throw new DocumentError('HUA_DOC_VERSION_CONFLICT', doc.version)
      const shots = editShots(readShots(doc.content), edits, (runId, shotId) => {
        const run = runFor(runId, id)
        const shot = run.shots.find(item => item.shotId === shotId)
        if (run.view.state !== 'succeeded' || !shot) throw new ReferenceVideoError('HUA_REF_INVALID_SHOT', { shotId })
        return shot
      })
      validateShots(shots, reference.durationMs)
      return options.documents.save(doc.documentId, JSON.stringify(shots), { expectedVersion, author })
    },

    detach(id) {
      const binding = bindings.get(id)
      if (!binding || !sameScope(binding.reference.scope, options.current().scope)) notFound()
      if (binding.detached) return
      const { reference: { scope, documentId, rev } } = lookup(id)
      if (active(binding.latest)) throw new ReferenceVideoError('HUA_REF_BUSY')
      binding.detached = true
      binding.samples.clear()
      notify(options.changed, { scope, referenceId: id, documentId, rev: rev + 1, operation: 'detach' })
    },
  }
}
