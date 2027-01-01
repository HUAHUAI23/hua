/** 从备份表恢复检查点，运行回执只补充本机可用的运行 ID。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { DocumentIdSchema } from '@hua/contracts'
import type { SqliteRow, SqliteSession } from '@hua/db'
import { UUID_V7_PATTERN } from '@hua/ids'
import { z } from 'zod'
import { PlaybookError } from './errors.ts'
import type { Slot } from './positions.ts'
import type { ScriptState } from './script.ts'
import type { Checkpoint, CheckpointId, RunId, StageId, StepId } from './types.ts'

const checkpointId = z.string().regex(UUID_V7_PATTERN).transform(id => brandString<CheckpointId>(id))
const stageId = z.string().transform(id => brandString<StageId>(id))
const stepId = z.string().transform(id => brandString<StepId>(id))
const positive = z.int().positive()
const position = z.strictObject({ stageId, stepId, episode: positive.nullable() })
const ref = z.strictObject({ documentId: DocumentIdSchema, version: positive })
/** 每项对应已核对的间接依据版本，null 表示已删除的集或已移除的资料。 */
export const reviewedSchema = z.array(ref.extend({ version: positive.nullable() })).nonempty()
const inputs = z.array(z.union([
  ref.extend({ position: z.null() }),
  ref.extend({ position, checkpointId, sourceSeq: positive, reviewed: reviewedSchema.optional() }),
]))
// 重新打开的稿件沿用同位置历史检查点的完整依据（包括已删除的集）。
const reopened = z.tuple([z.discriminatedUnion('mode', [
  z.strictObject({ sourceId: checkpointId, mode: z.enum(['continue', 'redo']) }),
  z.strictObject({ sourceId: checkpointId, mode: z.literal('keep'), keptChanges: z.string().regex(/^[a-f0-9]{64}$/) }),
])])
const record = z.strictObject({
  id: checkpointId, stage_id: stageId, step_id: stepId, episode_no: z.int().nonnegative(),
  seq: positive, parent_id: checkpointId.nullable(), document_id: DocumentIdSchema, version: positive,
  inputs_json: z.string(), author: z.enum(['person', 'agent']), run_id: z.string().regex(UUID_V7_PATTERN).nullable(),
})

const fields = Object.keys(record.shape)

function unchanged(row: SqliteRow, raw: SqliteRow): boolean {
  return fields.every(field => row[field] === raw[field])
}

function decode(raw: SqliteRow) {
  const row = record.parse(raw)
  const value: unknown = JSON.parse(row.inputs_json)
  const first: unknown = Array.isArray(value) ? value[0] : undefined
  if (first && typeof first === 'object' && 'sourceId' in first) return { row, reopen: reopened.parse(value)[0] }
  return { row, materials: inputs.parse(value) }
}

type Stored = ReturnType<typeof decode>

/** 每个目录只保留上次加载的记录。逐列比较也能发现未递增作品修订的恢复和回执变动。 */
export class CheckpointReader {
  private previous = new Map<string, Stored>()

  /**
   * @param db - 已授权作品所在的数据库会话。
   * @param work - 仅含方法和分集目录的作品。
   */
  load(db: SqliteSession, work: ScriptState): void {
    // 先取本作回执，避免为每个检查点扫描同一批运行。
    const records = db.all(`WITH adopted AS MATERIALIZED (
      SELECT id, checkpoint_id FROM script_runs WHERE script_id=? AND state='adopted'
    )
    SELECT c.id, c.stage_id, c.step_id, c.episode_no, c.seq, c.parent_id,
      c.document_id, c.version, c.inputs_json, c.author, r.id AS run_id
      FROM script_checkpoints c LEFT JOIN adopted r ON r.checkpoint_id=c.id
      WHERE c.script_id=? AND c.deleted_at IS NULL ORDER BY c.seq`, [work.id, work.id])
    const rows = new Map<string, Stored>()
    for (const raw of records) {
      const cached = typeof raw.id === 'string' && this.previous.get(raw.id)
      const item = cached && unchanged(cached.row, raw) ? cached : decode(raw)
      if (rows.has(item.row.id)) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
      rows.set(item.row.id, item)
    }
    restore(work, rows)
    this.previous = rows
  }
}

