/** Host 独占的单链存储，调用前由 provider 复核访问权限。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type { TaskInitiator } from '@hua/contracts'
import type { HuaDb, SqliteRow, SqliteSession } from '@hua/db'
import type { CostEstimate } from '@hua/generation'
import { z } from 'zod'
import { begin, commit, pending, receipts, type ApplicationReservation, type ChainApplicationId, type PendingApplication } from './applications.ts'
import type { PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import { newChainRunId, type ChainRunId, type ChainScope } from './requests.ts'
import { readCompletion, settleRun } from './stored-outcome.ts'
import type { ApplyReceipt, ChainCompletion, ChainOutcome, ChainRun, Selection } from './results.ts'
import { requestHash, runId, storage, storedInput, usageSchema, type ChainInput } from './stored-input.ts'
import { workUnits } from './work-units.ts'

type SessionId = Extract<TaskInitiator, { author: 'agent' }>['sessionId']

/** 只有新建占位的调用方可以派发 job，派发前 jobId 为空。 */
export interface StoredChainRun extends ChainInput {
  readonly sessionId: SessionId
  readonly run: Omit<ChainRun, 'jobId'> & { readonly jobId: JobId | null }
  readonly seq: number
  readonly usage: CostEstimate
}

const rowSchema = z.object({
  id: runId, session_id: z.string().min(1).transform(value => brandString<SessionId>(value)),
  job_id: z.string().min(1).transform(value => brandString<JobId>(value)).nullable(),
  state: z.enum(['running', 'succeeded', 'failed', 'cancelled', 'interrupted', 'unknown']),
  seq: z.int().positive(), completed: z.int().nonnegative(), total: z.int().positive(), usage_json: z.string(),
})

function snapshot(row: SqliteRow): StoredChainRun {
  const input = storedInput(row.input_json)
  const { scope, chain, idempotencyKey } = input.request
  if (row.scope_id !== scope.id || row.scope_kind !== scope.kind || row.chain_key !== chain
    || row.idempotency_key !== idempotencyKey || row.request_hash !== requestHash(input)) {
    throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
  }
  const { id, session_id, job_id, state, seq, completed, total, usage_json } = rowSchema.parse(row)
  return {
    ...input, sessionId: session_id, seq, usage: usageSchema.parse(JSON.parse(usage_json)),
    run: {
      id, jobId: job_id, scope, chain, status: state, progress: { completed, total },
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

/** 在已登记 chains 迁移的本机库中持久化运行。 */
export class ChainStore {
  constructor(private readonly database: HuaDb) {}

  /** 同域同键重放返回首个快照，只有 created 为 true 时可以派发。 */
  reserve(input: ChainInput, sessionId: SessionId, currency: string) {
    const { scope, chain, idempotencyKey } = input.request
    const hash = requestHash(input)
    return storage(() => this.database.transaction(db => {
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
         session_id, input_json, state, seq, completed, total, usage_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', 1, 0, ?, ?)`, [
        id, now, now, scope.kind, scope.id, chain, idempotencyKey, hash, sessionId,
        JSON.stringify(input), total, JSON.stringify({ currency, amount: 0, metrics: {} }),
      ])
      return { created: true, ...lookup(db, id) }
    }))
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
  progress(id: ChainRunId, completed: number, usage: CostEstimate): StoredChainRun {
    return storage(() => this.database.transaction(db => {
      db.run(`UPDATE chain_runs SET completed=?, usage_json=?, seq=seq+1, updated_at=?
        WHERE id=? AND state='running' AND completed<=?`, [completed, JSON.stringify(usage), Date.now(), id, completed])
      return lookup(db, id)
    }))
  }

  /** 整图和终态原子提交。编译成功时须提供实际编译器版本。 */
  settle(id: ChainRunId, completion: ChainCompletion, compilerVersion?: string): StoredChainRun {
    return storage(() => this.database.transaction(db => {
      settleRun(db, lookup(db, id), completion, compilerVersion)
      return lookup(db, id)
    }))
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

  /** 目标成功后补记实际回执。 */
  commitApplication(id: ChainApplicationId, receipt: ApplyReceipt): ApplyReceipt {
    return storage(() => this.database.transaction(db => {
      const row = runRow(db, receipt.runId)
      const entry = snapshot(row)
      const result = readCompletion(db, entry, row)
      if (result?.status !== 'succeeded') throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
      return commit(db, id, entry, result.candidate, receipt)
    }))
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
}
