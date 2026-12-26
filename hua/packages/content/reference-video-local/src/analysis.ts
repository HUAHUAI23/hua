/** 视觉分析运行编排：SQLite 登记、ctx.jobs 派发、幂等取消、防重、候选持久化与启动对账。 */
import { createHash } from 'node:crypto'
import type { Context, Logger } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { JobId, type JobHandle, type JobOutcome, type JobRegistry, type JobToolCall } from '@deepseek-ai/dsh-jobs'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import type { TokenUsage } from '@deepseek-ai/dsh-llm/types'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import type { HuaDb, SqliteRow, SqliteSession } from '@hua/db'
import type { DocumentScope } from '@hua/documents'
import { createStoryboardShotId } from '@hua/chains'
import { uuidv7 } from '@hua/ids'
import {
  HUA_REF_ERROR_CODES, ReferenceVideoError,
  type AnalysisInput, type Approval, type Quote, type ReferenceErrorCode, type ReferenceId,
  type ReferenceVideo, type RefProgress, type RefRun, type RefRunId, type RequestId, type Sample, type Shot,
} from '@hua/reference-video'
import { Big } from 'big.js'
import { z } from 'zod'
import { activeRun } from './migrations.ts'
import { parseVisionBatchReply } from './parse-reply.ts'
import type { createReferenceStorage } from './storage.ts'
import { mergeVisionBatches, type VisionBatchReply, type VisionMerge } from './vision-merge.ts'
import type { VisionPricing, VisionRoute } from './vision-plan.ts'
import { createReferenceVision, type VisionHost } from './vision.ts'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap { 'hua-reference': 'hua-reference' }
}

/** 供分析运行编排使用的 Host 依赖。 */
export interface ReferenceAnalysisHost extends VisionHost {
  readonly huaDb: Pick<HuaDb, 'read' | 'transaction'>
  readonly jobs: Pick<JobRegistry, 'start' | 'kill'>
  readonly logger: Pick<Logger, 'warn'>
}

/** 每次调用按可信上下文取得当前域与所属会话。 */
export interface ReferenceAnalysisAccess {
  readonly current: () => DocumentScope
  readonly session: () => Session
  readonly toolCall?: () => JobToolCall | undefined
}

/** 供本地查询与对账使用的分析用量快照。 */
export interface RunUsage {
  readonly version: 1
  readonly currency: string
  readonly estimatedAmount: number
  readonly actualAmount: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly reasoningTokens: number
  readonly batchesSent: number
  readonly batchesCompleted: number
  readonly unknownSpend: boolean
}

/** 本机运行记录，包含可空 jobId、待确认批次与用量状态。 */
export interface LocalRefRun extends RefProgress {
  readonly jobId: JobId | null
  readonly sessionId: SessionId
  readonly requestKey: RequestId
  readonly pendingBatch: number | null
  readonly usage: RunUsage
  readonly unknownSpend: boolean
  readonly limitations: readonly string[]
}

type TerminalState = 'succeeded' | 'failed' | 'interrupted' | 'cancelled'
type QuotaSource = 'byok' | 'cloud'

/** 可选的 Host 运行编排配置。 */
export interface ReferenceAnalysisOptions {
  readonly newShotId?: () => Shot['shotId']
  /** 登记时取已审批的额度来源，终态时在同一写事务内结算，包括启动对账。 */
  readonly accounting?: {
    readonly quotaSource: () => QuotaSource
    readonly record: (db: SqliteSession, entry: {
      runId: RefRunId
      sessionId: SessionId
      model: string
      source: QuotaSource
      state: TerminalState
      usage: RunUsage
      latencyMs: number
    }) => void
  }
}

type StorageSource = Pick<ReturnType<typeof createReferenceStorage>, 'currentSample' | 'preview' | 'verify'>
type PreparedVision = ReturnType<ReturnType<typeof createReferenceVision>['prepare']>

const ErrorCodeSchema = z.enum(HUA_REF_ERROR_CODES)
const RunStateSchema = z.enum(['queued', 'running', 'cancelling', 'succeeded', 'failed', 'interrupted', 'cancelled'])

const StoredInputSchema = z.strictObject({
  version: z.literal(1),
  referenceId: z.string(),
  sampleId: z.string(),
  model: z.string(),
  quotaSource: z.enum(['byok', 'cloud']).optional(),
  focus: z.array(z.string()),
  instructions: z.string(),
  approval: z.strictObject({
    sessionId: z.string(),
    key: z.string(),
    fingerprint: z.string(),
    budget: z.strictObject({ amount: z.number(), currency: z.string() }),
  }),
})

