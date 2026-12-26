/** 本机所有者通过画布主会话使用与工具相同的绑定、采样缓存和分析作业。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas'
import type { ModelKey } from '@hua/contracts'
import type { DocumentId, DocumentScope } from '@hua/documents'
import type { MediaObjectId } from '@hua/ids'
import {
  ReferenceVideoError,
  type AnalysisInput,
  type Quote,
  type ReferenceErrorDetails,
  type ReferenceId,
  type RefRunId,
  type RequestId,
  type SampleId,
} from '@hua/reference-video'
import type { LocalRefRun } from './analysis.ts'
import { readStoryboard } from './storyboard.ts'
import type { Comparison, EditorDraft, BriefEdit, ReferenceBrief, PanelEdit, Catalog, Offer, Proposal, Selection, Snapshot } from './types.ts'
import type { createReferenceStorage } from './storage.ts'

interface PanelHost extends Pick<ReturnType<typeof createReferenceStorage>, 'readEditor' | 'previewSave' | 'readBrief' | 'updateBrief'> {
  readPanel: ReturnType<typeof createReferenceStorage>['readPanel']
  models: string[] | ((session: Session) => string[])
  invoke<T>(session: Session, run: (scope: DocumentScope) => T): T
  quote(input: AnalysisInput, signal: AbortSignal): Promise<Quote & { quotaSource: string }>
  getRun(id: RefRunId): LocalRefRun
}

declare module '@deepseek-ai/cordis' {
  interface Context { referenceRemote: ReferenceController }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    HUA_REF_NOT_FOUND: ReferenceErrorDetails
    HUA_REF_INVALID_SOURCE: ReferenceErrorDetails
    HUA_REF_INVALID_RANGE: ReferenceErrorDetails
    HUA_REF_SAMPLE_FAILED: ReferenceErrorDetails
    HUA_REF_INPUT_LIMIT: ReferenceErrorDetails
    HUA_REF_APPROVAL_REQUIRED: ReferenceErrorDetails
    HUA_REF_LOG_FAILED: ReferenceErrorDetails
    HUA_REF_BUSY: ReferenceErrorDetails
    HUA_REF_KEY_CONFLICT: ReferenceErrorDetails
    HUA_REF_INVALID_SHOT: ReferenceErrorDetails
    HUA_REF_INVALID_OUTPUT: ReferenceErrorDetails
    HUA_REF_OUTCOME_UNKNOWN: ReferenceErrorDetails
    HUA_REF_STORAGE_FAILED: ReferenceErrorDetails
  }
}

function inputFor(input: Proposal): AnalysisInput {
  return {
    referenceId: brandString<ReferenceId>(input.referenceId), sampleId: brandString<SampleId>(input.sampleId),
    model: brandString<ModelKey>(input.model), focus: ['camera', 'structure'], instructions: '分析镜头结构与运镜。',
  }
}

/** 所有命令从已加载的主会话重新核对画布与项目。 */
export class ReferenceController extends TypertRemoteService {
  private readonly lifetime = new AbortController()

  constructor(ctx: Context, private readonly host: PanelHost) {
    super(ctx, 'referenceRemote', { namespace: 'reference' })
    ctx.effect(() => () => { this.lifetime.abort() }, 'reference panel watchers')
  }

  private invoke<T>(sessionId: SessionId, run: (scope: DocumentScope, signal: AbortSignal) => T) {
    const peer = this.ctx.invocation?.peer
    if (peer?.principal.kind !== 'owner' || peer.signal.aborted) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    const session = this.ctx.sessions.get(sessionId)
    if (!session) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    return this.host.invoke(session, scope => run(scope, peer.signal))
  }

  /** 合并同域通知，首次连接和跳号都由客户端读取已提交快照。 */
  @Remote({ mode: 'stream' })
  async *watch(sessionId: SessionId, signal: AbortSignal): AsyncIterable<'catalog' | 'progress'> {
    const scope = this.invoke(sessionId, current => current)
    const stop = AbortSignal.any([signal, this.lifetime.signal])
    const matches = (current: DocumentScope) => current.kind === scope.kind && current.id === scope.id
    let next = Promise.withResolvers<void>()
    const wake = () => { next.resolve() }
    let catalog = true
    const revisions = new Map<string, number>()
    const sequences = new Map<string, number>()
    const changed = this.ctx.on('hua/reference/changed', event => {
      if (!matches(event.scope) || event.rev <= (revisions.get(event.referenceId) ?? -1)) return
      revisions.set(event.referenceId, event.rev)
      catalog = true
      wake()
    })
    const progress = this.ctx.on('hua/reference/progress', event => {
      if (!matches(event.scope) || event.seq <= (sequences.get(event.runId) ?? -1)) return
      sequences.set(event.runId, event.seq)
      wake()
    })
    stop.addEventListener('abort', wake, { once: true })
    try {
      while (!stop.aborted && this.invoke(sessionId, matches)) {
        const event = catalog ? 'catalog' : 'progress'
        catalog = false
        yield event
        await next.promise
        next = Promise.withResolvers<void>()
      }
    } finally {
      stop.removeEventListener('abort', wake)
      changed()
      progress()
    }
  }

