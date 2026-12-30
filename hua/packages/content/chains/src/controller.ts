/** 本机界面按 Session 查询、运行和确认单链候选。 */
import { isWritingSession } from '@hua/documents/types'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { CanvasService } from '@hua/canvas'
import type { CostEstimate } from '@hua/generation'
import { selectionSchema } from './applications.ts'
import type { ChainDescriptor } from './contract.ts'
import { ChainError } from './errors.ts'
import type { ChainKey, ChainRequest, ChainRunId, ChainScope } from './requests.ts'
import type { ApplyReceipt, ChainOutcome, ChainRun, Selection } from './results.ts'
import { runId as runIdSchema, validateRemoteRequest } from './stored-input.ts'

/** 链的报价与生成服务共用费用字段。 */
export type ChainEstimate = CostEstimate

// Typert 的递归 JSON 编解码使用工作区 JsonValue，覆盖计划节点中由 z.json() 推导的 params。
type WirePlan<T> = T extends string ? T : T extends { params: object }
  ? Omit<T, 'params'> & { params: Record<string, JsonValue> }
  : T extends object ? { [K in keyof T]: WirePlan<T[K]> } : T

/** 候选及回执与 Host 使用相同的 JSON 字段。 */
export type RemoteChainOutcome = WirePlan<ChainOutcome>

/** 只接受业务意图，所属项目或独立画布由 Host 查询。 */
export type RemoteChainRequest = {
  [K in ChainKey]: Omit<ChainRequest<K>, 'scope'>
}[ChainKey]

/** 订阅的完整已提交状态。终态后继续接收应用回执。 */
export interface ChainSnapshot {
  readonly run: ChainRun
  readonly outcome: RemoteChainOutcome | null
}

/** 本地预览调整后，订阅方凭运行 ID 和新序号重读整批结果。 */
interface ChainPlanAdjustedEvent {
  readonly runId: ChainRunId
  readonly scope: ChainScope
  readonly seq: number
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * 本地计划的时长调整已提交。
     * @mode emit
     * @param event - 订阅方据此读取同一运行的新快照。
     */
    'hua/chains/plan-adjusted'(event: ChainPlanAdjustedEvent): void
  }
  interface Context {
    /** 链面板的 Remote 服务。 */
    chainsRemote: ChainsController
  }
}

function sameScope(a: ChainScope, b: ChainScope): boolean {
  return a.kind === b.kind && a.id === b.id
}

/** 工具卡片按运行记录授权，面板请求按主会话绑定授权。 */
export class ChainsController extends TypertRemoteService {
  private readonly lifetime = new AbortController()
  private readonly canvas: Pick<CanvasService, 'canvasForSession' | 'get' | 'projectForSession'>

  constructor(ctx: Context) {
    super(ctx, 'chainsRemote', { namespace: 'chains' })
    this.canvas = ctx.canvas
    ctx.effect(() => () => { this.lifetime.abort() }, 'chain watchers')
  }

  private requireOwner(sessionId: SessionId) {
    const peer = this.ctx.invocation?.peer
    if (peer?.principal.kind !== 'owner' || peer.signal.aborted || typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new ChainError('HUA_CHAIN_FORBIDDEN')
    }
  }

  private binding(sessionId: SessionId) {
    this.requireOwner(sessionId)
    const canvasId = this.canvas.canvasForSession(sessionId)
    if (!canvasId) throw new ChainError('HUA_CHAIN_FORBIDDEN')
    const meta = this.canvas.get(canvasId)
    if (meta.id !== canvasId || meta.sessionId !== sessionId) throw new ChainError('HUA_CHAIN_FORBIDDEN')
    const scope: ChainScope = meta.projectId ? { kind: 'project', id: meta.projectId } : { kind: 'canvas', id: canvasId }
    return { scope, canvasId }
  }

  private card(sessionId: SessionId, runId: ChainRunId) {
    this.requireOwner(sessionId)
    if (!runIdSchema.safeParse(runId).success) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    const card = this.ctx.chains.agentCard?.(sessionId, runId)
    if (card) return card
    const run = this.get(sessionId, runId)
    return {
      run,
      outcome: () => this.ctx.chains.outcome(runId),
      apply: (selection: Selection) => {
        if (run.chain === 'shots_compile' && run.targetCanvasId !== this.binding(sessionId).canvasId) {
          throw new ChainError('HUA_CHAIN_FORBIDDEN')
        }
        return this.ctx.chains.apply(runId, selection, { author: 'person' })
      },
    }
  }

  private request(sessionId: SessionId, input: RemoteChainRequest): ChainRequest {
    const { scope, canvasId } = this.binding(sessionId)
    validateRemoteRequest(input)
    if (input.chain === 'shots_compile' && input.intent.canvasId !== canvasId) throw new ChainError('HUA_CHAIN_FORBIDDEN')
    return { ...input, scope }
  }

