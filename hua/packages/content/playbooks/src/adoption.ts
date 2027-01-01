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
import { saveCheckpoint } from './stored-checkpoints.ts'
import type { CheckpointId, Material, RunId, StageId, StepId } from './types.ts'

const checkpointId = z.string().regex(UUID_V7_PATTERN).transform(id => brandString<CheckpointId>(id))
const position = z.object({
  stageId: z.string().transform(id => brandString<StageId>(id)),
  stepId: z.string().transform(id => brandString<StepId>(id)),
  episode: z.int().positive().nullable(),
})
const ref = z.object({ documentId: DocumentIdSchema, version: z.int().positive() })
const materials = z.array(z.union([
  ref.extend({ position: z.null() }), ref.extend({ position, checkpointId, upstreamKey: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
]))
const target = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('create'), title: z.string() }),
  z.object({ kind: z.literal('save'), documentId: DocumentIdSchema, expectedVersion: z.int().positive() }),
])

/**
 * @param db - 调用方持有的写事务。
 * @param work - 已授权并核对修订的作品。
 * @param runId - 正在采纳的工作台运行。
 * @param receipt - CHN 返回的同一运行的文档回执。
 * @returns 待事务提交后通知的检查点。
 */
export function saveAdoption(db: SqliteSession, work: ScriptState, runId: RunId, receipt: DocumentReceipt) {
  const run = db.get(`SELECT position_json, inputs_json, target_json FROM script_runs
    WHERE script_id=? AND id=? AND chain_run_id=? AND state='applying'`, [work.id, runId, receipt.runId])
  if (!run) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
  const dest = target.parse(JSON.parse(z.string().parse(run.target_json)))
  if (dest.kind === 'save' && (dest.documentId !== receipt.documentId || dest.expectedVersion + 1 !== receipt.version)) {
    throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId })
  }
  const slot = locate(work.slots, position.parse(JSON.parse(z.string().parse(run.position_json))))
  const inputs: Material[] = materials.parse(JSON.parse(z.string().parse(run.inputs_json)))
  const cp = work.append(slot, receipt, inputs, runId)
  saveCheckpoint(db, work, cp)
  const update = db.run(`UPDATE script_runs SET state='adopted', checkpoint_id=?, updated_at=?, error_code=NULL
    WHERE id=? AND state='applying'`, [cp.id, work.updatedAt, runId])
  if (update.changes !== 1) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
  return cp
}

/**
 * @param db - 当前作品的读取事务。
 * @param work - 从同一事务恢复的作品历史。
 * @param runId - 待确认的工作台运行。
 * @param receipt - CHN 返回的文档回执。
 * @returns 已由同一回执采纳的检查点，或 null 表示运行仍需提交。
 */
export function adoptedCheckpoint(db: SqliteSession, work: ScriptState, runId: RunId, receipt: DocumentReceipt) {
  const row = db.get(`SELECT state, chain_run_id, checkpoint_id FROM script_runs WHERE script_id=? AND id=?`, [work.id, runId])
  if (row?.state !== 'adopted') return null
  if (row.chain_run_id !== receipt.runId || typeof row.checkpoint_id !== 'string') {
    throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
  }
  const checkpoint = work.slots.flatMap(slot => slot.history).find(item => item.id === row.checkpoint_id)
  if (!checkpoint) throw new PlaybookError('HUA_PLY_STORAGE_FAILED', { runId })
  if (checkpoint.documentId !== receipt.documentId || checkpoint.version !== receipt.version) {
    throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
  }
  return checkpoint
}
