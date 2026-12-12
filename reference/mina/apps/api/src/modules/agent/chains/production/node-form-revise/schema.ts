/** 校验模型返回的节点表单修订原始协议。 */
import { z } from 'zod'
import { parseJsonValue } from '../../../../../lib/ai/json-output'

import {
  NodeFormModelRefSchema,
  NodeFormParamValueSchema,
} from '@mina/contracts/modules/canvas/node-form-revise'
import { MediaSlotNameSchema } from '@mina/contracts/modules/media'

const base = z.object({
  groupId: z.string().min(1).max(128).optional(),
  id: z.string().min(1).max(128),
  reason: z.string().trim().min(1).max(600),
})

export const RawNodeFormChangeSchema = z.discriminatedUnion('field', [
  base.extend({ after: z.string().max(20_000), field: z.literal('prompt') }),
  base.extend({ after: NodeFormModelRefSchema, field: z.literal('model') }),
  base.extend({
    after: NodeFormParamValueSchema,
    field: z.literal('param'),
    key: z.string().min(1).max(100),
  }),
  base.extend({
    after: z.array(z.string().min(1)).max(32),
    field: z.literal('media'),
    op: z.enum(['remove', 'reorder']),
    slot: MediaSlotNameSchema,
  }),
  base.extend({
    field: z.literal('media_add'),
    refKey: z.string().trim().min(1).max(200),
    slot: MediaSlotNameSchema,
  }),
])

export const RawNodeFormResponseSchema = z.object({
  proposal: z.object({
    storyboardBody: z.string().trim().min(1).max(20_000).optional(),
    changes: z.array(RawNodeFormChangeSchema).min(1).max(24),
    summary: z.string().trim().min(1).max(600),
  }).nullable().optional(),
  reply: z.string().trim().min(1).max(20_000),
})

export type RawNodeFormChange = z.infer<typeof RawNodeFormChangeSchema>
export type RawNodeFormResponse = z.infer<typeof RawNodeFormResponseSchema>

const tagValue = (raw: string, tag: string): string | undefined => {
  const startToken = `<${tag}>`
  const endToken = `</${tag}>`
  const start = raw.indexOf(startToken)
  const end = raw.lastIndexOf(endToken)
  if (start < 0 || end < start + startToken.length) return undefined
  return raw.slice(start + startToken.length, end).trim()
}

export const parseNodeFormResponse = (raw: string):
  | { ok: true; value: RawNodeFormResponse }
  | { ok: false; errors: string[] } => {
  const reply = tagValue(raw, 'reply')
  const proposalText = tagValue(raw, 'proposal')
  if (!reply || proposalText === undefined) {
    return { ok: false, errors: ['Expected <reply> and <proposal> frames.'] }
  }
  try {
    const proposal = parseJsonValue(proposalText)
    if (!proposal.ok) return proposal
    const parsed = RawNodeFormResponseSchema.safeParse({ proposal: proposal.value, reply })
    return parsed.success
      ? { ok: true, value: parsed.data }
      : { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`) }
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : 'Proposal JSON is invalid.'] }
  }
}

const closingReplyTag = '</reply>'

/** 从未完成的分帧流中仅提取安全的回复文本。 */
export const streamedReplyText = (raw: string): string => {
  const startToken = '<reply>'
  const start = raw.indexOf(startToken)
  if (start < 0) return ''
  const content = raw.slice(start + startToken.length)
  const closedAt = content.indexOf(closingReplyTag)
  if (closedAt >= 0) return content.slice(0, closedAt)
  for (let size = Math.min(content.length, closingReplyTag.length - 1); size > 0; size -= 1) {
    if (closingReplyTag.startsWith(content.slice(-size))) {
      return content.slice(0, -size)
    }
  }
  return content
}
