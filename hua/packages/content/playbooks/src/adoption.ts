/** 工作台从 SQLite 恢复稿件历史，并原子记录 CHN 已写入的文档回执。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { DocumentReceipt } from '@hua/chains'
import { DocumentIdSchema } from '@hua/contracts'
import type { SqliteSession } from '@hua/db'
import { UUID_V7_PATTERN } from '@hua/ids'
import { z } from 'zod'
import { PlaybookError } from './errors.ts'
import { locate } from './positions.ts'
import type { ScriptState } from './script.ts'
import type { CheckpointId, RunId, StageId, StepId } from './types.ts'

const checkpointId = z.string().regex(UUID_V7_PATTERN).transform(id => brandString<CheckpointId>(id))
const position = z.object({
  stageId: z.string().transform(id => brandString<StageId>(id)),
  stepId: z.string().transform(id => brandString<StepId>(id)),
  episode: z.int().positive().nullable(),
})
const ref = z.object({ documentId: DocumentIdSchema, version: z.int().positive() })
const materials = z.array(z.union([
  ref.extend({ position: z.null() }), ref.extend({ position, checkpointId, sourceSeq: z.int().positive() }),
]))
const target = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('create'), title: z.string() }),
  z.object({ kind: z.literal('save'), documentId: DocumentIdSchema, expectedVersion: z.int().positive() }),
])

/**
 * @param db - 读取作品修订的同一会话。
 * @param work - 尚未填入位置历史的作品。
 */
export function loadHistory(db: SqliteSession, work: ScriptState): void {
  const rows = db.all(`SELECT c.*, r.id AS run_id FROM script_checkpoints c
    LEFT JOIN script_runs r ON r.script_id=c.script_id AND r.checkpoint_id=c.id
    WHERE c.script_id=? AND c.deleted_at IS NULL ORDER BY c.seq`, [work.id])
  const sequences = new Map(rows.map(row => [checkpointId.parse(row.id), z.int().positive().parse(row.seq)]))
  for (const row of rows) {
    const slot = locate(work.slots, position.parse({
      stageId: row.stage_id, stepId: row.step_id, episode: row.episode_no === 0 ? null : row.episode_no,
    }))
    const inputs = materials.parse(JSON.parse(z.string().parse(row.inputs_json))).map(input => {
      if (input.position === null) return input
      const { sourceSeq, ...material } = input
      if (sequences.get(input.checkpointId) !== sourceSeq) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
      return material
    })
    slot.history.push({
      id: checkpointId.parse(row.id), parentId: checkpointId.nullable().parse(row.parent_id),
      position: slot.position, seq: z.int().positive().parse(row.seq),
      documentId: DocumentIdSchema.parse(row.document_id), version: z.int().positive().parse(row.version),
      inputs,
      ...(row.author === 'person' ? { kind: 'amend' } as const : {
        kind: 'adopt' as const,
        ...(row.run_id === null ? {} : { runId: brandString<RunId>(z.string().regex(UUID_V7_PATTERN).parse(row.run_id)) }),
      }),
    })
  }
}

/**
 * @param db - 调用方持有的写事务。
 * @param work - 已授权并核对修订的作品。
 * @param runId - 正在采纳的工作台运行。
 * @param receipt - CHN 返回的同一运行的文档回执。
 * @param author - Host 解析出的采纳人。
 * @returns 待事务提交后通知的检查点。
 */
export function saveAdoption(db: SqliteSession, work: ScriptState, runId: RunId, receipt: DocumentReceipt, author: string) {
  const run = db.get(`SELECT position_json, inputs_json, target_json FROM script_runs
    WHERE script_id=? AND id=? AND chain_run_id=? AND state='applying'`, [work.id, runId, receipt.runId])
  if (!run) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
  const dest = target.parse(JSON.parse(z.string().parse(run.target_json)))
  if (dest.kind === 'save' && (dest.documentId !== receipt.documentId || dest.expectedVersion + 1 !== receipt.version)) {
    throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId })
  }
  const slot = locate(work.slots, position.parse(JSON.parse(z.string().parse(run.position_json))))
  const inputs = materials.parse(JSON.parse(z.string().parse(run.inputs_json)))
  const cp = work.append(slot, receipt, inputs, runId)
  db.writeSyncable('script_checkpoints', {
    id: cp.id, script_id: work.id, stage_id: cp.position.stageId, step_id: cp.position.stepId,
    episode_no: cp.position.episode ?? 0, seq: cp.seq, parent_id: cp.parentId,
    document_id: cp.documentId, version: cp.version, inputs_json: JSON.stringify(inputs), author,
  })
  db.writeSyncable('scripts', { id: work.id, revision: work.revision })
  const update = db.run(`UPDATE script_runs SET state='adopted', checkpoint_id=?, updated_at=?, error_code=NULL
    WHERE id=? AND state='applying'`, [cp.id, work.updatedAt, runId])
  if (update.changes !== 1) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
  return cp
}
