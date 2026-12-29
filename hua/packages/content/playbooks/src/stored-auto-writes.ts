/** 读写本机 script_auto_writes 表，维护作品唯一的活动或已暂停分集连写状态。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChainErrorCode } from '@hua/chains'
import { TaskInitiatorSchema, type TaskInitiator } from '@hua/contracts'
import type { SqliteRow, SqliteSession } from '@hua/db'
import { UUID_V7_PATTERN } from '@hua/ids'
import { z } from 'zod'
import { HUA_PLY_ERROR_CODES, PlaybookError, type PlaybookErrorCode } from './errors.ts'
import type {
  AutoWriteId, AutoWritePauseReason, AutoWriteView, Position, QuoteId, RequestId, RunId, ScriptId, StageId, StepId,
} from './types.ts'

const uuid = z.string().regex(UUID_V7_PATTERN)
const autoWriteIdSchema = uuid.transform(id => brandString<AutoWriteId>(id))
const scriptIdSchema = uuid.transform(id => brandString<ScriptId>(id))
const runIdSchema = uuid.transform(id => brandString<RunId>(id))
const stageIdSchema = z.string().min(1).transform(id => brandString<StageId>(id))
const stepIdSchema = z.string().min(1).transform(id => brandString<StepId>(id))
const requestIdSchema = z.string().refine(value => value.trim().length > 0).transform(id => brandString<RequestId>(id))
const quoteIdSchema = z.string().min(1).transform(id => brandString<QuoteId>(id))
const positive = z.int().positive()
const positionSchema = z.strictObject({ stageId: stageIdSchema, stepId: stepIdSchema, episode: positive.nullable() })
const stateSchema = z.enum(['running', 'paused', 'completed', 'cancelled'])
const pauseReasonSchema = z.enum([
  'checkpoint', 'missing_input', 'budget_exceeded', 'failed', 'interrupted', 'outcome_unknown',
])
const errorCodeSchema = z.enum(HUA_PLY_ERROR_CODES)
const writtenKeysSchema = z.array(positive)

const rowSchema = z.strictObject({
  id: autoWriteIdSchema,
  created_at: z.int(),
  updated_at: z.int(),
  script_id: scriptIdSchema,
  request_id: requestIdSchema,
  request_hash: quoteIdSchema,
  stage_id: stageIdSchema,
  from_episode: positive,
  to_episode: positive,
  state: stateSchema,
  position_json: z.string(),
  completed_steps: z.int().nonnegative(),
  total_steps: positive,
  progress_keys_json: z.string(),
  written_keys_json: z.string(),
  origin_json: z.string(),
  current_run_id: runIdSchema.nullable(),
  pause_reason: pauseReasonSchema.nullable(),
  missing_json: z.string().nullable(),
  error_code: errorCodeSchema.nullable(),
  chain_error_code: z.string().min(1).nullable(),
})

/** 本机 script_auto_writes 表中已解码的分集连写记录。 */
export interface StoredAutoWrite {
  readonly id: AutoWriteId
  readonly scriptId: ScriptId
  readonly requestId: RequestId
  readonly quoteId: QuoteId
  readonly stageId: StageId
  readonly fromEpisode: number
  readonly toEpisode: number
  readonly state: 'running' | 'paused' | 'completed' | 'cancelled'
  readonly position: Position
  readonly completedSteps: number
  readonly totalSteps: number
  readonly progressKeys: readonly string[]
  readonly writtenEpisodeKeys: readonly number[]
  readonly origin: TaskInitiator
  readonly currentRunId: RunId | null
  readonly pauseReason: AutoWritePauseReason | null
  readonly missing: Position | null
  readonly errorCode: PlaybookErrorCode | null
  readonly chainErrorCode: ChainErrorCode | null
  readonly createdAt: number
  readonly updatedAt: number
}

/**
 * 解码单条 `script_auto_writes` 数据库记录。
 * @param raw - SQLite 查询返回行。
 * @returns 已校验品牌类型与枚举的连写记录。
 */
