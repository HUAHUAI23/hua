/** Current canvas facts for Agent requests. */

import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, ContextSnapshotSection, MessageSourceMap, UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-token-meter'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { CanvasError } from '@hua/canvas'
import type { CanvasChange, CanvasSnapshot } from '@hua/canvas'
import { isUuidV7 } from '@hua/ids'
import Schema from '@deepseek-ai/schemastery'
import { createHash } from 'node:crypto'
import type { CanvasFactsDelta, CanvasFactsOverview, CanvasFactsSnapshot, FactsCanvas, HuaFacts } from './types.ts'
import type { CanvasId } from '@hua/ids'

export type { CanvasFactsDelta, CanvasFactsOverview, CanvasFactsSnapshot, FactsCanvas, HuaFacts } from './types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'runtime-context': { kind: 'runtime-context' } & ContextFormed
    'hua-facts': {
      kind: 'hua-facts'
      form: 'snapshot'
      sections: readonly ContextSnapshotSection[]
      canvasId: CanvasId
      seq: number
      fingerprint: string
      factKind: 'overview' | 'changes'
      includedCount: number
      collapsedCount: number
      contentHash: string
    }
    'hua-facts-read-error': {
      kind: 'hua-facts-read-error'
      form: 'notice'
      summary: string
      canvasId?: CanvasId
      errorCode: string
    }
  }
}

/** Facts token budgets. Both limits can only be reduced from their specification defaults. */
export interface Config {
  readonly overviewTokenLimit: number
  readonly changesTokenLimit: number
}

/** Loader schema for the facts provider. */
export const Config = Schema.object({
  overviewTokenLimit: Schema.natural().min(1).max(300).default(300),
  changesTokenLimit: Schema.natural().min(1).max(200).default(200),
})

/** Plugin name used by the Hua Host bundle. */
export const name = 'hua-facts'

/** Services required to assemble and admit current facts. */
export const inject = ['agents', 'canvas', 'tokenMeter']

/** Stable source code used when an arbitrary facts read failure has no code. */
const UNKNOWN_READ_ERROR = 'HUA_FACTS_READ_FAILED'
const SECTION_NAME = 'hua-facts'

/** Host implementation of the facts Service Definition and Agent hook. */
export class HuaFactsService extends Service implements HuaFacts {
  private readonly canvas: FactsCanvas
  private readonly config: Config

  constructor(ctx: Context, config: Config) {
    super(ctx, 'huaFacts')
    this.canvas = ctx.canvas
    this.config = config
  }

  /** Read the current overview for a Session's bound canvas. */
  snapshot(sessionId: SessionId): Promise<CanvasFactsSnapshot | undefined> {
    return Promise.resolve().then(() => {
      const canvasId = this.canvas.canvasForSession(sessionId)
      if (canvasId === undefined) return undefined
      const snapshot = this.canvas.read(canvasId)
      const meta = this.canvas.get(canvasId)
      return {
        canvasId,
        seq: snapshot.seq,
        fingerprint: this.canvas.fingerprint(canvasId),
        overview: overview(meta.title, snapshot.nodes),
      }
    })
  }

  /** Read persisted changes after a canvas sequence. */
  changes(sessionId: SessionId, sinceSeq: number): Promise<CanvasFactsDelta> {
    return Promise.resolve().then(() => {
      const canvasId = this.canvas.canvasForSession(sessionId)
      if (canvasId === undefined) throw new FactsReadError('HUA_FACTS_CANVAS_NOT_BOUND', 'The Session has no bound canvas.')
      const snapshot = this.canvas.read(canvasId)
      const changes = coalesceChanges(this.canvas.describeChanges(canvasId, sinceSeq)
        .filter(isExternalChange))
      return {
        canvasId,
        seq: snapshot.seq,
        fingerprint: this.canvas.fingerprint(canvasId),
        changes,
      }
    })
  }

