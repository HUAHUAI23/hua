/** 读写本机 script_runs 表，确保同作品同请求 ID 幂等且至多存在一个活动运行。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ChainSettledEvent, ChainErrorCode, ChainRun, ChainRunId, DocumentTarget } from '@hua/chains'
import { DocumentIdSchema, TaskInitiatorSchema, type TaskInitiator } from '@hua/contracts'
import type { HuaDb, SqliteRow, SqliteSession } from '@hua/db'
import type { CostEstimate } from '@hua/generation'
import { UUID_V7_PATTERN } from '@hua/ids'
import { z } from 'zod'
import { reviewedSchema } from './stored-checkpoints.ts'
import type { AdoptedRevision, CandidateNotes } from './author-edits.ts'
import { HUA_PLY_ERROR_CODES, PlaybookError, type PlaybookErrorCode } from './errors.ts'
import type {
  CheckpointId, Material, Position, Quote, QuoteId, RequestId, RunId, RunState, RunView, ScriptId, StageId, Step, StepId,
} from './types.ts'

const uuid = z.string().regex(UUID_V7_PATTERN)
const runIdSchema = uuid.transform(id => brandString<RunId>(id))
const scriptIdSchema = uuid.transform(id => brandString<ScriptId>(id))
const chainRunIdSchema = uuid.transform(id => brandString<ChainRunId>(id))
const checkpointIdSchema = uuid.transform(id => brandString<CheckpointId>(id))
const stageIdSchema = z.string().min(1).transform(id => brandString<StageId>(id))
const stepIdSchema = z.string().min(1).transform(id => brandString<StepId>(id))
const requestIdSchema = z.string().refine(value => value.trim().length > 0).transform(id => brandString<RequestId>(id))
const quoteIdSchema = z.string().min(1).transform(id => brandString<QuoteId>(id))
const positive = z.int().positive()
const positionSchema = z.strictObject({ stageId: stageIdSchema, stepId: stepIdSchema, episode: positive.nullable() })
const runPositionSchema = positionSchema.extend({ episodeKey: positive.nullable() })
const basisSchema = z.strictObject({ documentId: DocumentIdSchema, version: positive })
/** 派发时锁定的依据，采纳回执时仍从原运行读取。 */
export const materialsSchema = z.array(z.union([
  basisSchema.extend({ position: z.null() }),
  basisSchema.extend({
    position: positionSchema, checkpointId: checkpointIdSchema, pendingVersion: positive.optional(),
    upstreamKey: z.string().regex(/^[a-f0-9]{64}$/).optional(), reviewed: reviewedSchema.optional(),
  }),
]))
const targetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), title: z.string() }),
  z.strictObject({ kind: z.literal('save'), documentId: DocumentIdSchema, expectedVersion: positive }),
])
const stateSchema = z.enum([
  'queued', 'running', 'awaiting_checkpoint', 'applying', 'unknown',
  'adopted', 'rejected', 'failed', 'cancelled', 'interrupted',
])
const errorCodeSchema = z.enum(HUA_PLY_ERROR_CODES)

/**
 * 只在工作台冷启动核对后读取，未关联到链的占位不产生完成消息。
 * @param database - 工作台本机数据库。
 * @returns 未确认投递的助手写作运行与原会话。
 */
export function pendingWritingNotices(database: HuaDb) {
  return database.read(db => db.all(`SELECT r.id, r.script_id, r.pending_agent_session, r.chain_run_id, r.state
    FROM script_runs r JOIN scripts s ON s.id=r.script_id
    WHERE r.pending_agent_session IS NOT NULL AND r.chain_run_id IS NOT NULL AND s.deleted_at IS NULL AND s.archived=0
      AND r.state NOT IN ('queued','running')`).map(row => ({
    id: runIdSchema.parse(row.id),
    scriptId: scriptIdSchema.parse(row.script_id),
    sessionId: SessionId(z.string().min(1).parse(row.pending_agent_session)),
    chainRunId: chainRunIdSchema.parse(row.chain_run_id),
    state: row.state === 'applying' ? 'unknown' as const : stateSchema.parse(row.state),
  })))
}

