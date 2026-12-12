import type { FreeChatOutline, FreeChatOutputSummary } from '@mina/contracts/modules/free-chat'

export interface OutlineGroup {
  laneId: string
  items: Array<FreeChatOutline['items'][number] & { outputs: FreeChatOutputSummary[] }>
}

/** Questions grouped by lane in order of first appearance, with the outputs collected from their answers. */
export const groupOutline = (outline: FreeChatOutline | undefined, outputs: readonly FreeChatOutputSummary[], answerToQuestion: (answerId: string) => string | undefined): OutlineGroup[] => {
  if (!outline) return []
  const outputsByQuestion = new Map<string, FreeChatOutputSummary[]>()
  for (const output of outputs) {
    const question = output.sourceMessageId ? answerToQuestion(output.sourceMessageId) : undefined
    if (question) outputsByQuestion.set(question, [...outputsByQuestion.get(question) ?? [], output])
  }
  const groups: OutlineGroup[] = []
  for (const item of outline.items) {
    const entry = { ...item, outputs: outputsByQuestion.get(item.messageId) ?? [] }
    const last = groups.at(-1)
    if (last && last.laneId === item.laneId) last.items.push(entry)
    else groups.push({ laneId: item.laneId, items: [entry] })
  }
  return groups
}