  @Remote
  list(sessionId: SessionId): Catalog {
    return this.invoke(sessionId, scope => {
      const session = this.ctx.sessions.get(sessionId)
      if (!session) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
      const canvases = scope.kind === 'project' ? this.ctx.canvas.list({ projectId: scope.id }) : [this.ctx.canvas.get(scope.id)]
      const videos = new Map<MediaObjectId, string>()
      for (const canvas of canvases) {
        for (const { data } of this.ctx.canvas.read(canvas.id).nodes) {
          if (data.nodeType === 'local_upload' && data.media?.kind === 'video') videos.set(data.media.mediaObjectId, data.title)
          if (data.nodeType === 'video_generation') {
            for (const version of data.mediaView.versions) {
              for (const id of version.mediaIds) videos.set(id, data.title)
            }
          }
        }
      }
      const models = typeof this.host.models === 'function' ? this.host.models(session) : this.host.models
      return {
        videos: Array.from(videos, ([id, title]) => ({ id, title })),
        documents: this.ctx.documents.list(scope, { kind: 'storyboard' }).map(({ id, title }) => ({ id, title })),
        bindings: this.ctx.referenceVideo.list(scope).map(({ referenceId, documentId, mediaId, durationMs }) =>
          ({ id: referenceId, documentId, mediaId, durationMs })),
        models,
      }
    })
  }

  @Remote
  attach(sessionId: SessionId, mediaId: string, documentId: string, title: string): string {
    return this.invoke(sessionId, scope => {
      if (!this.list(sessionId).videos.some(video => video.id === mediaId)) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
      const id = documentId ? brandString<DocumentId>(documentId)
        : this.ctx.documents.create(scope, { kind: 'storyboard', title, content: '', author: 'person' }).id
      return this.ctx.referenceVideo.attach(scope, id, brandString<MediaObjectId>(mediaId)).referenceId
    })
  }

  @Remote
  read(sessionId: SessionId, referenceId: string): Snapshot {
    return this.invoke(sessionId, () => {
      const { run, shots, unreadableDraft } = this.host.readPanel(brandString<ReferenceId>(referenceId))
      const detail = run && this.host.getRun(run.runId)
      return {
        unreadableDraft,
        shots: shots.map(({ shotId, startMs, endMs, action }) => ({ id: shotId, startMs, endMs, action })),
        limitations: detail?.limitations ?? [],
        ...(run && detail && { run: {
          id: run.runId, state: run.state, done: run.done, total: run.total, seq: run.seq,
          unknownSpend: detail.unknownSpend, ...(run.errorCode && { error: run.errorCode }),
        } }),
      }
    })
  }

  @Remote
  readBrief(sessionId: SessionId, referenceId: string): ReferenceBrief {
    return this.invoke(sessionId, () => this.host.readBrief(brandString<ReferenceId>(referenceId)))
  }

  @Remote
  saveBrief(sessionId: SessionId, referenceId: string, brief: BriefEdit): ReferenceBrief {
    const { rev, candidateId, ...patch } = brief
    return this.invoke(sessionId, () => this.host.updateBrief(brandString<ReferenceId>(referenceId), rev, patch, candidateId ?? null))
  }

  @Remote
  readEditor(sessionId: SessionId, referenceId: string): EditorDraft {
    return this.invoke(sessionId, () => this.host.readEditor(brandString<ReferenceId>(referenceId)))
  }

  @Remote
  previewSave(sessionId: SessionId, referenceId: string, version: number, edits: PanelEdit[]): Comparison {
    return this.invoke(sessionId, () => {
      const { changes, content } = this.host.previewSave(brandString<ReferenceId>(referenceId), version, edits)
      return { changes, shots: readStoryboard(content) }
    })
  }

  @Remote
  save(sessionId: SessionId, referenceId: string, version: number, edits: PanelEdit[]): number {
    return this.invoke(sessionId, () =>
      this.ctx.referenceVideo.save(brandString<ReferenceId>(referenceId), version, edits, 'person').version)
  }

  @Remote
  async sample(sessionId: SessionId, referenceId: string, startMs: number, endMs: number): Promise<Selection> {
    return this.invoke(sessionId, async () => {
      const sample = await this.ctx.referenceVideo.sample(brandString<ReferenceId>(referenceId), { startMs, endMs })
      return { sampleId: sample.sampleId, times: sample.frames.map(frame => frame.timeMs), limitations: sample.limitations }
    })
  }

  @Remote
  async estimate(sessionId: SessionId, input: Proposal): Promise<Offer> {
    return this.invoke(sessionId, async (_, signal) => {
      const { fingerprint, quotaSource, summary, frameCount, cost } = await this.host.quote(inputFor(input), signal)
      return { fingerprint, source: quotaSource, summary, frameCount, ...cost }
    })
  }

  @Remote
  async analyze(sessionId: SessionId, input: Proposal, offer: Offer, requestId: string): Promise<void> {
    await this.invoke(sessionId, async (_, signal) => {
      const args = inputFor(input)
      const quote = await this.host.quote(args, signal)
      if (!requestId.trim() || quote.fingerprint !== offer.fingerprint || quote.quotaSource !== offer.source
        || quote.summary !== offer.summary || quote.frameCount !== offer.frameCount
        || quote.cost.amount !== offer.amount || quote.cost.currency !== offer.currency) {
        throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
      }
      const key = brandString<RequestId>(sessionId + ':panel:' + requestId)
      this.ctx.referenceVideo.analyze(args, key, { key, sessionId, budget: quote.cost, fingerprint: quote.fingerprint })
    })
  }

  @Remote
  cancel(sessionId: SessionId, runId: string): void {
    this.invoke(sessionId, () => { this.ctx.referenceVideo.cancel(brandString<RefRunId>(runId)) })
  }
}
