import { estimateTokens, type FreeChatAccountOutput, type FreeChatOutputSummary } from '@mina/contracts/modules/free-chat'

/** The `@query` being typed right before the caret, if any. */
export const activeMention = (text: string, caret: number): { start: number; query: string } | undefined => {
  const before = text.slice(0, caret)
  const at = before.lastIndexOf('@')
  if (at < 0) return undefined
  if (at > 0 && !/\s/.test(before[at - 1]!)) return undefined
  const query = before.slice(at + 1)
  if (/\s/.test(query) || query.length > 40) return undefined
  return { start: at, query }
}

/** Remove the `@query` the picker replaced with a reference chip. */
export const removeMention = (text: string, mention: { start: number; query: string }): string =>
  text.slice(0, mention.start) + text.slice(mention.start + 1 + mention.query.length)

export const matchesQuery = (name: string, query: string): boolean =>
  !query || name.toLowerCase().includes(query.toLowerCase())

/** A whole output's tokens, scaled from its preview by its length. */
export const referenceTokens = (preview: string, charCount: number): number =>
  preview ? Math.round(estimateTokens(preview) * charCount / preview.length) : 0

export type MentionOption =
  | { kind: 'local'; output: FreeChatOutputSummary }
  | { kind: 'project' | 'foreign'; output: FreeChatAccountOutput }

/**
 * What the `@` picker offers: this conversation's outputs that match, then the same project's other
 * conversations', then the rest. Another conversation's output is left out while this one holds a
 * copy at least as new.
 */
export const mentionOptions = (
  local: readonly FreeChatOutputSummary[], foreign: readonly FreeChatAccountOutput[], picked: readonly { outputId: string }[], query: string, max = 8,
  projectId?: string,
): MentionOption[] => {
  const taken = new Set(picked.map(item => item.outputId))
  const copies = new Map(local.flatMap(output => output.origin ? [[output.origin.outputId, output.origin.revision] as const] : []))
  const own = local.filter(output => matchesQuery(output.name, query) && !taken.has(output.id)).slice(0, max)
  const others = foreign.filter(output => !taken.has(output.id) && (copies.get(output.id) ?? 0) < output.revision).slice(0, max)
  const sameProject = others.filter(output => projectId && output.projectId === projectId)
  const elsewhere = others.filter(output => !projectId || output.projectId !== projectId)
  return [...own.map(output => ({ kind: 'local' as const, output })), ...sameProject.map(output => ({ kind: 'project' as const, output })),
    ...elsewhere.map(output => ({ kind: 'foreign' as const, output }))]
}
