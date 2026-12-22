/** 终态只保存诊断和非图候选。用量与错误码由运行列提供，计划从逐镜表重建。 */
import { MediaObjectIdSchema, ShotIdSchema } from '@hua/contracts'
import type { SqliteRow, SqliteSession } from '@hua/db'
import { StyleProfileInputSchema } from '@hua/style-profiles'
import { z } from 'zod'
import { ChainError, HUA_CHAIN_ERROR_CODES } from './errors.ts'
import { readPlan, writePlan } from './plans.ts'
import type { ChainCandidate, ChainCompletion } from './results.ts'
import type { StoredChainRun } from './store.ts'
import { assetType, basis, segment, uuid } from './stored-input.ts'

const asset = {
  type: assetType, name: z.string(), description: z.string().nullable().optional(), voiceMediaId: MediaObjectIdSchema.nullable().optional(),
  variants: z.array(z.strictObject({ stateKey: z.string(), title: z.string(), inheritsFromVariantId: uuid.optional() })).optional(),
}
const items = z.array(z.strictObject({
  itemId: z.string().min(1), evidence: z.string(),
  input: z.union([
    z.strictObject({ ...asset, createOnly: z.literal(true) }),
    z.strictObject({ ...asset, id: uuid, createOnly: z.literal(false).optional() }),
  ]),
})).refine(list => new Set(list.map(item => item.itemId)).size === list.length)
const strings = z.array(z.string())
const document = { content: z.string(), basisRefs: z.array(basis) }
// 候选保留可选字段的缺省状态，保存档案时才补默认值。
const profile = StyleProfileInputSchema.extend({
  referenceNotes: StyleProfileInputSchema.shape.referenceNotes.unwrap().optional(),
}).strict()
const candidateSchema = z.discriminatedUnion('chain', [
  z.strictObject({ chain: z.literal('screenplay'), ...document }),
  z.strictObject({ chain: z.literal('style'), profile, unchanged: z.literal(true).optional() }),
  z.strictObject({ chain: z.literal('assets_extract'), items }),
  z.strictObject({
    chain: z.literal('storyboard'), ...document, shots: z.array(z.strictObject({
      shotId: ShotIdSchema, body: z.string(), durationSeconds: z.number().positive(), predecessor: ShotIdSchema.optional(),
    })),
  }),
  z.strictObject({ chain: z.literal('shots_compile') }),
  z.strictObject({
    chain: z.literal('review'), shots: z.array(z.strictObject({
      shotId: ShotIdSchema, evidence: z.string(), deviations: strings, suggestions: strings, unknowns: strings,
    })),
  }),
  z.strictObject({
    chain: z.literal('watch'), observations: z.array(segment.extend({
      observation: z.string(), matches: strings, differences: strings, unknowns: strings,
    })),
  }),
])
const outcomeSchema = z.strictObject({
  diagnostics: z.array(z.strictObject({ code: z.string(), message: z.string(), shotId: ShotIdSchema.optional() })),
  candidate: candidateSchema.optional(),
})

/** 调用方持有写事务，迟到的执行结果不覆盖终态。 */
export function settleRun(db: SqliteSession, entry: StoredChainRun, result: ChainCompletion, compilerVersion?: string): void {
  if (entry.run.status !== 'running') return
  const { status, diagnostics, usage } = result
  const candidate = result.status === 'succeeded' ? result.candidate : undefined
  const outcome = { diagnostics, candidate: candidate?.chain === 'shots_compile' ? { chain: candidate.chain } : candidate }
  if ((candidate && candidate.chain !== entry.run.chain)
    || (candidate?.chain === 'style' && candidate.unchanged && entry.request.chain === 'style' && !entry.request.intent.current)
    || !outcomeSchema.safeParse(outcome).success) {
    throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
  }
  const storedUsage = status !== 'succeeded' && entry.pending ? { ...usage, pending: entry.pending } : usage
  const now = Date.now()
  const { changes } = db.run(`UPDATE chain_runs SET state=?, seq=seq+1, updated_at=?, usage_json=?,
    outcome_json=?, error_code=?, completed=? WHERE id=? AND state='running'`, [
    status, now, JSON.stringify(storedUsage), JSON.stringify(outcome), 'errorCode' in result ? result.errorCode : null,
    candidate ? entry.run.progress.total : entry.run.progress.completed, entry.run.id,
  ])
  if (changes && candidate?.chain === 'shots_compile') {
    writePlan(db, entry.run.id, entry.request, candidate.graph, compilerVersion, now)
  }
}

/** 只有成功运行能返回与请求同类的候选。 */
export function readCompletion(db: SqliteSession, entry: StoredChainRun, row: SqliteRow): ChainCompletion | undefined {
  const { run: { status, id }, request, usage } = entry
  if (status === 'running') return
  const parsed = outcomeSchema.parse(JSON.parse(z.string().parse(row.outcome_json)))
  const { candidate } = parsed
  const diagnostics = parsed.diagnostics as ChainCompletion['diagnostics']
  if (status === 'succeeded') {
    if (candidate?.chain !== request.chain) throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    if (candidate.chain === 'style' && candidate.unchanged && request.chain === 'style' && !request.intent.current) {
      throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    }
    const value: ChainCandidate = request.chain === 'shots_compile'
      ? { chain: request.chain, graph: readPlan(db, id, request.intent) }
      : candidate as ChainCandidate
    return { status, usage, diagnostics, candidate: value }
  }
  if (candidate) throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
  if (status === 'cancelled') return { status, usage, diagnostics }
  return { status, usage, diagnostics, errorCode: z.enum(HUA_CHAIN_ERROR_CODES).parse(row.error_code) }
}