  /** Install one scoped facts waterfall listener for an Agent. */
  install(agent: Agent): () => void {
    return agent.ctx.on(
      'agent/pre-step',
      async ({ agent: current, messages, signal, step }, next): Promise<PreStepDecision> => {
        const decision = await next()
        if (decision.kind === 'reject' || signal.aborted) return decision
        if (decision.messages.length === 0 && (step === 1 || messages.length > 0)) return decision
        const prepared = await this.prepare(current.session, signal)
        if (prepared === undefined) return decision
        if (prepared.kind === 'watermark') {
          current.session.append('hua/facts-watermark', prepared.event, { ignorable: true })
          return decision
        }
        const index = decision.messages.findIndex(message => message.source.kind === 'runtime-context')
        const at = index === -1 ? decision.messages.length : index
        return {
          ...decision,
          messages: [...decision.messages.slice(0, at), prepared.message, ...decision.messages.slice(at)],
        }
      },
      { prepend: true },
    )
  }

  /** Record audit copies after facts messages have entered the Session surface. */
  observe(session: Session, event: SessionEvent): void {
    if (event.type !== 'user/message') return
    const source = event.data.source
    if (source.kind !== 'hua-facts' && source.kind !== 'hua-facts-read-error') return
    queueMicrotask(() => {
      try {
        if (source.kind === 'hua-facts') {
          session.append('hua/facts-injected', {
            sessionId: session.id,
            canvasId: source.canvasId,
            seq: source.seq,
            fingerprint: source.fingerprint,
            messageId: event.data.id,
            factKind: source.factKind,
            includedCount: source.includedCount,
            collapsedCount: source.collapsedCount,
          }, { ignorable: true })
        } else {
          session.append('hua/facts-read-failed', {
            sessionId: session.id,
            ...(source.canvasId === undefined ? {} : { canvasId: source.canvasId }),
            errorCode: source.errorCode,
            messageId: event.data.id,
          }, { ignorable: true })
        }
      } catch (error) {
        this.ctx.logger('hua-facts').warn('Facts audit event could not be recorded', { error })
      }
    })
  }

  private async prepare(session: Session, signal: AbortSignal): Promise<PreparedFact | undefined> {
    signal.throwIfAborted()
    const cursor = await restoreCursor(session)
    let canvasId: CanvasId | undefined
    try {
      canvasId = this.canvas.canvasForSession(session.id)
    } catch (error) {
      return this.errorMessage(undefined, toReadError(error))
    }
    if (canvasId === undefined) return
    let current: CanvasSnapshot
    let fingerprint: string
    try {
      current = this.canvas.read(canvasId)
      fingerprint = this.canvas.fingerprint(canvasId)
    } catch (error) {
      return this.errorMessage(canvasId, toReadError(error))
    }
    signal.throwIfAborted()
    if (cursor === undefined || cursor.canvasId !== canvasId) {
      return this.overviewMessage(canvasId, fingerprint, current)
    }
    if (current.seq === cursor.seq && fingerprint === cursor.fingerprint) return
    let changes: readonly CanvasChange[]
    try {
      changes = this.canvas.describeChanges(canvasId, cursor.seq)
    } catch (error) {
      if (error instanceof CanvasError
        && (error.code === 'HUA_CANVAS_CHANGE_CURSOR_EXPIRED' || error.code === 'HUA_CANVAS_CHANGE_HISTORY_UNAVAILABLE')) {
        return this.overviewMessage(canvasId, fingerprint, current)
      }
      return this.errorMessage(canvasId, toReadError(error))
    }
    const external = coalesceChanges(changes.filter(isExternalChange))
    if (external.length === 0) {
      return { kind: 'watermark', event: { sessionId: session.id, canvasId, seq: current.seq, fingerprint } }
    }
    return this.changesMessage(canvasId, current.seq, fingerprint, external)
  }

  private overviewMessage(canvasId: CanvasId, fingerprint: string, snapshot: CanvasSnapshot): PreparedFact {
    let title: string
    try {
      title = this.canvas.get(canvasId).title
    } catch (error) {
      return this.errorMessage(canvasId, toReadError(error))
    }
    const text = renderOverview(overview(title, snapshot.nodes))
    const message = this.budgetMessage({
      canvasId, seq: snapshot.seq, fingerprint, factKind: 'overview', entries: [text], limit: this.config.overviewTokenLimit,
    })
    return { kind: 'message', message }
  }