export function parseStoredAutoWrite(raw: SqliteRow): StoredAutoWrite {
  const row = rowSchema.parse(raw)
  return {
    id: row.id,
    scriptId: row.script_id,
    requestId: row.request_id,
    quoteId: row.request_hash,
    stageId: row.stage_id,
    fromEpisode: row.from_episode,
    toEpisode: row.to_episode,
    state: row.state,
    position: positionSchema.parse(JSON.parse(row.position_json)),
    completedSteps: row.completed_steps,
    totalSteps: row.total_steps,
    progressKeys: z.array(z.string().min(1)).parse(JSON.parse(row.progress_keys_json)),
    writtenEpisodeKeys: writtenKeysSchema.parse(JSON.parse(row.written_keys_json)),
    origin: TaskInitiatorSchema.parse(JSON.parse(row.origin_json)),
    currentRunId: row.current_run_id,
    pauseReason: row.pause_reason,
    missing: row.missing_json === null ? null : positionSchema.parse(JSON.parse(row.missing_json)),
    errorCode: row.error_code,
    chainErrorCode: row.chain_error_code as ChainErrorCode | null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/**
 * 将持久化的永久集键映射为当前集目录中的显示集号，组装对外 `AutoWriteView`。
 * @param stored - 已落库的连写记录。
 * @param episodeKeys - 作品当前的永久集键序列。
 * @returns 供视图与工具返回的连写快照。
 */
export function toAutoWriteView(
  stored: StoredAutoWrite,
  episodeKeys: readonly number[],
): AutoWriteView & { readonly terminal?: 'completed' | 'cancelled' } {
  const writtenEpisodes = stored.writtenEpisodeKeys
    .map(key => episodeKeys.indexOf(key) + 1)
    .filter(episode => episode > 0)
    .sort((left, right) => left - right)
  return structuredClone({
    id: stored.id,
    scriptId: stored.scriptId,
    stageId: stored.stageId,
    fromEpisode: stored.fromEpisode,
    toEpisode: stored.toEpisode,
    state: stored.state === 'running' ? 'running' : 'paused',
    ...(stored.state === 'completed' || stored.state === 'cancelled' ? { terminal: stored.state } : {}),
    position: stored.position,
    completedSteps: stored.completedSteps,
    totalSteps: stored.totalSteps,
    writtenEpisodes,
    ...(stored.currentRunId ? { currentRunId: stored.currentRunId } : {}),
    ...(stored.pauseReason ? { pauseReason: stored.pauseReason } : {}),
    ...(stored.missing ? { missing: stored.missing } : {}),
    ...(stored.errorCode ? { errorCode: stored.errorCode } : {}),
    ...(stored.chainErrorCode ? { chainErrorCode: stored.chainErrorCode } : {}),
  })
}

/**
 * 按连写标识读取单条记录。
 * @param db - SQLite 会话。
 * @param id - 连写标识。
 * @returns 匹配的记录；不存在时返回 undefined。
 */
export function findAutoWriteById(db: SqliteSession, id: AutoWriteId): StoredAutoWrite | undefined {
  const row = db.get('SELECT * FROM script_auto_writes WHERE id=?', [id])
  return row ? parseStoredAutoWrite(row) : undefined
}

/**
 * 按作品与幂等请求标识查找已登记的连写记录。
 * @param db - SQLite 会话。
 * @param scriptId - 作品标识。
 * @param requestId - 请求幂等键。
 * @returns 匹配的记录；不存在时返回 undefined。
 */
export function findAutoWriteByRequest(db: SqliteSession, scriptId: ScriptId, requestId: RequestId): StoredAutoWrite | undefined {
  const row = db.get('SELECT * FROM script_auto_writes WHERE script_id=? AND request_id=?', [scriptId, requestId])
  return row ? parseStoredAutoWrite(row) : undefined
}

/**
 * 查询作品当前处于 `running` 或 `paused` 的连写记录。
 * @param db - SQLite 会话。
 * @param scriptId - 作品标识。
 * @returns 活动或暂停中的连写记录。
 */
export function findActiveAutoWrite(db: SqliteSession, scriptId: ScriptId): StoredAutoWrite | undefined {
  const row = db.get("SELECT * FROM script_auto_writes WHERE script_id=? AND state IN ('running', 'paused')", [scriptId])
  return row ? parseStoredAutoWrite(row) : undefined
}

/**
 * 查询冷启动时需要核对的所有仍标为 `running` 的连写记录。
 * @param db - SQLite 会话。
 * @returns 未删除作品上处于 `running` 的连写标识列表。
 */
export function runningAutoWriteIds(db: SqliteSession): AutoWriteId[] {
  return db.all(`SELECT a.id FROM script_auto_writes a JOIN scripts s ON s.id=a.script_id
    WHERE s.deleted_at IS NULL AND a.state='running'`).map(row => autoWriteIdSchema.parse(row.id))
}

/**
 * 在事务内写入新的 `running` 连写记录。
 * @param db - 已持有写锁的 SQLite 事务。
 * @param entry - 连写初始属性。
 * @returns 写入后的记录。
 */
export function insertAutoWrite(
  db: SqliteSession,
  entry: {
    readonly id: AutoWriteId
    readonly scriptId: ScriptId
    readonly requestId: RequestId
    readonly quoteId: QuoteId
    readonly stageId: StageId
    readonly fromEpisode: number
    readonly toEpisode: number
    readonly position: Position
    readonly completedSteps: number
    readonly totalSteps: number
    readonly progressKeys: readonly string[]
    readonly writtenEpisodeKeys: readonly number[]
    readonly origin: TaskInitiator
    readonly currentRunId: RunId | null
    readonly now: number
  },
): StoredAutoWrite {
  db.run(`INSERT INTO script_auto_writes (
    id, created_at, updated_at, script_id, request_id, request_hash, stage_id,
    from_episode, to_episode, state, position_json, completed_steps, total_steps,
    progress_keys_json, written_keys_json, origin_json, current_run_id, pause_reason, missing_json, error_code, chain_error_code
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)`, [
    entry.id,
    entry.now,
    entry.now,
    entry.scriptId,
    entry.requestId,
    entry.quoteId,
    entry.stageId,
    entry.fromEpisode,
    entry.toEpisode,
    JSON.stringify(positionSchema.parse(entry.position)),
    entry.completedSteps,
    entry.totalSteps,
    JSON.stringify(entry.progressKeys),
    JSON.stringify(writtenKeysSchema.parse(entry.writtenEpisodeKeys)),
    JSON.stringify(TaskInitiatorSchema.parse(entry.origin)),
    entry.currentRunId,
  ])
  const inserted = findAutoWriteById(db, entry.id)
  if (!inserted) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  return inserted
}

/** 更新 `script_auto_writes` 记录时的可变字段。 */
export interface AutoWritePatch {
  readonly fromStates?: readonly StoredAutoWrite['state'][]
  readonly state?: StoredAutoWrite['state']
  readonly fromEpisode?: number
  readonly toEpisode?: number
  readonly position?: Position
  readonly completedSteps?: number
  readonly totalSteps?: number
  readonly writtenEpisodeKeys?: readonly number[]
  readonly currentRunId?: RunId | null
  readonly pauseReason?: AutoWritePauseReason | null
  readonly missing?: Position | null
  readonly errorCode?: PlaybookErrorCode | null
  readonly chainErrorCode?: ChainErrorCode | null
  readonly now: number
}

/**
 * 在事务内按预期状态更新连写记录。
 * @param db - 已持有写锁的 SQLite 事务。
 * @param id - 连写标识。
 * @param patch - 待更新列。
 * @returns 更新后的连写记录。
 */
export function updateAutoWrite(db: SqliteSession, id: AutoWriteId, patch: AutoWritePatch): StoredAutoWrite {
  const sets = ['updated_at=?']
  const params: (string | number | null)[] = [patch.now]
  if (patch.state !== undefined) {
    sets.push('state=?')
    params.push(patch.state)
  }
  if (patch.fromEpisode !== undefined) {
    sets.push('from_episode=?')
    params.push(patch.fromEpisode)
  }
  if (patch.toEpisode !== undefined) {
    sets.push('to_episode=?')
    params.push(patch.toEpisode)
  }
  if (patch.position !== undefined) {
    sets.push('position_json=?')
    params.push(JSON.stringify(positionSchema.parse(patch.position)))
  }
  if (patch.completedSteps !== undefined) {
    sets.push('completed_steps=?')
    params.push(patch.completedSteps)
  }
  if (patch.totalSteps !== undefined) {
    sets.push('total_steps=?')
    params.push(patch.totalSteps)
  }
  if (patch.writtenEpisodeKeys !== undefined) {
    sets.push('written_keys_json=?')
    params.push(JSON.stringify(writtenKeysSchema.parse(patch.writtenEpisodeKeys)))
  }
  if (patch.currentRunId !== undefined) {
    sets.push('current_run_id=?')
    params.push(patch.currentRunId)
  }
  if (patch.pauseReason !== undefined) {
    sets.push('pause_reason=?')
    params.push(patch.pauseReason)
  }
  if (patch.missing !== undefined) {
    sets.push('missing_json=?')
    params.push(patch.missing === null ? null : JSON.stringify(positionSchema.parse(patch.missing)))
  }
  if (patch.errorCode !== undefined) {
    sets.push('error_code=?')
    params.push(patch.errorCode)
  }
  if (patch.chainErrorCode !== undefined) {
    sets.push('chain_error_code=?')
    params.push(patch.chainErrorCode)
  }
  const where = ['id=?']
  params.push(id)
  if (patch.fromStates?.length) {
    where.push(`state IN (${patch.fromStates.map(() => '?').join(', ')})`)
    params.push(...patch.fromStates)
  }
  const result = db.run(`UPDATE script_auto_writes SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`, params)
  if (Number(result.changes) !== 1) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  const updated = findAutoWriteById(db, id)
  if (!updated) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  return updated
}