const RunUsageSchema = z.strictObject({
  version: z.literal(1),
  currency: z.string(),
  estimatedAmount: z.number(),
  actualAmount: z.number(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
  batchesSent: z.number().int().nonnegative(),
  batchesCompleted: z.number().int().nonnegative(),
  unknownSpend: z.boolean(),
})

const CandidateLimitationsSchema = z.object({
  limitations: z.array(z.string()),
})

const RUN_COLUMNS = `id,scope_kind,scope_id,reference_id,session_id,request_key,input_hash,input_json,
  state,usage_json,seq,done,total,job_id,pending_batch,error_code,candidate_json,created_at`

class RunStoppedBeforeSend extends Error {
  constructor() {
    super('Reference analysis stopped before sending batch')
  }
}

interface ActiveRun {
  readonly runId: RefRunId
  readonly referenceId: ReferenceId
  readonly scope: DocumentScope
  readonly sessionId: SessionId
  readonly jobId: JobId
  readonly controller: AbortController
  readonly handle: JobHandle
  readonly finish: (outcome: JobOutcome) => void
  stopping: 'cancel' | 'teardown' | undefined
}

function sameScope(a: DocumentScope, b: DocumentScope): boolean {
  return a.kind === b.kind && a.id === b.id
}

function isTerminal(state: RefProgress['state']): state is TerminalState {
  return state === 'succeeded' || state === 'failed' || state === 'interrupted' || state === 'cancelled'
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function requestHash(input: AnalysisInput): string {
  const { referenceId, sampleId, model, instructions, focus } = input
  return createHash('sha256')
    .update(JSON.stringify([referenceId, sampleId, model, instructions, [...new Set(focus)].sort()]))
    .digest('hex')
}

function initialUsage(currency: string, estimatedAmount: number): RunUsage {
  return {
    version: 1, currency, estimatedAmount, actualAmount: 0,
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
    batchesSent: 0, batchesCompleted: 0, unknownSpend: false,
  }
}

function parseUsage(raw: string, pendingBatch: number | null): RunUsage {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (cause) {
    throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED', { cause })
  }
  const parsed = RunUsageSchema.safeParse(data)
  if (parsed.success) return parsed.data
  // 兼容早期测试或种子数据写入的空对象 `{}`。
  if (typeof data === 'object' && data !== null && !Array.isArray(data) && Object.keys(data).length === 0) {
    return { ...initialUsage('', 0), unknownSpend: pendingBatch !== null }
  }
  throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED')
}

/** 运行终态和已知实收同事务提交，费用未知的批次仍保留未结算额度。 */
export function readReferenceReservations(db: SqliteSession, sessionId: SessionId) {
  return db.all(`SELECT id, request_key, usage_json FROM reference_runs
    WHERE session_id=? AND (${activeRun} OR json_extract(usage_json,'$.unknownSpend')=1)`, [sessionId]).map(row => {
    const usage = RunUsageSchema.parse(JSON.parse(z.string().parse(row.usage_json)))
    return {
      tool: 'reference_analyze', requestKey: z.string().min(1).parse(row.request_key),
      callPrefix: `reference:${z.uuidv7().parse(row.id)}`, currency: usage.currency,
      amount: Math.max(usage.estimatedAmount, usage.actualAmount),
    }
  })
}

function parseStoredInput(raw: string) {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (cause) {
    throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED', { cause })
  }
  const parsed = StoredInputSchema.safeParse(data)
  if (!parsed.success) throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED', { cause: parsed.error })
  return parsed.data
}

function parseStoredApproval(raw: string): Approval {
  const { approval } = parseStoredInput(raw)
  return {
    sessionId: SessionId(approval.sessionId),
    key: brandString<RequestId>(approval.key),
    fingerprint: brandString<Approval['fingerprint']>(approval.fingerprint),
    budget: { amount: approval.budget.amount, currency: approval.budget.currency },
  }
}

function parseLimitations(raw: string | null): readonly string[] {
  if (raw === null) return []
  try {
    const parsed = CandidateLimitationsSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data.limitations : []
  } catch (error) {
    // 候选损坏时局限列表退回空数组，由 read 报告 HUA_REF_STORAGE_FAILED。
    void error
    return []
  }
}

function checkReplayApproval(stored: Approval, approval: Approval, sessionId: SessionId): void {
  if (stored.sessionId !== sessionId || approval.sessionId !== sessionId
    || approval.key !== stored.key || approval.fingerprint !== stored.fingerprint
    || approval.budget.amount !== stored.budget.amount
    || approval.budget.currency !== stored.budget.currency) {
    throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
  }
}

function rowToLocalRun(row: SqliteRow): LocalRefRun {
  const pendingBatch = row.pending_batch === null ? null : Number(row.pending_batch)
  const usage = parseUsage(String(row.usage_json), pendingBatch)
  const state = RunStateSchema.parse(row.state)
  const errorCode = row.error_code === null ? undefined : ErrorCodeSchema.parse(row.error_code)
  const scope: DocumentScope = row.scope_kind === 'project'
    ? { kind: 'project', id: row.scope_id as Extract<DocumentScope, { kind: 'project' }>['id'] }
    : { kind: 'canvas', id: row.scope_id as Extract<DocumentScope, { kind: 'canvas' }>['id'] }
  return {
    scope,
    referenceId: row.reference_id as ReferenceId,
    runId: row.id as RefRunId,
    seq: Number(row.seq),
    state,
    done: Number(row.done),
    total: Number(row.total),
    ...(errorCode === undefined ? {} : { errorCode }),
    jobId: row.job_id === null ? null : JobId(String(row.job_id)),
    sessionId: SessionId(String(row.session_id)),
    requestKey: brandString<RequestId>(String(row.request_key)),
    pendingBatch,
    usage,
    unknownSpend: usage.unknownSpend,
    limitations: parseLimitations(row.candidate_json === null ? null : String(row.candidate_json)),
  }
}

function toProgress(run: LocalRefRun): RefProgress {
  return {
    scope: { ...run.scope },
    referenceId: run.referenceId,
    runId: run.runId,
    seq: run.seq,
    state: run.state,
    done: run.done,
    total: run.total,
    ...(run.errorCode === undefined ? {} : { errorCode: run.errorCode }),
  }
}

function toRefRun(run: LocalRefRun): RefRun {
  if (run.jobId === null) {
    throw new ReferenceVideoError(isTerminal(run.state) ? 'HUA_REF_OUTCOME_UNKNOWN' : 'HUA_REF_BUSY')
  }
  return { ...toProgress(run), jobId: run.jobId }
}

function jobOutcome(run: LocalRefRun): JobOutcome {
  if (run.state === 'succeeded') return { status: 'completed', detail: `${run.runId} succeeded` }
  if (run.state === 'cancelled') return { status: 'killed', detail: `${run.runId} cancelled` }
  return { status: 'failed', detail: run.errorCode ?? `${run.runId} ${run.state}` }
}

function applyStreamUsage(
  current: RunUsage,
  reported: TokenUsage | undefined,
  pricing: VisionPricing,
  estimatedBatchAmount: number,
  cleanStop: boolean,
): { readonly usage: RunUsage; readonly confirmed: boolean } {
  if (reported !== undefined) {
    const inputTokens = reported.inputTokens
    const outputTokens = reported.outputTokens
    const cacheReadTokens = reported.cacheReadTokens ?? 0
    const cacheWriteTokens = reported.cacheWriteTokens ?? 0
    const reasoningTokens = reported.reasoningTokens ?? 0
    const counters = [inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens]
    if (counters.some(value => !Number.isSafeInteger(value) || value < 0)) {
      return { usage: { ...current, unknownSpend: true }, confirmed: false }
    }
    const billedInput = inputTokens + cacheReadTokens + cacheWriteTokens
    const batchCost = new Big(pricing.inputPerMillion).times(billedInput)
      .plus(new Big(pricing.outputPerMillion).times(outputTokens))
      .times('0.000001')
      .round(6, Big.roundUp)
    const nextAmount = new Big(current.actualAmount).plus(batchCost).round(6, Big.roundHalfUp).toNumber()
    return {
      confirmed: true,
      usage: {
        ...current,
        actualAmount: nextAmount,
        inputTokens: current.inputTokens + inputTokens,
        outputTokens: current.outputTokens + outputTokens,
        cacheReadTokens: current.cacheReadTokens + cacheReadTokens,
        cacheWriteTokens: current.cacheWriteTokens + cacheWriteTokens,
        reasoningTokens: current.reasoningTokens + reasoningTokens,
      },
    }
  }
  if (cleanStop) {
    const nextAmount = new Big(current.actualAmount).plus(estimatedBatchAmount).round(6, Big.roundHalfUp).toNumber()
    return { confirmed: true, usage: { ...current, actualAmount: nextAmount } }
  }
  return { confirmed: false, usage: { ...current, unknownSpend: true } }
}

function mergeCandidate(
  sample: Sample,
  batchFrames: readonly (readonly Sample['frames'][number][])[],
  replies: readonly VisionBatchReply[],
  newShotId: () => Shot['shotId'],
): VisionMerge {
  const merged = mergeVisionBatches(sample.range, sample, batchFrames, replies, newShotId)
  const limitations = [...new Set([...sample.limitations, ...merged.limitations])]
  return { ...merged, limitations }
}

function serializeCandidate(merged: VisionMerge): string {
  return JSON.stringify({ version: 1, overview: merged.overview, shots: merged.shots, limitations: merged.limitations })
}

function dbStorage<T>(operation: () => T): T {
  try {
    return operation()
  } catch (cause) {
    if (cause instanceof ReferenceVideoError || cause instanceof RunStoppedBeforeSend) throw cause
    throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED', { cause })
  }
}

/**
 * 创建参考片视觉分析运行编排服务，并在启动时自动对账历史未终结运行。
 * @param ctx - 注册进度事件的 Cordis 上下文。
 * @param host - 共享同一 Host 生命周期的数据库、作业、LLM、附件、Session 与策略服务。
 * @param storage - 来自同一 Host 的绑定存储与采样预览。
 * @param access - 每次调用解析可信作用域与所属会话。
 * @param resolve - 按模型键同步读取视觉能力与报价快照。
 * @param options - 可选镜号分配器。
 * @returns 估价、登记派发、幂等取消、运行查询、启动对账和释放方法。
 */
export function createReferenceAnalysis(
  ctx: Context,
  host: ReferenceAnalysisHost,
  storage: StorageSource,
  access: ReferenceAnalysisAccess,
  resolve: (key: AnalysisInput['model']) => VisionRoute | undefined,
  options: ReferenceAnalysisOptions = {},
) {
  const vision = createReferenceVision(host, storage, resolve)
  const newShotId = options.newShotId ?? createStoryboardShotId
  const activeRuns = new Map<RefRunId, ActiveRun>()
  let disposed = false

  function emitProgress(run: LocalRefRun): void {
    try {
      ctx.emit('hua/reference/progress', toProgress(run))
    } catch (error) {
      host.logger.warn('Reference video progress listener failed after commit', { runId: run.runId, error })
    }
  }

  function loadRowById(runId: RefRunId): SqliteRow | undefined {
    return dbStorage(() => host.huaDb.read(db =>
      db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE id=?`, [runId])))
  }

  function loadRowByKey(scope: DocumentScope, key: RequestId): SqliteRow | undefined {
    return dbStorage(() => host.huaDb.read(db =>
      db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE scope_kind=? AND scope_id=? AND request_key=?`, [
        scope.kind, scope.id, key,
      ])))
  }

  function replayExisting(row: SqliteRow, inputHash: string, approval: Approval, sessionId: SessionId): RefRun {
    if (String(row.input_hash) !== inputHash) {
      throw new ReferenceVideoError('HUA_REF_KEY_CONFLICT')
    }
    const storedApproval = parseStoredApproval(String(row.input_json))
    checkReplayApproval(storedApproval, approval, sessionId)
    return toRefRun(rowToLocalRun(row))
  }

  function readAndRecordTerminal(db: SqliteSession, runId: RefRunId): LocalRefRun {
    const row = db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE id=?`, [runId])
    if (!row) throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED')
    const run = rowToLocalRun(row)
    const { state, usage, sessionId } = run
    if (!isTerminal(state)) throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED')
    if (!options.accounting || !usage.batchesSent) return run
    const { model, quotaSource } = parseStoredInput(String(row.input_json))
    // 旧运行没有额度来源，不能用当前连接推断。
    if (quotaSource) {
      options.accounting.record(db, {
        runId, sessionId, model, source: quotaSource, state, usage,
        latencyMs: Math.max(0, Date.now() - Number(row.created_at)),
      })
    }
    return run
  }

  /**
   * 将数据库中未终结且无进程内可接管 job 的运行对账为 `interrupted`。
   * 已发出请求但响应未落库（`pending_batch` 非空）时标记 `HUA_REF_OUTCOME_UNKNOWN` 与未知费用。
   * @returns 本次对账转为 `interrupted` 的运行列表。
   */
  function reconcile(): readonly LocalRefRun[] {
    const updated = dbStorage(() => host.huaDb.transaction(db => {
      const rows = db.all(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE ${activeRun} ORDER BY created_at ASC, rowid ASC`)
      const reconciled: LocalRefRun[] = []
      const now = Date.now()
      for (const row of rows) {
        const runId = row.id as RefRunId
        if (activeRuns.has(runId)) continue
        const pendingBatch = row.pending_batch === null ? null : Number(row.pending_batch)
        const priorUsage = parseUsage(String(row.usage_json), pendingBatch)
        const unknown = pendingBatch !== null || priorUsage.unknownSpend
        const nextUsage: RunUsage = unknown ? { ...priorUsage, unknownSpend: true } : priorUsage
        const errorCode: ReferenceErrorCode | null = unknown ? 'HUA_REF_OUTCOME_UNKNOWN' : null
        db.run(
          `UPDATE reference_runs
           SET state='interrupted', seq=seq+1, usage_json=?, error_code=?, updated_at=?
           WHERE id=? AND ${activeRun}`,
          [JSON.stringify(nextUsage), errorCode, now, runId],
        )
        reconciled.push(readAndRecordTerminal(db, runId))
      }
      return reconciled
    }))
    for (const run of updated) emitProgress(run)
    return updated
  }

  function releaseActive(active: ActiveRun, outcome: JobOutcome): void {
    if (activeRuns.get(active.runId) === active) {
      activeRuns.delete(active.runId)
    }
    if (outcome.status !== 'completed' && !active.controller.signal.aborted) {
      active.controller.abort()
    }
    active.finish(outcome)
  }

  function attachJobId(runId: RefRunId, jobId: JobId): void {
    dbStorage(() => {
      host.huaDb.transaction(db => {
        db.run('UPDATE reference_runs SET job_id=?, updated_at=? WHERE id=?', [jobId, Date.now(), runId])
      })
    })
  }

  function markInterrupted(runId: RefRunId): LocalRefRun | undefined {
    const settled = dbStorage(() => host.huaDb.transaction(db => {
      const row = db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE id=?`, [runId])
      if (!row) return undefined
      const current = rowToLocalRun(row)
      if (isTerminal(current.state)) return undefined
      const unknown = current.pendingBatch !== null || current.usage.unknownSpend
      const nextUsage: RunUsage = unknown ? { ...current.usage, unknownSpend: true } : current.usage
      const errorCode: ReferenceErrorCode | null = unknown ? 'HUA_REF_OUTCOME_UNKNOWN' : null
      db.run(
        `UPDATE reference_runs
         SET state='interrupted', seq=seq+1, usage_json=?, error_code=?, updated_at=?
         WHERE id=? AND ${activeRun}`,
        [JSON.stringify(nextUsage), errorCode, Date.now(), runId],
      )
      return readAndRecordTerminal(db, runId)
    }))
    if (settled) emitProgress(settled)
    return settled
  }

  function transitionToRunning(runId: RefRunId): LocalRefRun | undefined {
    return dbStorage(() => host.huaDb.transaction(db => {
      const result = db.run(
        "UPDATE reference_runs SET state='running', seq=seq+1, updated_at=? WHERE id=? AND state='queued'",
        [Date.now(), runId],
      )
      if (result.changes === 0) return undefined
      const refreshed = db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE id=?`, [runId])
      return refreshed ? rowToLocalRun(refreshed) : undefined
    }))
  }

  function markBatchPending(runId: RefRunId, batchIndex: number, currentUsage: RunUsage): void {
    dbStorage(() => {
      host.huaDb.transaction(db => {
        const row = db.get('SELECT state FROM reference_runs WHERE id=?', [runId])
        if (!row || row.state !== 'running') throw new RunStoppedBeforeSend()
        const nextUsage: RunUsage = { ...currentUsage, batchesSent: currentUsage.batchesSent + 1 }
        db.run(
          "UPDATE reference_runs SET pending_batch=?, usage_json=?, updated_at=? WHERE id=? AND state='running'",
          [batchIndex, JSON.stringify(nextUsage), Date.now(), runId],
        )
      })
    })
  }

  function commitBatchProgress(
    runId: RefRunId,
    done: number,
    usage: RunUsage,
    candidate: VisionMerge | undefined,
  ): LocalRefRun | undefined {
    return dbStorage(() => host.huaDb.transaction(db => {
      const row = db.get('SELECT state FROM reference_runs WHERE id=?', [runId])
      if (!row || row.state !== 'running') return undefined
      if (candidate && (candidate.shots.length > 0 || candidate.limitations.length > 0)) {
        db.run(
          `UPDATE reference_runs
           SET done=?, seq=seq+1, pending_batch=NULL, usage_json=?, candidate_json=?, updated_at=?
           WHERE id=? AND state='running'`,
          [done, JSON.stringify(usage), serializeCandidate(candidate), Date.now(), runId],
        )
      } else {
        db.run(
          `UPDATE reference_runs
           SET done=?, seq=seq+1, pending_batch=NULL, usage_json=?, updated_at=?
           WHERE id=? AND state='running'`,
          [done, JSON.stringify(usage), Date.now(), runId],
        )
      }
      const refreshed = db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE id=?`, [runId])
      return refreshed ? rowToLocalRun(refreshed) : undefined
    }))
  }

  function settleTerminal(
    active: ActiveRun,
    params: {
      readonly state: TerminalState
      readonly done?: number
      readonly usage: RunUsage
      readonly pendingBatch: number | null
      readonly errorCode?: ReferenceErrorCode
      readonly candidate?: VisionMerge
    },
  ): void {
    try {
      const settled = dbStorage(() => host.huaDb.transaction(db => {
        const row = db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE id=?`, [active.runId])
        if (!row) return undefined
        const current = rowToLocalRun(row)
        if (isTerminal(current.state)) return undefined
        // 取消态下绝不把迟到结果提升为 succeeded 或发布新候选。
        const finalState = current.state === 'cancelling' && params.state !== 'interrupted' ? 'cancelled' : params.state
        const finalDone = finalState === 'succeeded' ? (params.done ?? current.total) : (params.done ?? current.done)
        const finalError = finalState === 'cancelled' || finalState === 'succeeded' ? null : (params.errorCode ?? null)
        const nextCandidate = finalState === 'cancelled' || !params.candidate
          ? undefined
          : serializeCandidate(params.candidate)
        if (nextCandidate !== undefined) {
          db.run(
            `UPDATE reference_runs
             SET state=?, done=?, seq=seq+1, pending_batch=?, usage_json=?, error_code=?, candidate_json=?, updated_at=?
             WHERE id=? AND ${activeRun}`,
            [finalState, finalDone, params.pendingBatch, JSON.stringify(params.usage), finalError, nextCandidate, Date.now(), active.runId],
          )
        } else {
          db.run(
            `UPDATE reference_runs
             SET state=?, done=?, seq=seq+1, pending_batch=?, usage_json=?, error_code=?, updated_at=?
             WHERE id=? AND ${activeRun}`,
            [finalState, finalDone, params.pendingBatch, JSON.stringify(params.usage), finalError, Date.now(), active.runId],
          )
        }
        return readAndRecordTerminal(db, active.runId)
      }))
      if (settled) {
        releaseActive(active, jobOutcome(settled))
        emitProgress(settled)
      } else {
        const current = loadRowById(active.runId)
        releaseActive(active, current ? jobOutcome(rowToLocalRun(current)) : { status: 'failed', detail: `${active.runId} settled` })
      }
    } catch (error) {
      host.logger.warn('Reference video terminal state commit failed', { runId: active.runId, error })
      releaseActive(active, { status: 'failed', detail: 'HUA_REF_STORAGE_FAILED' })
    }
  }

  function forceFailUnknown(active: ActiveRun): void {
    const current = loadRowById(active.runId)
    const local = current ? rowToLocalRun(current) : undefined
    const usage = local
      ? { ...local.usage, unknownSpend: true }
      : { ...initialUsage('', 0), unknownSpend: true }
    settleTerminal(active, {
      state: 'failed',
      usage,
      pendingBatch: local?.pendingBatch ?? null,
      errorCode: 'HUA_REF_OUTCOME_UNKNOWN',
    })
  }

  function handleJobCancel(runId: RefRunId, reason?: string): void {
    const active = activeRuns.get(runId)
    if (!active) return
    if (reason === 'owner disposed' || reason === 'jobs service disposed') {
      active.stopping = 'teardown'
      const settled = markInterrupted(runId)
      releaseActive(active, settled ? jobOutcome(settled) : { status: 'failed', detail: `${runId} interrupted` })
      return
    }
    if (active.stopping) return
    active.stopping = 'cancel'
    const cancelling = dbStorage(() => host.huaDb.transaction(db => {
      const result = db.run(
        "UPDATE reference_runs SET state='cancelling', seq=seq+1, updated_at=? WHERE id=? AND state IN ('queued','running')",
        [Date.now(), runId],
      )
      if (result.changes === 0) return undefined
      const refreshed = db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE id=?`, [runId])
      return refreshed ? rowToLocalRun(refreshed) : undefined
    }))
    if (!active.controller.signal.aborted) active.controller.abort()
    if (cancelling) emitProgress(cancelling)
  }

  async function execute(active: ActiveRun, prepared: PreparedVision): Promise<void> {
    const { runId, handle, controller } = active
    const { signal } = controller
    const batchFrames = prepared.batches.map(batch => batch.frames)
    const isStopped = (): boolean => active.stopping !== undefined || signal.aborted

    const initialRow = loadRowById(runId)
    if (!initialRow) {
      releaseActive(active, { status: 'failed', detail: 'HUA_REF_NOT_FOUND' })
      return
    }
    let usage = rowToLocalRun(initialRow).usage

    const started = transitionToRunning(runId)
    if (!started) {
      if (active.stopping === 'teardown') {
        const settled = markInterrupted(runId)
        releaseActive(active, settled ? jobOutcome(settled) : { status: 'failed', detail: `${runId} interrupted` })
        return
      }
      settleTerminal(active, { state: 'cancelled', usage, pendingBatch: null })
      return
    }
    emitProgress(started)
    if (!isStopped()) handle.updateProgress(`running 0/${prepared.total}`)

    const replies: VisionBatchReply[] = Array.from({ length: prepared.total }, () => ({ state: 'failed' }))
    let firstError: ReferenceErrorCode | undefined
    let stopEarly = false
    let stopAsInterrupted = false
    let unknownPendingBatch: number | null = null
    let doneCount = 0

    for (let index = 0; index < prepared.total; index += 1) {
      if (isStopped()) break

      const batch = prepared.batches[index]
      if (!batch) break
      const dispatch = { sent: false }
      const assembler = new BlockAssembler()
      let hasFinish = false
      let streamError: unknown

      try {
        const stream = prepared.sendNext(signal, batchIndex => {
          markBatchPending(runId, batchIndex, usage)
          usage = { ...usage, batchesSent: usage.batchesSent + 1 }
          dispatch.sent = true
        })
        for await (const chunk of stream) {
          assembler.push(chunk)
          if (chunk.type === 'finish') {
            hasFinish = true
            break
          }
        }
      } catch (error) {
        streamError = error
      }

      if (!dispatch.sent) {
        if (isStopped() || streamError instanceof RunStoppedBeforeSend) {
          break
        }
        firstError ??= streamError instanceof ReferenceVideoError
          ? streamError.code
          : 'HUA_REF_STORAGE_FAILED'
        stopEarly = true
        break
      }

      // 请求已发出：即使取消或迟到响应到达，也先核算用量。
      const cleanStop = streamError === undefined && hasFinish && assembler.finish.kind === 'stop'
      const applied = applyStreamUsage(usage, assembler.usage, prepared.pricing, batch.amount, cleanStop)
      usage = applied.usage

      if (isStopped()) {
        if (!applied.confirmed) {
          usage = { ...usage, unknownSpend: true }
          unknownPendingBatch = index
        }
        break
      }

      if (streamError !== undefined || !hasFinish || assembler.finish.kind === 'error' || assembler.finish.kind === 'aborted') {
        if (!applied.confirmed) {
          usage = { ...usage, unknownSpend: true }
          unknownPendingBatch = index
        }
        firstError ??= 'HUA_REF_OUTCOME_UNKNOWN'
        if (assembler.finish.kind === 'aborted' || isAbortError(streamError)) {
          stopAsInterrupted = true
        }
        stopEarly = true
        break
      }

      let reply: VisionBatchReply
      if (assembler.finish.kind !== 'stop') {
        reply = { state: 'failed' }
        firstError ??= 'HUA_REF_INVALID_OUTPUT'
      } else {
        const text = assembler.blocks().map(block => block.type === 'text' ? block.text : '').join('')
        reply = parseVisionBatchReply(text, batch.frames, prepared.sample.range, index)
        if (reply.state === 'failed') {
          firstError ??= 'HUA_REF_INVALID_OUTPUT'
        } else {
          usage = { ...usage, batchesCompleted: usage.batchesCompleted + 1 }
          doneCount += 1
        }
      }
      replies[index] = reply

      if (index < prepared.total - 1) {
        const partial = replies.some(item => item.state === 'succeeded')
          ? mergeCandidate(prepared.sample, batchFrames, replies, newShotId)
          : undefined
        const progress = commitBatchProgress(runId, doneCount, usage, partial)
        if (!progress) break
        emitProgress(progress)
        if (!isStopped()) handle.updateProgress(`running ${doneCount}/${prepared.total}`)
      }
    }

    if (active.stopping === 'teardown') {
      const settled = markInterrupted(runId)
      releaseActive(active, settled ? jobOutcome(settled) : { status: 'failed', detail: `${runId} interrupted` })
      return
    }
    if (isStopped()) {
      settleTerminal(active, {
        state: 'cancelled',
        done: doneCount,
        usage,
        pendingBatch: unknownPendingBatch,
      })
      return
    }

    const merged = mergeCandidate(prepared.sample, batchFrames, replies, newShotId)
    if (!stopEarly && firstError === undefined && merged.adoptable) {
      settleTerminal(active, {
        state: 'succeeded',
        done: prepared.total,
        usage,
        pendingBatch: null,
        candidate: merged,
      })
      return
    }

    const terminalState = stopAsInterrupted ? 'interrupted' : 'failed'
    settleTerminal(active, {
      state: terminalState,
      done: doneCount,
      usage,
      pendingBatch: unknownPendingBatch,
      errorCode: firstError ?? 'HUA_REF_INVALID_OUTPUT',
      ...(merged.shots.length > 0 || merged.limitations.length > 0 ? { candidate: merged } : {}),
    })
  }

  function estimate(input: AnalysisInput): Quote {
    return vision.estimate(input)
  }

  function analyze(input: AnalysisInput, key: RequestId, approval: Approval): RefRun {
    const ref = storage.verify(input.referenceId)
    const { scope, referenceId } = ref
    const session = access.session()
    const hash = requestHash(input)

    const existing = loadRowByKey(scope, key)
    if (existing) {
      return replayExisting(existing, hash, approval, session.id)
    }
    if (disposed) throw new ReferenceVideoError('HUA_REF_BUSY')

    const busy = dbStorage(() => host.huaDb.read(db =>
      db.get(`SELECT 1 FROM reference_runs WHERE reference_id=? AND ${activeRun}`, [referenceId])))
    if (busy) throw new ReferenceVideoError('HUA_REF_BUSY')

    const prepared = vision.prepare(session, input, key, approval)
    const now = Date.now()
    const runId = brandString<RefRunId>(uuidv7())
    const storedInput = JSON.stringify({
      version: 1,
      referenceId: input.referenceId,
      sampleId: input.sampleId,
      model: input.model,
      quotaSource: options.accounting?.quotaSource(),
      focus: [...new Set(input.focus)].sort(),
      instructions: input.instructions,
      approval: {
        sessionId: approval.sessionId,
        key: approval.key,
        fingerprint: approval.fingerprint,
        budget: { amount: approval.budget.amount, currency: approval.budget.currency },
      },
    })
    const usageJson = JSON.stringify(initialUsage(prepared.pricing.currency, prepared.quote.cost.amount))

    const reserved = dbStorage(() => host.huaDb.transaction(db => {
      const binding = db.get(
        'SELECT 1 FROM reference_videos WHERE id=? AND scope_kind=? AND scope_id=? AND deleted_at IS NULL',
        [referenceId, scope.kind, scope.id],
      )
      if (!binding) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
      const raced = db.get(
        `SELECT ${RUN_COLUMNS} FROM reference_runs WHERE scope_kind=? AND scope_id=? AND request_key=?`,
        [scope.kind, scope.id, key],
      )
      if (raced) return { created: false as const, row: raced }
      const activeRow = db.get(`SELECT 1 FROM reference_runs WHERE reference_id=? AND ${activeRun}`, [referenceId])
      if (activeRow) throw new ReferenceVideoError('HUA_REF_BUSY')
      db.run(
        `INSERT INTO reference_runs (
          id, scope_kind, scope_id, reference_id, session_id, request_key, input_hash, input_json,
          state, usage_json, seq, done, total, job_id, pending_batch, error_code, candidate_json,
          created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?, 'queued', ?, 1, 0, ?, NULL, NULL, NULL, NULL, ?, ?)`,
        [runId, scope.kind, scope.id, referenceId, session.id, key, hash, storedInput, usageJson, prepared.total, now, now],
      )
      const inserted = db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE id=?`, [runId])
      if (!inserted) throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED')
      return { created: true as const, row: inserted }
    }))

    if (!reserved.created) {
      return replayExisting(reserved.row, hash, approval, session.id)
    }

    const toolCall = access.toolCall?.()
    try {
      host.jobs.start({
        kind: 'hua-reference',
        owner: session.id,
        label: `reference-analyze ${referenceId} ${runId}`,
        ...(toolCall && { toolCall }),
        run: handle => {
          attachJobId(runId, handle.id)
          const controller = new AbortController()
          const { promise: done, resolve } = Promise.withResolvers<JobOutcome>()
          const active: ActiveRun = {
            runId, referenceId, scope: { ...scope }, sessionId: session.id,
            jobId: handle.id, controller, handle, finish: resolve,
            stopping: undefined,
          }
          activeRuns.set(runId, active)
          // jobs.start 同步提交注册后才进入异步分批执行。
          queueMicrotask(() => {
            if (activeRuns.get(runId) !== active) return
            void execute(active, prepared).catch((error: unknown) => {
              host.logger.warn('Reference video analysis execution failed', { runId, error })
              forceFailUnknown(active)
            })
          })
          return {
            done,
            cancel: reason => {
              handleJobCancel(runId, reason)
            },
          }
        },
      })
    } catch (cause) {
      host.logger.warn('Reference video job dispatch failed', { runId, cause })
      const active = activeRuns.get(runId)
      if (active) {
        releaseActive(active, { status: 'failed', detail: `${runId} interrupted` })
      }
      const interrupted = markInterrupted(runId)
      if (interrupted && interrupted.jobId !== null) {
        return toRefRun(interrupted)
      }
      throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED', { cause })
    }

    const latestRow = loadRowById(runId)
    if (!latestRow) throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED')
    const latest = rowToLocalRun(latestRow)
    if (latest.seq === 1) emitProgress(latest)
    return toRefRun(latest)
  }

  function cancel(runId: RefRunId): RefRun {
    const scope = access.current()
    const row = loadRowById(runId)
    if (!row) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    const current = rowToLocalRun(row)
    if (!sameScope(current.scope, scope)) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    storage.verify(current.referenceId)

    if (isTerminal(current.state) || current.state === 'cancelling') {
      return toRefRun(current)
    }

    const active = activeRuns.get(runId)
    if (!active) {
      const reconciled = markInterrupted(runId)
      return toRefRun(reconciled ?? current)
    }

    active.stopping = 'cancel'
    const updated = dbStorage(() => host.huaDb.transaction(db => {
      db.run(
        "UPDATE reference_runs SET state='cancelling', seq=seq+1, updated_at=? WHERE id=? AND state IN ('queued','running')",
        [Date.now(), runId],
      )
      const refreshed = db.get(`SELECT ${RUN_COLUMNS} FROM reference_runs WHERE id=?`, [runId])
      return refreshed ? rowToLocalRun(refreshed) : undefined
    }))
    if (!updated) throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED')

    if (!active.controller.signal.aborted) active.controller.abort()
    if (updated.state === 'cancelling') emitProgress(updated)
    try {
      host.jobs.kill(active.jobId, active.sessionId, 'cancelled')
    } catch (error) {
      // job 可能已先结算或被测试桩省略，DB 状态与本地 AbortSignal 仍是权威。
      host.logger.warn('Reference video job kill notification failed', { runId, jobId: active.jobId, error })
    }
    return toRefRun(updated)
  }

  function getRun(runId: RefRunId): LocalRefRun {
    const scope = access.current()
    const row = loadRowById(runId)
    if (!row) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    const current = rowToLocalRun(row)
    if (!sameScope(current.scope, scope)) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    storage.verify(current.referenceId)
    return current
  }

  function findRunByKey(scope: DocumentScope, key: RequestId): LocalRefRun | undefined {
    if (!sameScope(scope, access.current())) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    const row = loadRowByKey(scope, key)
    if (!row) return undefined
    const current = rowToLocalRun(row)
    storage.verify(current.referenceId)
    return current
  }

  function dispose(): void {
    disposed = true
    for (const active of [...activeRuns.values()]) {
      active.stopping = 'teardown'
      const settled = markInterrupted(active.runId)
      releaseActive(active, settled ? jobOutcome(settled) : { status: 'failed', detail: `${active.runId} interrupted` })
    }
  }

  reconcile()

  const service = { estimate, analyze, cancel } satisfies Pick<ReferenceVideo, 'estimate' | 'analyze' | 'cancel'>
  return { ...service, getRun, findRunByKey, reconcile, dispose }
}
