/** Host 独占的单链存储，调用前由 provider 复核访问权限。 */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type { PlanGraph, TaskInitiator } from '@hua/contracts'
import type { HuaDb, SqliteRow, SqliteSession } from '@hua/db'
import type { CostEstimate } from '@hua/generation'
import { recordUsageInTransaction } from '@hua/usage'
import { z } from 'zod'
import { begin, commit, pending, receipts, recordEvidence, type ApplicationReservation, type ChainAppliedEvent, type ChainApplicationId, type PendingApplication } from './applications.ts'
import type { PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import { newChainRunId, type ChainRunId, type ChainScope } from './requests.ts'
import { writePlan } from './plans.ts'
import { readCompletion, settleRun } from './stored-outcome.ts'
import type { ApplyReceipt, ChainCompletion, ChainOutcome, ChainRun, Selection } from './results.ts'
import { requestHash, runId, storage, uuid, storedInput, usageSchema, type ChainInput, type PendingCall } from './stored-input.ts'
import { workUnits } from './work-units.ts'

type SessionId = Extract<TaskInitiator, { author: 'agent' }>['sessionId']

/** 只有新建占位的调用方可以派发 job，派发前 jobId 为空。 */
export interface StoredChainRun extends ChainInput {
  readonly sessionId: SessionId
  readonly run: ChainRun
  readonly seq: number
  readonly usage: CostEstimate
  readonly pending?: readonly PendingCall[]
}

const rowSchema = z.object({
  id: runId, session_id: z.string().min(1).transform(value => brandString<SessionId>(value)),
  job_id: z.string().min(1).transform(value => brandString<JobId>(value)).nullable(),
  state: z.enum(['running', 'succeeded', 'failed', 'cancelled', 'interrupted', 'unknown']),
  stage: z.enum(['queued', 'running', 'repair']), attempt: z.int().nonnegative(),
  seq: z.int().positive(), completed: z.int().nonnegative(), total: z.int().positive(), usage_json: z.string(),
})

function snapshot(row: SqliteRow): StoredChainRun {
  const input = storedInput(row.input_json)
  const { scope, chain, idempotencyKey } = input.request
  if (row.scope_id !== scope.id || row.scope_kind !== scope.kind || row.chain_key !== chain
    || row.idempotency_key !== idempotencyKey || row.request_hash !== requestHash(input)) {
    throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
  }
  const { id, session_id, job_id, state, seq, stage, attempt, completed, total, usage_json } = rowSchema.parse(row)
  const { pending, ...usage } = usageSchema.parse(JSON.parse(usage_json))
  return {
    ...input, sessionId: session_id, seq, usage, ...(pending && { pending }),
    run: {
      id, jobId: job_id, scope, chain, seq, stage, attempt, status: state, progress: { completed, total },
      ...(input.request.chain === 'shots_compile' && { targetCanvasId: input.request.intent.canvasId }),
      ...(input.request.chain === 'style' && input.request.intent.current && { styleBaseRev: input.request.intent.current.rev }),
      application: chain === 'review' || chain === 'watch' ? 'none' : input.playbookRunId ? 'playbook' : 'direct',
    },
  }
}

function byKey(db: SqliteSession, scope: ChainScope, key: string) {
  return db.get('SELECT * FROM chain_runs WHERE scope_kind=? AND scope_id=? AND idempotency_key=?', [scope.kind, scope.id, key])
}

function runRow(db: SqliteSession, id: ChainRunId) {
  const row = db.get('SELECT * FROM chain_runs WHERE id=?', [id])
  if (!row) throw new ChainError('HUA_CHAIN_RUN_NOT_FOUND')
  return row
}

function lookup(db: SqliteSession, id: ChainRunId) {
  return snapshot(runRow(db, id))
}

function stopped({ run, usage }: StoredChainRun, status: 'cancelled' | 'interrupted'): ChainCompletion {
  if (status === 'cancelled') return { status, usage, diagnostics: [] }
  return {
    status, usage, errorCode: 'HUA_CHAIN_INTERRUPTED',
    diagnostics: run.jobId === null ? [] : [{
      code: 'HUA_CHAIN_OUTCOME_UNKNOWN', message: '仅保留已记录的用量，请核对远端账单后再决定是否重新运行。',
    }],
  }
}

/** 仅补记已停止运行的最后一批回执，原调用已入账时保留原结果。 */
export function recoverChainUsage(db: SqliteSession): void {
  const rows = db.all(`SELECT id, session_id, usage_json FROM chain_runs
    WHERE state!='running' AND json_array_length(usage_json,'$.pending')>0`)
  for (const row of rows) {
    const id = runId.parse(row.id)
    const sessionId = rowSchema.shape.session_id.parse(row.session_id)
    const { pending, ...usage } = usageSchema.parse(JSON.parse(z.string().parse(row.usage_json)))
    if (!pending) continue
    for (const { unit, attempt, costRef, ...call } of pending) {
      recordUsageInTransaction(db, {
        ...call, callRef: `chain:${id}:${unit}:${attempt}`, sessionId, operation: 'llm',
        metric: 'token', ...(costRef !== undefined && { currency: usage.currency, costRef }), outcome: 'unknown',
      })
    }
    db.run('UPDATE chain_runs SET usage_json=?, updated_at=? WHERE id=?', [JSON.stringify(usage), Date.now(), id])
  }
}

/** 已确认的调用逐笔入账，运行中或仍有未知调用时继续占用剩余报价。 */
export function readChainReservations(db: SqliteSession, sessionId: SessionId) {
  return db.all(`SELECT id, json_extract(input_json,'$.initiator.callId') AS call_id,
      json_extract(input_json,'$.playbookRunId') AS playbook_run_id,
      state, usage_json, reserved_amount FROM chain_runs
    WHERE session_id=? AND reserved_amount IS NOT NULL AND
      (state IN ('running','unknown','interrupted') OR json_array_length(usage_json,'$.pending')>0)`,
  [sessionId]).map(row => {
    const usage = usageSchema.parse(JSON.parse(z.string().parse(row.usage_json)))
    const holdQuote = row.state === 'running' || row.state === 'unknown'
      || (row.state === 'interrupted' && (usage.metrics.unknownCalls ?? 0) > 0)
    return {
      tool: row.playbook_run_id !== null ? 'playbook_run' : 'chain_run',
      callPrefix: `chain:${runId.parse(row.id)}:`,
      ...(row.call_id !== null && { requestKey: `${sessionId}:${z.string().min(1).parse(row.call_id)}` }),
      currency: usage.currency,
      amount: holdQuote ? Math.max(usage.amount, z.number().nonnegative().parse(row.reserved_amount)) : usage.amount,
    }
  })
}

/** 在已登记 chains 迁移的本机库中持久化运行。 */
export class ChainStore {
  constructor(private readonly database: HuaDb, private readonly onApplied?: (event: ChainAppliedEvent) => void) {}

  /** 仅更新尚未应用的本地阻塞计划，快照序号和逐镜结果原子提交。 */
  adjustDraft(run: ChainRun, graph: PlanGraph, compilerVersion: string): ChainRun {
    return storage(() => this.database.transaction(db => {
      const entry = lookup(db, run.id)
      if (!entry.basis?.draft || entry.seq !== run.seq || entry.run.status !== 'succeeded'
        || db.get('SELECT id FROM chain_applications WHERE run_id=?', [run.id])) {
        throw new ChainError('HUA_CHAIN_STALE_INPUT')
      }
      const now = Date.now()
      writePlan(db, run.id, entry.request, graph, compilerVersion, now, true)
      db.run('UPDATE chain_runs SET seq=seq+1, updated_at=? WHERE id=?', [now, run.id])
      return lookup(db, run.id).run
    }))
  }

  /** 同域同键重放返回首个快照，只有 created 为 true 时可以派发。 */
  reserve(input: ChainInput, sessionId: SessionId, currency: string, reservedAmount?: number): StoredChainRun & { created: boolean } {
    return storage(() => this.database.transaction(db => this.#reserve(db, input, sessionId, currency, reservedAmount)))
  }

  #reserve(db: SqliteSession, input: ChainInput, sessionId: SessionId, currency: string, reservedAmount?: number) {
    const { scope, chain, idempotencyKey } = input.request
    const hash = requestHash(input)
    const existing = byKey(db, scope, idempotencyKey)
    if (existing) {
      if (existing.request_hash !== hash) throw new ChainError('HUA_CHAIN_KEY_CONFLICT')
      return { created: false, ...snapshot(existing) }
    }
    const id = newChainRunId()
    const now = Date.now()
    const total = workUnits(input.request)
    db.run(`INSERT INTO chain_runs
      (id, created_at, updated_at, scope_kind, scope_id, chain_key, idempotency_key, request_hash,
       session_id, input_json, state, seq, completed, total, usage_json, reserved_amount)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', 1, 0, ?, ?, ?)`, [
      id, now, now, scope.kind, scope.id, chain, idempotencyKey, hash, sessionId,
      JSON.stringify(input), total, JSON.stringify({ currency, amount: 0, metrics: {} }), reservedAmount ?? null,
    ])
    return { created: true, ...lookup(db, id) }
  }

  /** 本地预览不派发 job，登记、逐镜计划和终态在同一事务内提交。 */
  saveDraft(input: ChainInput, sessionId: SessionId, result: ChainCompletion, compilerVersion: string): { created: boolean; run: ChainRun } {
    return storage(() => this.database.transaction(db => {
      const entry = this.#reserve(db, input, sessionId, result.usage.currency)
      if (entry.created) {
        db.run("UPDATE chain_runs SET stage='running' WHERE id=?", [entry.run.id])
        settleRun(db, entry, result, compilerVersion)
      }
      return { created: entry.created, run: lookup(db, entry.run.id).run }
    }))
  }

  /** 返回与运行一一对应的持久计划 ID。 */
  planId(id: ChainRunId): Branded<'HuaPlanId'> {
    return storage(() => this.database.read(db =>
      brandString<Branded<'HuaPlanId'>>(uuid.parse(db.get('SELECT id FROM plans WHERE run_id=?', [id])?.id))))
  }

  /** 按首个请求的归属和幂等键恢复，缺失时返回 undefined。 */
  findByKey(scope: ChainScope, key: string): StoredChainRun | undefined {
    return storage(() => this.database.read(db => {
      const row = byKey(db, scope, key)
      return row && snapshot(row)
    }))
  }

  /** 读取进度、冻结请求和发起人。 */
  get(id: ChainRunId): StoredChainRun {
    return storage(() => this.database.read(db => lookup(db, id)))
  }

  /** 派发后只允许绑定同一个 job。 */
  attachJob(id: ChainRunId, jobId: JobId): StoredChainRun {
    return storage(() => this.database.transaction(db => {
      db.run("UPDATE chain_runs SET job_id=?, updated_at=? WHERE id=? AND job_id IS NULL AND state='running'", [jobId, Date.now(), id])
      const current = lookup(db, id)
      if (current.run.jobId !== jobId) throw new ChainError('HUA_CHAIN_WRITE_CONFLICT')
      return current
    }))
  }

  /** 已结算的运行忽略迟到进度。 */
  progress(id: ChainRunId, completed: number, usage: CostEstimate, attempt: number = 1, pending?: readonly PendingCall[]): StoredChainRun {
    return storage(() => this.database.transaction(db => {
      db.run(`UPDATE chain_runs SET completed=?, usage_json=?, stage=?, attempt=?, seq=seq+1, updated_at=?
        WHERE id=? AND state='running' AND completed<=? AND attempt<=?`, [
        completed, JSON.stringify(pending?.length ? { ...usage, pending } : usage), attempt > 1 ? 'repair' : 'running', attempt, Date.now(), id, completed, attempt,
      ])
      return lookup(db, id)
    }))
  }

  /** 整图和终态原子提交。编译成功时须提供实际编译器版本。 */
  settle(id: ChainRunId, completion: ChainCompletion, compilerVersion?: string): StoredChainRun {
    return this.trySettle(id, completion, compilerVersion).entry
  }

  /** 只有赢得终态写入的调用方可以发送通知。取消和中断在写事务内取最后一次累计用量。 */
  trySettle(id: ChainRunId, result: ChainCompletion | 'cancelled' | 'interrupted', compilerVersion?: string): { changed: boolean; entry: StoredChainRun } {
    return storage(() => this.database.transaction(db => {
      const entry = lookup(db, id)
      if (entry.run.status !== 'running') return { changed: false, entry }
      const completion = typeof result === 'string' ? stopped(entry, result) : result
      settleRun(db, entry, completion, compilerVersion)
      return { changed: true, entry: lookup(db, id) }
    }))
  }

  /** 在 Host 接受新请求前对账，已提交的终态不参与恢复。 */
  unfinished(): readonly ChainRunId[] {
    return storage(() => this.database.read(db =>
      db.all("SELECT id FROM chain_runs WHERE state='running'").map(row => runId.parse(row.id))))
  }

  /** 运行中无终态，成功编译时按镜头顺序返回完整图和报告。 */
  outcome(id: ChainRunId): ChainOutcome | undefined {
    return storage(() => this.database.read(db => {
      const row = runRow(db, id)
      const entry = snapshot(row)
      const result = readCompletion(db, entry, row)
      return result && result.status === 'succeeded'
        ? { ...result, runId: id, receipts: receipts(db, entry, result.candidate) }
        : result && { ...result, runId: id, receipts: [] }
    }))
  }

  /** 只在获得新占位后执行目标写入，已完成时返回原回执。 */
  beginApplication(id: ChainRunId, selection: Selection, origin: TaskInitiator, owner?: PlaybookRunId): ApplicationReservation {
    return storage(() => this.database.transaction(db => {
      const row = runRow(db, id)
      const entry = snapshot(row)
      return begin(db, entry, readCompletion(db, entry, row), selection, origin, owner)
    }))
  }

  /** 在最终提交前保存目标服务返回的精确回执，支持中断后核实补记。 */
  recordApplicationEvidence(id: ChainApplicationId, receipt: ApplyReceipt): void {
    storage(() => {
      this.database.transaction(db => {
        const row = runRow(db, receipt.runId)
        const entry = snapshot(row)
        const result = readCompletion(db, entry, row)
        if (result?.status !== 'succeeded') throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
        recordEvidence(db, id, entry, result.candidate, receipt)
      })
    })
  }

  /** 目标成功后补记实际回执。 */
  commitApplication(id: ChainApplicationId, receipt: ApplyReceipt): ApplyReceipt {
    const saved = storage(() => this.database.transaction(db => {
      const row = runRow(db, receipt.runId)
      const entry = snapshot(row)
      const result = readCompletion(db, entry, row)
      if (result?.status !== 'succeeded') throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
      return commit(db, id, entry, result.candidate, receipt)
    }))
    if (saved.event) this.onApplied?.(saved.event)
    return saved.receipt
  }

  /** 只有目标明确拒绝、未产生写入时才允许重试。 */
  releaseApplication(id: ChainApplicationId): void {
    storage(() => {
      this.database.transaction(db => {
        db.run("DELETE FROM chain_applications WHERE id=? AND state='pending'", [id])
      })
    })
  }

  /** 重启后核对未完成的目标写入。 */
  pendingApplications(id: ChainRunId): readonly PendingApplication[] {
    return storage(() => this.database.read(db => {
      lookup(db, id)
      return pending(db, id)
    }))
  }

  /** 重启后列出仍有待核对目标写入的运行标识。 */
  pendingApplicationRuns(): readonly ChainRunId[] {
    return storage(() => this.database.read(db =>
      db.all("SELECT DISTINCT run_id FROM chain_applications WHERE state='pending' ORDER BY rowid")
        .map(row => runId.parse(row.run_id))))
  }
}