  /** @returns 当前界面可见的有序目录。 */
  @Remote
  list(sessionId: SessionId): readonly ChainDescriptor[] {
    this.binding(sessionId)
    return this.ctx.chains.list()
  }

  /** @returns Host 为当前会话核算的费用上限。 */
  @Remote
  estimate(sessionId: SessionId, input: RemoteChainRequest): ChainEstimate {
    return this.ctx.chains.estimate(this.request(sessionId, input), sessionId)
  }

  /** @returns 经 Host 审批的运行或同键重放。 */
  @Remote
  run(sessionId: SessionId, input: RemoteChainRequest): ChainRun {
    return this.ctx.chains.run(this.request(sessionId, input), undefined, sessionId)
  }

  /** @returns 当前域登记的运行，未登记时为空。 */
  @Remote
  findByKey(sessionId: SessionId, idempotencyKey: string): ChainRun | null {
    const { scope } = this.binding(sessionId)
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    return this.ctx.chains.findByKey(scope, idempotencyKey) ?? null
  }

  /** @returns 经当前绑定复核的运行快照。 */
  @Remote
  get(sessionId: SessionId, runId: ChainRunId): ChainRun {
    this.requireOwner(sessionId)
    if (!runIdSchema.safeParse(runId).success) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    if (isWritingSession(sessionId)) return this.ctx.chains.get(runId, sessionId)
    const run = this.ctx.chains.get(runId)
    const project = run.application === 'playbook' && this.canvas.projectForSession?.(sessionId)
    const scope: ChainScope = project ? { kind: 'project', id: project } : this.binding(sessionId).scope
    if (!sameScope(scope, run.scope)) throw new ChainError('HUA_CHAIN_FORBIDDEN')
    return run
  }

  /** @returns 终态、候选与回执，运行中为空。 */
  @Remote
  outcome(sessionId: SessionId, runId: ChainRunId): RemoteChainOutcome | null {
    this.get(sessionId, runId)
    return this.ctx.chains.outcome(runId) ?? null
  }

  /** @returns 请求停止后的快照。 */
  @Remote
  cancel(sessionId: SessionId, runId: ChainRunId): ChainRun {
    this.get(sessionId, runId)
    return this.ctx.chains.cancel(runId)
  }

  /** @returns 按每镜最近可选时长重编的预览，插入仍需单独确认。 */
  @Remote
  adjustDurations(sessionId: SessionId, runId: ChainRunId): ChainSnapshot {
    const card = this.card(sessionId, runId)
    if (card.run.application !== 'direct' || card.run.chain !== 'shots_compile') throw new ChainError('HUA_CHAIN_FORBIDDEN')
    const run = this.ctx.chainPreview.adjustDurations(sessionId, runId)
    return { run, outcome: card.outcome() ?? null }
  }

  /** @returns 当前用户确认的整份候选或单项资产回执。 */
  @Remote
  apply(sessionId: SessionId, runId: ChainRunId, selection: Selection): ApplyReceipt {
    const card = this.card(sessionId, runId)
    if (card.run.application !== 'direct') throw new ChainError('HUA_CHAIN_FORBIDDEN')
    const parsed = selectionSchema.safeParse(selection)
    if (!parsed.success) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    return card.apply(parsed.data)
  }

  /** @returns 初次连接、重连和新序号到达时补读的快照，慢消费者只保留最新一次刷新。 */
  @Remote({ mode: 'stream' })
  async *watch(sessionId: SessionId, runId: ChainRunId, signal: AbortSignal): AsyncIterable<ChainSnapshot> {
    let scope: ChainScope | undefined
    const stop = AbortSignal.any([signal, this.lifetime.signal])
    let seq = 0
    let next = Promise.withResolvers<void>()
    const wake = (): void => { next.resolve() }
    const refresh = (event: ChainPlanAdjustedEvent): void => {
      if (event.runId === runId && scope && sameScope(event.scope, scope) && event.seq > seq) wake()
    }
    const progress = this.ctx.on('hua/chains/progress', refresh)
    const settled = this.ctx.on('hua/chains/settled', refresh)
    const adjusted = this.ctx.on('hua/chains/plan-adjusted', refresh)
    const applied = this.ctx.on('hua/chains/applied', refresh)
    stop.addEventListener('abort', wake, { once: true })
    try {
      while (!stop.aborted) {
        const card = this.card(sessionId, runId)
        const { run } = card
        scope = run.scope
        if (run.seq > seq) {
          seq = run.seq
          const outcome = run.status === 'running' ? null : card.outcome() ?? null
          yield { run, outcome }
        }
        await next.promise
        next = Promise.withResolvers<void>()
      }
    } finally {
      stop.removeEventListener('abort', wake)
      progress()
      settled()
      adjusted()
      applied()
    }
  }
}