function restore(work: ScriptState, rows: ReadonlyMap<string, Stored>): void {
  const slots = new Map<number, Map<StepId, Slot>>()
  for (const slot of work.slots) {
    const key = storageKey(work, slot.position.episode)
    let steps = slots.get(key)
    if (!steps) {
      steps = new Map()
      slots.set(key, steps)
    }
    steps.set(slot.position.stepId, slot)
  }
  for (const { row, materials, reopen } of rows.values()) {
    const slot = slots.get(row.episode_no)?.get(row.step_id)
    const parent = slot?.history.at(-1)
    if (!slot || slot.position.stageId !== row.stage_id || (parent?.id ?? null) !== row.parent_id
      || (parent && (parent.documentId !== row.document_id || parent.seq >= row.seq))) {
      throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
    }
    const source = reopen && slot.history.find(cp => cp.id === reopen.sourceId)
    if (reopen && !source) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
    if (reopen?.mode === 'keep' && (source !== parent || source?.version !== row.version)) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
    const refs = source?.inputs ?? materials?.map((input): Checkpoint['inputs'][number] => {
      if (input.position === null) return input
      const { sourceSeq, ...material } = input
      const seq = rows.get(input.checkpointId)?.row.seq
      if (seq !== undefined && seq !== sourceSeq) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
      if (input.position.episode === null) return material
      const episode = work.episodeKeys.indexOf(input.position.episode) + 1
      if (episode) return { ...material, position: { ...input.position, episode } }
      if (seq !== undefined || input.position.episode > work.lastEpisodeKey) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
      return { ...material, position: null, deletedEpisode: true }
    })
    if (!refs) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
    const run = row.run_id ? { runId: brandString<RunId>(row.run_id) } : {}
    slot.history.push({
      id: row.id, position: slot.position, seq: row.seq, parentId: row.parent_id,
      documentId: row.document_id, version: row.version, inputs: refs,
      ...(reopen?.mode === 'keep' ? { kind: 'amend', keptChanges: reopen.keptChanges } as const
        : reopen ? { kind: 'reopen', ...reopen } as const
        : row.author === 'person' ? { kind: 'amend' } as const : { kind: 'adopt', ...run } as const),
    })
  }
}

function storageKey(work: ScriptState, episode: number | null): number {
  if (episode === null) return 0
  const key = work.episodeKeys[episode - 1]
  if (!key) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  return key
}

/**
 * @param db - 工作台采纳事务。
 * @param work - 已递增业务修订的作品。
 * @param cp - 刚追加的检查点。
 */
export function saveCheckpoint(db: SqliteSession, work: ScriptState, cp: Checkpoint): void {
  const sequences = new Map<CheckpointId, number>()
  if (cp.inputs.some(input => input.position !== null)) {
    for (const slot of work.slots) for (const item of slot.history) sequences.set(item.id, item.seq)
  }
  const materials = cp.inputs.map(input => input.position === null ? input
    : { ...input, position: { ...input.position, episode: storageKey(work, input.position.episode) || null }, sourceSeq: sequences.get(input.checkpointId) })
  db.writeSyncable('script_checkpoints', {
    id: cp.id, script_id: work.id, stage_id: cp.position.stageId, step_id: cp.position.stepId,
    episode_no: storageKey(work, cp.position.episode), seq: cp.seq, parent_id: cp.parentId,
    document_id: cp.documentId, version: cp.version, inputs_json: JSON.stringify(cp.kind === 'reopen'
      ? reopened.parse([{ sourceId: cp.sourceId, mode: cp.mode }]) : cp.kind === 'amend' && cp.keptChanges
        ? reopened.parse([{ sourceId: cp.parentId, mode: 'keep', keptChanges: cp.keptChanges }]) : inputs.parse(materials)),
    author: cp.kind === 'adopt' ? 'agent' : 'person',
  })
  db.writeSyncable('scripts', { id: work.id, revision: work.revision, characters_json: JSON.stringify(work.cast) })
}