/**
 * @param database - 工作台本机数据库。
 * @param id - 已由 Job 或恢复消息投递的运行。
 * @param session - 发起写作的会话。
 */
export function acknowledgeWritingNotice(database: HuaDb, id: RunId, session: SessionId): void {
  database.transaction(db => {
    db.run('UPDATE script_runs SET pending_agent_session=NULL WHERE id=? AND pending_agent_session=?', [id, session])
  })
}

/**
 * @param db - 读取作品的同一事务。
 * @param scriptId - 已授权作品。
 * @returns 当前批次的剩余检查点。只有对该批次生效候选的最终决定才移除队首。
 */
export function pendingSync(db: SqliteSession, scriptId: ScriptId) {
  const row = db.get('SELECT state, archived_candidate, candidate_json FROM script_runs WHERE script_id=? AND sync_current=1', [scriptId])
  if (!row) return []
  const ids = parseCandidate(z.string().parse(row.candidate_json)).notes?.syncDrafts ?? []
  return row.state === 'adopted' || (row.state === 'rejected' && !row.archived_candidate) ? ids.slice(1) : ids
}

// 取回旧候选不会改变插入顺序。随入队或恢复在同一事务内切换批次，最终决定仍读取这条运行。
function selectSyncRun(db: SqliteSession, run: StoredScriptRun): void {
  if (!run.notes?.syncDrafts) return
  db.run('UPDATE script_runs SET sync_current=0 WHERE script_id=? AND sync_current=1', [run.scriptId])
  db.run('UPDATE script_runs SET sync_current=1 WHERE id=?', [run.id])
}

