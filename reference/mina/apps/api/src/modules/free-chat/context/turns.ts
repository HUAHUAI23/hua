import type { MessageMeta } from '../free-chat.repository'

/** One question and its answer in a lane; the unit that is carried, kept, folded or dropped. */
export interface Turn {
  laneId: string
  userOrder: number
  user: MessageMeta
  assistant?: MessageMeta
  tokens: number
}

/** Compression request lines and the summaries they produced never enter a context. */
export const isCompressionMessage = (meta: MessageMeta): boolean =>
  meta.firstPartType === 'compress_request' || meta.firstPartType === 'reference_summary'

/** A finished exchange: both sides were delivered. Failed and cancelled turns are not context. */
export const isContextTurn = (turn: Turn): boolean =>
  turn.user.status === 'sent' && turn.assistant?.status === 'sent'

/** Pair each lane's user messages with the answer right after them, oldest first. */
export const turnsFromMetas = (metas: readonly MessageMeta[]): Turn[] => {
  const byOrder = new Map(metas.map(meta => [meta.orderIndex, meta]))
  const turns: Turn[] = []
  for (const meta of [...metas].sort((left, right) => left.orderIndex - right.orderIndex)) {
    if (meta.role !== 'user' || !meta.laneId || isCompressionMessage(meta)) continue
    const answer = byOrder.get(meta.orderIndex + 1)
    const assistant = answer?.role === 'assistant' && answer.laneId === meta.laneId ? answer : undefined
    turns.push({ laneId: meta.laneId, userOrder: meta.orderIndex, user: meta, ...(assistant ? { assistant } : {}),
      tokens: meta.tokenEstimate + (assistant?.tokenEstimate ?? 0) })
  }
  return turns
}

export const lastOrderOf = (turn: Turn): number => turn.assistant?.orderIndex ?? turn.userOrder

export const sumTokens = (turns: readonly Turn[]): number => turns.reduce((total, turn) => total + turn.tokens, 0)