  private changesMessage(canvasId: CanvasId, seq: number, fingerprint: string, changes: readonly CanvasChange[]): PreparedFact {
    const entries = changes.map(renderChange)
    return {
      kind: 'message',
      message: this.budgetMessage({ canvasId, seq, fingerprint, factKind: 'changes', entries, limit: this.config.changesTokenLimit }),
    }
  }

  private budgetMessage(input: BudgetInput): UserMessage {
    for (let included = input.entries.length; included >= 0; included -= 1) {
      const collapsed = input.entries.length - included
      const body = renderEntries(input.factKind, input.entries, included, collapsed)
      const message = createFactsMessage(input.canvasId, input.seq, input.fingerprint, input.factKind, body, included, collapsed)
      if (this.ctx.tokenMeter.estimateMessage(message) <= input.limit) return message
    }
    throw new HarnessError(
      `The minimum facts message exceeds the configured ${input.factKind} token budget of ${input.limit}.`,
      'HUA_FACTS_BUDGET_UNSATISFIABLE',
    )
  }

  private errorMessage(canvasId: CanvasId | undefined, error: FactsReadError): PreparedFact {
    const source: MessageSourceMap['hua-facts-read-error'] = {
      kind: 'hua-facts-read-error', form: 'notice',
      summary: 'Canvas facts could not be read',
      ...(canvasId === undefined ? {} : { canvasId }), errorCode: error.code,
    }
    return {
      kind: 'message',
      message: createUserMessage({ content: [{ type: 'text', text: 'The canvas state is temporarily unavailable. Use canvas_read to retry.' }], source }),
    }
  }
}

interface BudgetInput {
  readonly canvasId: CanvasId
  readonly seq: number
  readonly fingerprint: string
  readonly factKind: 'overview' | 'changes'
  readonly entries: readonly string[]
  readonly limit: number
}

type PreparedFact =
  | { readonly kind: 'message'; readonly message: UserMessage }
  | { readonly kind: 'watermark'; readonly event: { sessionId: SessionId; canvasId: CanvasId; seq: number; fingerprint: string } }

class FactsReadError extends HarnessError {
  constructor(code: string, message: string) {
    super(message, code)
    this.name = 'FactsReadError'
  }
}

function overview(title: string, nodes: CanvasSnapshot['nodes']): CanvasFactsOverview {
  const counts = {
    image_generation: 0, text: 0, local_upload: 0, video_generation: 0, flow_group: 0, node_group: 0, document_ref: 0,
  } satisfies CanvasFactsOverview['typeCounts']
  let other = 0
  for (const { data } of nodes) {
    if (Object.hasOwn(counts, data.nodeType)) counts[data.nodeType] += 1
    else other += 1
  }
  return { title, totalNodes: nodes.length, typeCounts: other === 0 ? counts : { ...counts, other } }
}

function renderOverview(value: CanvasFactsOverview): string {
  const counts = Object.entries(value.typeCounts).filter(([, count]) => count > 0).map(([kind, count]) => `${kind} ${count}`).join(', ')
  return `Current canvas "${value.title}" has ${value.totalNodes} node${value.totalNodes === 1 ? '' : 's'}${counts === '' ? '' : ` (${counts})`}. Use canvas_read to inspect node details.`
}

function renderChange(change: CanvasChange): string {
  const target = change.nodeId === undefined ? 'canvas edge' : `node ${change.nodeId}`
  if (change.kind === 'node_added') return `Added ${target}${change.summary === undefined ? '' : ` (${change.summary})`}.`
  if (change.kind === 'node_removed') return `Removed ${target}.`
  if (change.kind === 'edge_changed') return `Changed ${target}.`
  return `Changed ${target}${change.field === undefined ? '' : ` field ${change.field}`}${change.summary === undefined ? '' : ` to ${change.summary}`}.`
}

function renderEntries(kind: BudgetInput['factKind'], entries: readonly string[], included: number, collapsed: number): string {
  if (included === 0 && collapsed > 0) {
    return `${collapsed} fact item${collapsed === 1 ? '' : 's'} omitted. Use canvas_read.`
  }
  const heading = kind === 'overview' ? 'Canvas overview:' : 'Canvas changes since the last facts update:'
  const lines = entries.slice(0, included)
  const suffix = collapsed === 0 ? 'Use canvas_read to inspect node details.' : `${collapsed} more change${collapsed === 1 ? '' : 's'} are collapsed. Use canvas_read to inspect the current canvas.`
  return [heading, ...lines.map(line => `- ${line}`), suffix].join('\n')
}