const candidateSchema = z.strictObject({
  review: z.strictObject({ accepted: z.array(positive).nonempty(), digest: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  syncDrafts: z.array(checkpointIdSchema).nonempty().optional(),
  referenceKey: z.string().regex(/^[a-f0-9]{64}$/).optional(), fromScratch: z.boolean().optional(),
  runId: runIdSchema.nullable(), text: z.string().optional(), previousRequests: z.array(z.string()), authorEdits: z.array(z.string()),
})

function parseCandidate(value: string | null) {
  if (value === null) return { restoreRunId: null, notes: undefined }
  const { runId, text: _text, ...notes } = candidateSchema.parse(JSON.parse(value))
  return { restoreRunId: runId, notes }
}

const rowSchema = z.strictObject({
  id: runIdSchema,
  created_at: z.int(),
  updated_at: z.int(),
  script_id: scriptIdSchema,
  request_id: requestIdSchema,
  request_hash: quoteIdSchema,
  author_request_hash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  author_request: z.string().nullable(),
  candidate_json: z.string().nullable(),
  archived_candidate: z.literal([0, 1]),
  sync_current: z.literal([0, 1]),
  partial_text: z.string().nullable(),
  pending_agent_session: z.string().min(1).nullable(),
  auto_origin_json: z.string().nullable(),
  expected_revision: z.int().positive(),
  position_json: z.string(),
  inputs_json: z.string(),
  target_json: z.string(),
  state: stateSchema,
  dispatch_started: z.literal([0, 1]),
  chain_run_id: chainRunIdSchema.nullable(),
  checkpoint_id: checkpointIdSchema.nullable(),
  error_code: errorCodeSchema.nullable(),
})

const unfinishedSchema = z.object({
  candidate_json: z.string().nullable(),
  id: runIdSchema, updated_at: z.int(), partial_text: z.string().nullable(), chain_run_id: chainRunIdSchema.nullable(),
  state: z.enum(['failed', 'cancelled', 'interrupted', 'unknown']),
})

/** 本机 script_runs 表中已解码的单步运行记录。 */
export interface StoredScriptRun {
  readonly id: RunId
  readonly scriptId: ScriptId
  readonly requestId: RequestId
  readonly quoteId: QuoteId
  readonly authorRequest: string | null
  readonly restoreRunId: RunId | null
  readonly notes: CandidateNotes | undefined
  readonly archivedCandidate: boolean
  /** 没有写完时已写出的正文。 */
  readonly partialText: string | null
  readonly authorRequestHash: string | null
  readonly autoOrigin: TaskInitiator | null
  readonly expectedRevision: number
  readonly position: Position
  readonly episodeKey: number | null
  readonly materials: readonly Material[]
  readonly target: DocumentTarget
  readonly state: RunState
  readonly dispatchStarted: boolean
  readonly chainRunId: ChainRunId | null
  readonly checkpointId: CheckpointId | null
  readonly errorCode: PlaybookErrorCode | null
  readonly createdAt: number
  readonly updatedAt: number
}

/** 仅在本进程内存保留的运行期补充信息，重启后可经 CHN 对账恢复。 */
export interface RunRuntimeMeta {
  readonly step?: Step
  readonly jobId?: ChainRun['jobId']
  readonly usage?: CostEstimate
  readonly reason?: RunView['reason']
  readonly chainErrorCode?: ChainErrorCode
}

/**
 * 解析并校验单条 `script_runs` 记录。
 * @param raw - 数据库原始行。
 * @returns 类型安全且已恢复品牌类型的运行记录。
 */
export function parseStoredRun(raw: SqliteRow): StoredScriptRun {
  const row = rowSchema.parse(raw)
  const { episodeKey, ...position } = runPositionSchema.parse(JSON.parse(row.position_json))
  const materials = materialsSchema.parse(JSON.parse(row.inputs_json))
  const target = targetSchema.parse(JSON.parse(row.target_json))
  return {
    id: row.id,
    scriptId: row.script_id,
    requestId: row.request_id,
    quoteId: row.request_hash,
    authorRequest: row.author_request,
    ...parseCandidate(row.candidate_json),
    archivedCandidate: row.archived_candidate === 1,
    partialText: row.partial_text,
    authorRequestHash: row.author_request_hash,
    autoOrigin: row.auto_origin_json === null ? null : TaskInitiatorSchema.parse(JSON.parse(row.auto_origin_json)),
    expectedRevision: row.expected_revision,
    position, episodeKey,
    materials,
    target,
    state: row.state,
    dispatchStarted: row.dispatch_started === 1,
    chainRunId: row.chain_run_id,
    checkpointId: row.checkpoint_id,
    errorCode: row.error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/**
 * 将持久记录与可选进程内元数据组装为对外 `RunView`。
 * @param stored - 已落库的运行记录。
 * @param meta - 可选的进程内补充字段。
 * @returns 独立克隆的 `RunView`。
 */
export function toRunView(stored: StoredScriptRun, meta?: RunRuntimeMeta): RunView {
  return structuredClone({
    id: stored.id,
    scriptId: stored.scriptId,
    position: stored.position,
    requestId: stored.requestId,
    quoteId: stored.quoteId,
    state: stored.state,
    ...(stored.chainRunId ? { chainRunId: stored.chainRunId } : {}),
    ...(meta?.jobId !== undefined ? { jobId: meta.jobId } : {}),
    ...(meta?.usage ? { usage: meta.usage } : {}),
    ...(stored.errorCode ? { errorCode: stored.errorCode } : {}),
    ...(meta?.reason && { reason: meta.reason }),
    ...(meta?.chainErrorCode ? { chainErrorCode: meta.chainErrorCode } : {}),
  })
}

/**
 * 按运行标识查询单条 `script_runs` 记录。
 * @param db - 当前 SQLite 会话。
 * @param runId - 工作台运行标识。
 * @returns 已解码的运行记录；不存在时返回 undefined。
 */
export function findRunById(db: SqliteSession, runId: RunId): StoredScriptRun | undefined {
  const row = db.get('SELECT * FROM script_runs WHERE id=?', [runId])
  return row ? parseStoredRun(row) : undefined
}

/**
 * 按作品与请求标识查询已登记的幂等运行记录。
 * @param db - 当前 SQLite 会话。
 * @param scriptId - 作品标识。
 * @param requestId - 调用方分配的请求标识。
 * @returns 已解码的运行记录；不存在时返回 undefined。
 */
export function findRunByRequest(db: SqliteSession, scriptId: ScriptId, requestId: RequestId): StoredScriptRun | undefined {
  const row = db.get('SELECT * FROM script_runs WHERE script_id=? AND request_id=?', [scriptId, requestId])
  return row ? parseStoredRun(row) : undefined
}

/**
 * 读取已采纳运行的要求和手改，供同一位置再次写作时提供给模型。
 * @param db - 当前 SQLite 会话。
 * @param scriptId - 作品标识。
 * @returns 按检查点索引的修改记录，兼容只保存本轮要求的旧运行。
 */
export function adoptedRevisions(db: SqliteSession, scriptId: ScriptId): Map<CheckpointId, AdoptedRevision> {
  return new Map(db.all(`SELECT checkpoint_id, author_request, candidate_json FROM script_runs
    WHERE script_id=? AND state='adopted' AND checkpoint_id IS NOT NULL`, [scriptId])
    .map(row => [checkpointIdSchema.parse(row.checkpoint_id), {
      request: z.string().nullable().parse(row.author_request),
      notes: parseCandidate(z.string().nullable().parse(row.candidate_json)).notes,
    }]))
}

/**
 * 查询作品当前处于活动状态的运行记录。
 * @param db - 当前 SQLite 会话。
 * @param scriptId - 作品标识。
 * @returns 活动运行记录；无活动运行时返回 undefined。
 */
export function findActiveRun(db: SqliteSession, scriptId: ScriptId): StoredScriptRun | undefined {
  const row = db.get(`SELECT * FROM script_runs WHERE script_id=?
    AND state IN ('queued', 'running', 'awaiting_checkpoint', 'applying', 'unknown')`, [scriptId])
  return row ? parseStoredRun(row) : undefined
}

/**
 * @param db - Host 的读取会话。
 * @param event - 有通知时仅查询同域对应的链及尚未登记链 ID 的运行。
 * @returns 需要逐条授权、核对的工作台运行标识。
 */
export function recoveryIds(db: SqliteSession, event?: Pick<ChainSettledEvent, 'scope' | 'runId'>): RunId[] {
  const filter = event ? 'AND s.scope_kind=? AND s.scope_id=? AND (r.chain_run_id=? OR r.chain_run_id IS NULL)' : ''
  return db.all(`SELECT r.id FROM script_runs r JOIN scripts s ON s.id=r.script_id
    WHERE s.deleted_at IS NULL AND r.state IN ('queued','running','awaiting_checkpoint','applying','unknown') ${filter}`,
  event ? [event.scope.kind, event.scope.id, event.runId] : []).map(row => runIdSchema.parse(row.id))
}

/**
 * 在事务内以 `queued` 状态登记一条新运行记录，锁定输入材料、目标和请求摘要。
 * @param db - 已持有写锁的 SQLite 事务会话。
 * @param entry - 待落库的新运行标识、作品、请求键、冻结报价与时间戳。
 * @returns 刚写入并经读取核验的运行记录。
 */
export function insertQueuedRun(
  db: SqliteSession,
  entry: {
    readonly id: RunId
    readonly scriptId: ScriptId
    readonly requestId: RequestId
    readonly notes: CandidateNotes | undefined
    readonly quote: Quote
    readonly episodeKey: number | null
    readonly opening: string | null
    readonly authorRequest: string | null
    readonly authorRequestHash: string | null
    readonly autoOrigin: TaskInitiator | null
    readonly expectedRevision: number
    readonly now: number
  },
): StoredScriptRun {
  const { id, scriptId, requestId, quote, expectedRevision, now } = entry
  const positionJson = JSON.stringify({
    stageId: quote.step.stageId,
    stepId: quote.step.stepId,
    episode: quote.step.episode, episodeKey: entry.episodeKey,
  })
  const candidate = entry.notes && {
    ...entry.notes, runId: quote.step.candidate?.runId ?? null,
    ...(quote.step.authorRequest?.trim() && { text: quote.step.candidate?.text }),
  }
  const inputsJson = JSON.stringify(materialsSchema.parse(quote.materials))
  const targetJson = JSON.stringify(targetSchema.parse(quote.target))
  db.run(`INSERT INTO script_runs (
    id, created_at, updated_at, script_id, request_id, request_hash, expected_revision,
    position_json, inputs_json, target_json, author_request_hash, author_request, auto_origin_json, candidate_json, partial_text, state, dispatch_started
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0)`, [
    id, now, now, scriptId, requestId, quote.requestDigest, expectedRevision,
    positionJson, inputsJson, targetJson, entry.authorRequestHash, entry.authorRequest, entry.autoOrigin && JSON.stringify(entry.autoOrigin),
    candidate ? JSON.stringify(candidate) : null, entry.opening,
  ])
  const inserted = findRunById(db, id)
  if (!inserted) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  selectSyncRun(db, inserted)
  return inserted
}

/** 更新 `script_runs` 状态及可选回执字段时的参数。 */
export interface RunStatePatch {
  readonly review?: CandidateNotes['review']
  readonly pendingAgentSession?: SessionId
  readonly archivedCandidate?: boolean
  readonly partialText?: string | null
  readonly fromStates?: readonly RunState[]
  readonly state: RunState
  readonly chainRunId?: ChainRunId | null
  readonly checkpointId?: CheckpointId | null
  readonly errorCode?: PlaybookErrorCode | null
  readonly now: number
}

/**
 * 按预期前置状态更新单步运行状态，防止并发覆盖或非法回退。
 * @param db - 已持有写锁的 SQLite 事务会话。
 * @param id - 运行标识。
 * @param patch - 目标状态及需要更新的可选列。
 * @returns 更新后的运行记录。
 */
export function updateRunState(db: SqliteSession, id: RunId, patch: RunStatePatch): StoredScriptRun {
  const sets = ['state=?', 'updated_at=?']
  const params: (string | number | null)[] = [patch.state, patch.now]
  if (patch.review) {
    sets.push("candidate_json=json_set(candidate_json, '$.review', json(?))")
    params.push(JSON.stringify(patch.review))
  } else if (patch.state === 'awaiting_checkpoint') {
    sets.push("candidate_json=json_remove(candidate_json, '$.review')")
  }
  if (patch.pendingAgentSession !== undefined) {
    sets.push('pending_agent_session=?')
    params.push(patch.pendingAgentSession)
  }
  if (patch.archivedCandidate !== undefined) {
    sets.push('archived_candidate=?')
    params.push(Number(patch.archivedCandidate))
  }
  if (patch.partialText !== undefined) {
    sets.push('partial_text=?')
    params.push(patch.partialText)
  }
  if (patch.chainRunId !== undefined) {
    sets.push('chain_run_id=?')
    params.push(patch.chainRunId)
  }
  if (patch.checkpointId !== undefined) {
    sets.push('checkpoint_id=?')
    params.push(patch.checkpointId)
  }
  if (patch.errorCode !== undefined) {
    sets.push('error_code=?')
    params.push(patch.errorCode)
  }
  const where = ['id=?']
  params.push(id)
  if (patch.fromStates?.length) {
    where.push(`state IN (${patch.fromStates.map(() => '?').join(', ')})`)
    params.push(...patch.fromStates)
  }
  if (patch.state === 'interrupted' && !patch.chainRunId) where.push('dispatch_started=0')
  const result = db.run(`UPDATE script_runs SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`, params)
  if (Number(result.changes) !== 1) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  const updated = findRunById(db, id)
  if (!updated) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  if (patch.archivedCandidate === false) selectSyncRun(db, updated)
  return updated
}

/**
 * 写作期间合并保存已写正文，运行已结束时不写入。
 * @param db - 当前写事务。
 * @param id - 运行标识。
 * @param text - 截至此刻的全文。
 */
export function savePartialText(db: SqliteSession, id: RunId, text: string): void {
  db.run("UPDATE script_runs SET partial_text=? WHERE id=? AND state IN ('queued','running')", [text, id])
}

interface RunLocation {
  readonly stageId: StageId
  readonly stepId: StepId
  readonly episodeKey: number | null
}

/**
 * @param keys - 按显示集号排列的永久集键。
 * @param position - 当前显示位置。
 * @returns 用于查找同集运行的永久位置。
 */
export function runLocation(keys: readonly number[], { stageId, stepId, episode }: Position): RunLocation {
  const episodeKey = episode === null ? null : keys[episode - 1]
  if (episodeKey === undefined) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  return { stageId, stepId, episodeKey }
}

/**
 * @param db - 当前读事务。
 * @param scriptId - 已授权的作品。
 * @param position - 当前步骤与永久集键。
 * @returns 该位置最近一次写作停下时保留的运行。之后又写好或采用了稿件时为 undefined。
 */
export function unfinishedRun(db: SqliteSession, scriptId: ScriptId, position: RunLocation) {
  const row = db.get(`SELECT id, state, partial_text, updated_at, chain_run_id, candidate_json FROM script_runs
    WHERE script_id=? AND json_extract(position_json,'$.stageId')=?
    AND json_extract(position_json,'$.stepId')=? AND json_extract(position_json,'$.episodeKey') IS ?
    ORDER BY created_at DESC, id DESC LIMIT 1`, [scriptId, position.stageId, position.stepId, position.episodeKey])
  const found = unfinishedSchema.safeParse(row)
  if (!found.success) return undefined
  const { id: runId, state, partial_text: text, updated_at } = found.data
  // 改写停下后会恢复原候选稿，采用它即不再需要未完成的改写。
  const adopted = db.get(`SELECT 1 FROM script_runs WHERE script_id=? AND state='adopted' AND updated_at>=?
    AND json_extract(position_json,'$.stageId')=? AND json_extract(position_json,'$.stepId')=?
    AND json_extract(position_json,'$.episodeKey') IS ?`, [scriptId, updated_at, position.stageId, position.stepId, position.episodeKey])
  return adopted ? undefined : { runId, state, text, chainRunId: found.data.chain_run_id, referenceKey: parseCandidate(found.data.candidate_json).notes?.referenceKey }
}

/** @param db - 当前读事务。
 * @param scriptId - 已授权的作品。
 * @returns 已完成的链与提交时的底稿，不依赖完成通知是否已收取。
 */
export function writingHistory(db: SqliteSession, scriptId: ScriptId) {
  return db.all(`SELECT r.chain_run_id, r.position_json, r.target_json, prior.chain_run_id AS prior_chain,
      json_extract(r.candidate_json,'$.text') AS edited
    FROM script_runs r LEFT JOIN script_runs prior
      ON prior.id=json_extract(r.candidate_json,'$.runId') AND prior.script_id=r.script_id
    WHERE r.script_id=? AND r.state IN ('awaiting_checkpoint','adopted','rejected') AND r.chain_run_id IS NOT NULL
    ORDER BY r.created_at, r.id`, [scriptId]).map(row => {
    const { stageId, stepId, episodeKey } = runPositionSchema.parse(JSON.parse(z.string().parse(row.position_json)))
    const target = targetSchema.parse(JSON.parse(z.string().parse(row.target_json)))
    const base = row.prior_chain !== null
      ? { chainRunId: chainRunIdSchema.parse(row.prior_chain), ...(row.edited !== null && { text: z.string().parse(row.edited) }) }
      : target.kind === 'save' ? { documentId: target.documentId, version: target.expectedVersion } : undefined
    return { chainRunId: chainRunIdSchema.parse(row.chain_run_id), stageId, stepId, episodeKey, ...(base && { base }) }
  })
}

/** @param db - 当前读事务。
 * @param scriptId - 已授权的作品。
 * @param position - 当前步骤与永久集键。
 * @returns 被替换的候选索引，不读历史正文。
 */
export function candidateVersions(db: SqliteSession, scriptId: ScriptId, position: RunLocation) {
  return db.all(`SELECT id, chain_run_id, expected_revision FROM script_runs
    WHERE script_id=? AND archived_candidate=1 AND json_extract(position_json,'$.stageId')=?
    AND json_extract(position_json,'$.stepId')=? AND json_extract(position_json,'$.episodeKey') IS ?
    ORDER BY created_at DESC, id DESC`, [scriptId, position.stageId, position.stepId, position.episodeKey])
    .map(row => ({ runId: runIdSchema.parse(row.id), chainRunId: chainRunIdSchema.parse(row.chain_run_id), revision: positive.parse(row.expected_revision) }))
}
