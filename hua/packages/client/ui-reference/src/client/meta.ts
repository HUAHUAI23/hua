/** 只接受与调用名匹配的 v1 结果。预览地址由本地媒体 ID 解析。 */
import { MediaObjectIdSchema } from '@hua/contracts'
import { z } from 'zod'

const id = z.string().min(1)
const ms = z.int().nonnegative()
const binding = { referenceId: id, mediaId: MediaObjectIdSchema, documentId: id }
const run = {
  runId: id, jobId: id, done: ms, total: ms, errorCode: id.optional(), limitations: z.array(z.string()).optional(),
  state: z.enum(['queued', 'running', 'succeeded', 'failed', 'interrupted', 'cancelling', 'cancelled']),
}
const focus = z.array(z.enum(['style', 'camera', 'structure', 'narrative', 'cast']))
const cost = { amount: z.number().nonnegative(), currency: id }
const shot = z.object({
  shotId: id, startMs: ms, endMs: ms, framing: z.string(), camera: z.string(), action: z.string(),
  truncated: z.boolean().optional(), limitations: z.array(z.string()).optional(),
})
const source = z.object({ ...binding, durationMs: ms })
const schema = z.literal('hua.reference.v1')
const read = { schema, tool: z.literal('reference_read') }

export const card = z.union([
  z.object({ schema, tool: z.literal('reference_update'), referenceId: id, focus, replacements: z.string() }),
  source.extend({ schema, tool: z.literal('reference_attach') }),
  z.object({ schema, tool: z.literal('reference_sample'), referenceId: id, mediaId: MediaObjectIdSchema, timesMs: z.array(ms), limitations: z.array(z.string()) }),
  z.object({ schema, tool: z.literal('reference_analyze'), ...run, ...cost, referenceId: id, focus: focus.optional(),
    model: id, summary: id, startMs: ms, endMs: ms, frameCount: ms }),
  z.object({ ...read, bindings: z.array(source) }),
  z.object({ ...read, ...binding, version: ms, run: z.object(run).optional(), shots: z.array(shot).max(5) }),
  z.object({ schema, tool: z.literal('reference_save'), version: ms, documentId: id,
    changes: z.array(z.object({ shotId: id, fields: z.array(id) })) }),
  z.object({ schema, tool: z.literal('reference_cancel'), ...run, ...cost, unknownSpend: z.boolean() }),
  z.object({ schema, tool: z.literal('reference_detach'), detached: z.literal(true), retainedDocumentId: id.optional() }),
])
export type CardData = z.output<typeof card>
export const names = [...new Set(card.options.map(option => option.shape.tool.value))]