/** Identify changes that belong in model context. */
function isExternalChange(change: CanvasChange): boolean {
  return change.origin.author !== 'agent' && change.origin.author !== 'plan'
}

/** Keep the last write to each node field in place. Independent changes can share a transaction seq. */
function coalesceChanges(changes: readonly CanvasChange[]): readonly CanvasChange[] {
  const seenFields = new Set<string>()
  const retained: CanvasChange[] = []
  for (const change of changes.toReversed()) {
    if (change.kind === 'field_changed' && change.nodeId !== undefined && change.field !== undefined) {
      const key = `${change.nodeId}\u0000${change.field}`
      if (seenFields.has(key)) continue
      seenFields.add(key)
    }
    retained.push(change)
  }
  return retained.reverse()
}

function createFactsMessage(
  canvasId: CanvasId,
  seq: number,
  fingerprint: string,
  factKind: 'overview' | 'changes',
  text: string,
  includedCount: number,
  collapsedCount: number,
): UserMessage {
  const sections: readonly ContextSnapshotSection[] = [{ name: SECTION_NAME, text }]
  const source: MessageSourceMap['hua-facts'] = {
    kind: 'hua-facts', form: 'snapshot', sections, canvasId, seq, fingerprint, factKind,
    includedCount, collapsedCount, contentHash: createHash('sha256').update(text).digest('hex'),
  }
  return createUserMessage({ content: [{ type: 'text', text }], source })
}

async function restoreCursor(session: Session): Promise<FactsCursor | undefined> {
  const events = await session.readEvents()
  for (const event of events.toReversed()) {
    if (event.type === 'user/message' && event.data.source.kind === 'hua-facts') {
      const canvasId = readCanvasId(event.data.source.canvasId)
      if (canvasId === undefined) continue
      return { canvasId, seq: event.data.source.seq, fingerprint: event.data.source.fingerprint }
    }
    if (event.type === 'hua/facts-watermark') {
      const canvasId = readCanvasId(event.data.canvasId)
      if (canvasId === undefined) continue
      return { canvasId, seq: event.data.seq, fingerprint: event.data.fingerprint }
    }
  }
  return
}

interface FactsCursor {
  readonly canvasId: CanvasId
  readonly seq: number
  readonly fingerprint: string
}

function readCanvasId(value: string | undefined): CanvasId | undefined {
  if (value === undefined) return
  return isUuidV7(value) ? brandString<CanvasId>(value) : undefined
}

function toReadError(error: unknown): FactsReadError {
  if (error instanceof CanvasError) return new FactsReadError(error.code, error.message)
  if (error instanceof HarnessError) return new FactsReadError(error.code, error.message)
  return new FactsReadError(UNKNOWN_READ_ERROR, 'Canvas facts could not be read.')
}

/** Install the facts service, scoped waterfall listeners, and audit projection. */
export function apply(ctx: Context, config: Config): void {
  const service = new HuaFactsService(ctx, config)
  ctx.on('session/event', (session, event) => { service.observe(session, event) })
  const registrations = new Map<Agent, () => void | Promise<void>>()
  ctx.effect(() => async () => {
    const disposals = [...registrations.values()]
    registrations.clear()
    await Promise.all(disposals.map(dispose => Promise.resolve(dispose())))
  }, 'hua-facts: Agent pre-step listeners')
  ctx.inject(['agents'], scoped => {
    scoped.on('agent/created', ({ agent }) => {
      const dispose = agent.ctx.effect(() => { return service.install(agent) }, 'hua-facts: Agent pre-step listener')
      registrations.set(agent, dispose)
    })
    scoped.on('agent/disposed', ({ agent }) => {
      const dispose = registrations.get(agent)
      registrations.delete(agent)
      if (dispose) {
        void Promise.resolve(dispose()).catch((error: unknown) => {
          ctx.logger('hua-facts').warn('Facts listener disposal failed', { error })
        })
      }
    })
  })
}
