/** 从备份表恢复检查点，运行回执只补充本机可用的运行 ID。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { DocumentIdSchema } from '@hua/contracts'
import type { SqliteSession } from '@hua/db'
import { UUID_V7_PATTERN } from '@hua/ids'
import { z } from 'zod'
import { PlaybookError } from './errors.ts'
import type { ScriptState } from './script.ts'
import type { Checkpoint, CheckpointId, Material, RunId, StageId, StepId } from './types.ts'

const checkpointId = z.string().regex(UUID_V7_PATTERN).transform(id => brandString<CheckpointId>(id))
const stageId = z.string().transform(id => brandString<StageId>(id))
const stepId = z.string().transform(id => brandString<StepId>(id))
const positive = z.int().positive()
const position = z.strictObject({ stageId, stepId, episode: positive.nullable() })
const ref = z.strictObject({ documentId: DocumentIdSchema, version: positive })
const inputs = z.array(z.union([
  ref.extend({ position: z.null() }),
  ref.extend({ position, checkpointId, sourceSeq: positive }),
]))
const record = z.strictObject({
  id: checkpointId, stage_id: stageId, step_id: stepId, episode_no: z.int().nonnegative(),
  seq: positive, parent_id: checkpointId.nullable(), document_id: DocumentIdSchema, version: positive,
  inputs_json: z.string(), author: z.enum(['person', 'agent']), run_id: z.string().regex(UUID_V7_PATTERN).nullable(),
})

/**
 * @param db - 已授权作品所在的数据库会话。
 * @param work - 仅含方法和分集目录的作品。
 */
export function loadCheckpoints(db: SqliteSession, work: ScriptState): void {
  const rows = db.all(`SELECT c.id, c.stage_id, c.step_id, c.episode_no, c.seq, c.parent_id,
    c.document_id, c.version, c.inputs_json, c.author, r.id AS run_id
    FROM script_checkpoints c LEFT JOIN script_runs r ON r.script_id=c.script_id AND r.checkpoint_id=c.id AND r.state='adopted'
    WHERE c.script_id=? AND c.deleted_at IS NULL ORDER BY c.seq`, [work.id]).map(row => record.parse(row))
  const sequences = new Map(rows.map(row => [row.id, row.seq]))
  const slots = new Map(work.slots.map(slot => [JSON.stringify([slot.position.stepId, slot.position.episode]), slot]))
  for (const row of rows) {
    const slot = slots.get(JSON.stringify([row.step_id, row.episode_no || null]))
    const parent = slot?.history.at(-1)
    if (!slot || slot.position.stageId !== row.stage_id || (parent?.id ?? null) !== row.parent_id
      || (parent && (parent.documentId !== row.document_id || parent.seq >= row.seq))) {
      throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
    }
    const materials = inputs.parse(JSON.parse(row.inputs_json)).map((input): Material => {
      if (input.position === null) return input
      const { sourceSeq, ...material } = input
      const seq = sequences.get(input.checkpointId)
      if (seq !== undefined && seq !== sourceSeq) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
      return material
    })
    const run = row.run_id ? { runId: brandString<RunId>(row.run_id) } : {}
    slot.history.push({
      id: row.id, position: slot.position, seq: row.seq, parentId: row.parent_id,
      documentId: row.document_id, version: row.version, inputs: materials,
      ...(row.author === 'person' ? { kind: 'amend' } as const : { kind: 'adopt', ...run } as const),
    })
  }
}

/**
 * @param db - 工作台采纳事务。
 * @param work - 已递增业务修订的作品。
 * @param cp - 刚追加的检查点。
 */
export function saveCheckpoint(db: SqliteSession, work: ScriptState, cp: Checkpoint): void {
  const sequences = new Map(work.slots.flatMap(slot => slot.history.map(item => [item.id, item.seq] as const)))
  const materials = cp.inputs.map(input => input.position === null ? input
    : { ...input, sourceSeq: sequences.get(input.checkpointId) })
  db.writeSyncable('script_checkpoints', {
    id: cp.id, script_id: work.id, stage_id: cp.position.stageId, step_id: cp.position.stepId,
    episode_no: cp.position.episode ?? 0, seq: cp.seq, parent_id: cp.parentId,
    document_id: cp.documentId, version: cp.version, inputs_json: JSON.stringify(inputs.parse(materials)),
    author: cp.kind === 'amend' ? 'person' : 'agent',
  })
  db.writeSyncable('scripts', { id: work.id, revision: work.revision })
}
