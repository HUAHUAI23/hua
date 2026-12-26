/** Historical projections emitted by tool-chains. Only the matching tool owns a schema. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChainRunId } from '@hua/chains/types'
import { DocumentIdSchema, InsertPlanResultSchema } from '@hua/contracts'
import { isUuidV7 } from '@hua/ids'
import { z } from 'zod'

const text = z.string().trim().min(1)
const count = z.number().int().nonnegative()
const cost = z.object({ amount: z.number().nonnegative(), currency: text })
const chain = z.enum(['screenplay', 'style', 'assets_extract', 'storyboard', 'shots_compile', 'review', 'watch'])
const runId = text.refine(isUuidV7).transform(id => brandString<ChainRunId>(id))
const base = { version: z.literal(1), chain, runId }
const progress = {
  ...base,
  status: z.enum(['running', 'succeeded', 'cancelled', 'failed', 'interrupted', 'unknown']),
  stage: z.enum(['queued', 'running', 'repair']),
  progress: z.object({ completed: count, total: count }).refine(p => p.completed <= p.total),
}
const summary = { ...progress, application: z.enum(['direct', 'playbook', 'none']), attempt: count }
const cards = {
  chain_list: z.object({
    schema: z.literal('hua.chain.catalog.v1'), version: z.literal(1),
    chains: z.array(z.object({ key: chain, inputs: z.array(text), available: z.boolean(), reason: text.optional() })),
  }),
  chain_run: z.object({
    schema: z.literal('hua.chain.run.v1'), ...summary, estimate: cost,
    watchSegments: z.array(z.object({ mediaId: text, fromMs: count, toMs: count })).optional(),
  }),
  chain_read: z.object({
    schema: z.literal('hua.chain.read.v1'), ...summary, usage: cost.optional(), errorCode: text.optional(),
    blockedShotIds: z.array(text), receiptCount: count, diagnosticCount: count,
  }),
  chain_cancel: z.object({ schema: z.literal('hua.chain.cancel.v1'), ...progress }),
  chain_apply: z.object({
    schema: z.literal('hua.chain.apply.v1'), ...base,
    receipt: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('document'), runId, documentId: DocumentIdSchema, version: count.positive() }),
      z.object({ kind: z.literal('asset'), runId, refKey: text }),
      z.object({ kind: z.literal('style'), runId, id: text, rev: count.positive() }),
      z.object({ kind: z.literal('plan'), runId, result: InsertPlanResultSchema }),
    ]),
  }).refine(m => m.receipt.runId === m.runId),
}

const actions = new Map<string, z.infer<typeof chain>>([
  ['write_script', 'screenplay'], ['revise_script', 'screenplay'], ['set_style', 'style'],
  ['extract_assets', 'assets_extract'], ['write_storyboard', 'storyboard'], ['revise_storyboard', 'storyboard'],
  ['compile_shots', 'shots_compile'], ['watch_video', 'watch'], ['review_shots', 'review'],
])

/** Current actions and historical names share the persisted card projections. */
export const chainTools = [...Object.keys(cards), ...actions.keys()]

/** @param tool - Recorded name.
 * @param meta - Unwrapped presentation metadata.
 * @returns Validated historical fields or null for a generic row.
 */
export function readChain(tool: string, meta: unknown) {
  const expected = actions.get(tool)
  if (expected) {
    const parsed = cards.chain_read.safeParse(meta).data
    return parsed?.chain === expected ? parsed : null
  }
  if (!Object.hasOwn(cards, tool)) return null
  return cards[tool as keyof typeof cards].safeParse(meta).data ?? null
}

/** A session snapshot contains no authorization for writes. */
export type ChainMeta = NonNullable<ReturnType<typeof readChain>>
