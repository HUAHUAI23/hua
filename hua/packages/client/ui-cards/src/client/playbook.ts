/** 仅接受生产工具与操作相符的 v1 摘要。历史记录不含正文和方法提示词。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { isUuidV7, type CanvasId, type ProjectId } from '@hua/ids'
import { WRITING_SCOPE } from '@hua/documents/types'
import type { PlaybookNavigateTarget } from '@hua/ui-playbooks/client'
import { z } from 'zod'

const runs = ['queued', 'running', 'awaiting_checkpoint', 'applying', 'unknown', 'failed', 'cancelled', 'interrupted', 'adopted', 'rejected'] as const
const statuses = {
  playbook_read: ['methods', 'scripts', 'method', 'script', 'history', 'episodes', 'changes', 'stale', ...runs],
  playbook_publish: ['method'],
  playbook_create: ['created'],
  playbook_create_from_text: ['created'],
  playbook_run: runs,
  playbook_cancel: runs,
  playbook_reconcile: runs,
  playbook_decide: ['adopted', 'rejected'],
  playbook_amend: ['amended'],
  playbook_handoff: ['handoff', 'blocked', 'stale'],
} as const

export const playbookTools = Object.keys(statuses)
const id = z.string().refine(isUuidV7)
const name = z.string().trim().min(1)
const positive = z.int().positive()
type Position = NonNullable<PlaybookNavigateTarget['position']>
const position = z.object({
  stageId: name.transform(brandString<Position['stageId']>),
  stepId: name.transform(brandString<Position['stepId']>),
  episode: positive.nullable(),
})
const canvasId = id.transform(brandString<CanvasId>)
const scope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('canvas'), id: canvasId }),
  z.object({ kind: z.literal('project'), id: id.transform(brandString<ProjectId>) }),
])
const price = z.object({ amount: z.number().nonnegative(), currency: name })
const document = z.object({ documentId: id, version: positive })
const change = document.extend({ currentVersion: positive.nullable() })
const recorded = z.object({
  schema: z.literal('hua.playbook.v1'), version: z.literal(1), tool: z.enum(Object.keys(statuses) as (keyof typeof statuses)[]),
  status: z.enum([...statuses.playbook_read, 'created', 'amended', 'handoff', 'blocked']),
  canvasId: canvasId.optional(), scope: scope.optional(),
  methodId: z.union([id, z.literal('builtin')]).optional(),
  scriptId: id.optional(),
  revision: positive.optional(), position: position.optional(), runId: id.optional(), jobId: name.optional(),
  chainRunId: id.optional(), estimate: price.optional(), usage: price.optional(),
  document: document.optional(), checkpointId: id.optional(), changes: z.array(change).optional(),
  waiting: z.array(position).optional(), errorCode: z.string().startsWith('HUA_PLY_').optional(),
  causeCode: z.string().startsWith('HUA_CHAIN_').optional(),
  items: z.array(z.object({
    name: name.optional(), title: z.string().optional(), stage: name.optional(), revision: positive.optional(),
    episode: positive.optional(), document: document.optional(), version: positive.optional(), currentVersion: positive.nullable().optional(),
  })).max(20).optional(),
})

export type PlaybookCardMeta = z.infer<typeof recorded>

/** @param tool - Session 记录的工具名。
 * @param value - 回执中的 presentationMeta。
 * @returns 可展示的历史摘要，无效记录交回通用工具行。
 */
export function readPlaybook(tool: string, value: unknown): PlaybookCardMeta | null {
  if (!Object.hasOwn(statuses, tool)) return null
  const parsed = recorded.safeParse(value)
  if (!parsed.success || parsed.data.tool !== tool) return null
  const card = parsed.data
  if (!card.canvasId && card.scope && card.scope.id !== WRITING_SCOPE.id) return null
  if (card.canvasId && !card.scope) return null
  if (card.scope?.kind === 'canvas' && card.scope.id !== card.canvasId) return null
  const allowed: readonly string[] = statuses[card.tool]
  if (!allowed.includes(card.status)) return null
  if (card.methodId === 'builtin' && (tool !== 'playbook_read' || card.status !== 'method')) return null
  if (card.status === 'method') return card.methodId && card.items ? card : null
  if (card.status === 'methods' || card.status === 'scripts') return card.items ? card : null
  if (!card.scriptId) return null
  if (card.status === 'history' || card.status === 'episodes' || card.status === 'changes') return card.items ? card : null
  if (!card.position) return null
  if (card.status === 'stale' && !card.changes?.length) return null
  if ((card.status === 'amended' || card.status === 'handoff' || (card.tool === 'playbook_decide' && card.status === 'adopted')) && !card.document) return null
  if (card.tool === 'playbook_run' && !card.estimate) return null
  if (runs.some(state => state === card.status) && !card.runId) return null
  return card
}
