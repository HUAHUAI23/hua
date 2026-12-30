import type { MinaLocale } from '@mina/i18n'
import { z } from 'zod'

import type { ChainCallerContext } from '@mina/contracts/modules/chat'
import type { AgentBrief } from '@mina/contracts/modules/agent-kernel'

import type { AgentTool, JobOutcome, JobResult, ToolContext } from '../../../agent-kernel/public/capability'
import { personSaid } from '../../../agent-kernel/public/person-words'
import type { ChainAttachment, ChainOutcome, ProductionWorkspace } from '../ports'

export const chainExecution = { kind: 'external', version: 1, plan: 'none', query: 'receipt', cancellable: true, targets: ['chain_run'] } as const

export const PACK = 'production'
export const text = (en: string, zh: string) => (locale: MinaLocale): string => locale === 'zh-Hans' ? zh : en
export const label = (locale: MinaLocale, en: string, zh: string): string => locale === 'zh-Hans' ? zh : en

/** The three fields every writing call carries (docs/design/agent-plaza/07 §2). */
export const writeFields = {
  request: z.string().max(8_000).describe('The person\'s own words this call serves, verbatim. Empty when no words of theirs apply. Never your own plan: the tool treats this field as the person\'s requirement and follows it over its own standards; a paragraph that is not in their words reaches the tool as your addition.'),
  instruction: z.string().max(8_000).optional().describe('What you add: from the brief, earlier decisions, your judgment. Only what the work needs from you and the person did not say; what they did say (a scope, a number, a form) stays as they said it. How the tool does its own craft is its standard, not yours to fix here.'),
  basis: z.string().max(600).optional().describe('One line: whose words or which plan item this call rests on.'),
}

/**
 * Tells the person's words from the agent's in a writing call. A paragraph of `request` found in
 * what the person said stays theirs; any other paragraph travels as the agent's addition, ahead of
 * its instruction. Nothing is refused or dropped: the tool only sees whose words are whose.
 */
export const attributeRequest = async (context: ToolContext, request: string, instruction?: string): Promise<{ request: string; instruction?: string }> => {
  const said = request.trim() ? (await context.sourceContext?.())?.words ?? await context.personWords?.() : undefined
  if (said === undefined) return { request, ...(instruction ? { instruction } : {}) }
  const theirs: string[] = []
  const ours: string[] = []
  for (const paragraph of request.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean)) {
    ;(personSaid(said, paragraph) ? theirs : ours).push(paragraph)
  }
  const added = [...ours, ...(instruction?.trim() ? [instruction.trim()] : [])].join('\n\n')
  return { request: theirs.join('\n\n'), ...(added ? { instruction: added } : {}) }
}

/**
 * What every chain call carries beside its own words (docs/design/agent-plaza/34 §6.3 P1): all the
 * person said in the session, verbatim and in order, and the brief with whose each fact is. The
 * call's request says what this run is for; this keeps the rest in front of the chain.
 */
export const callerContextOf = async (context: ToolContext): Promise<{ context?: ChainCallerContext }> => {
  const zh = context.locale === 'zh-Hans'
  const sources = await context.sourceContext?.()
  const words = sources?.words ?? await context.personWords?.()
  const brief = await context.brief?.()
  const whose = (item: AgentBrief['items'][number]) => item.from === 'person'
    ? zh ? `出处：人${item.quote ? `（原话「${item.quote}」）` : ''}` : `source: the person${item.quote ? ` ("${item.quote}")` : ''}`
    : item.from === 'reference' ? zh ? '出处：参考片所见' : 'source: seen in the reference'
      : zh ? '出处：Agent 的理解' : 'source: the agent\'s reading'
  const briefText = [sources?.goal ? `Current working goal. Check explicit human corrections against earlier messages: ${sources.goal}` : '', brief ? [
    ...brief.items.map(item => `- ${item.label}: ${item.value} — ${whose(item)}`),
    ...brief.assumptions.map(assumption => `- ${zh ? 'Agent 的假设' : 'Assumed by the agent'}: ${assumption}`),
  ].join('\n') : ''].filter(Boolean).join('\n')
  const value: ChainCallerContext = { ...(sources ? {sourceScope:context.objectiveId ?? context.sessionId}:{}), ...(words?.trim() ? { personWords: words.trim() } : {}), ...(briefText ? { brief: briefText } : {}) }
  return value.personWords || value.brief ? { context: value } : {}
}

/** Files of the conversation a writing call is about: the chain sees them as its message's own. */
export const attachmentsField = {
  attachments: z.array(z.string().trim().min(1).max(300)).max(8).optional()
    .describe('Omit to inherit current task documents and images. Pass [] to exclude them or a subset to narrow the scope. Handles of attached files this call is about (shown next to them in the conversation); the tool sees the pictures and reads the files itself.'),
}

/** Handles to the platform's files, or what is wrong with one of them. */
export const resolveAttachments = async (context: ToolContext, handles: readonly string[] | undefined): Promise<{ attachments: ChainAttachment[] } | { problem: string }> => {
  const attachments: ChainAttachment[] = []
  const scope = await context.sourceContext?.()
  const selected = handles ?? scope?.handles ?? []
  if (scope && selected.some(handle => !scope.handles.includes(handle))) return {problem:'Select attachments belonging to this task.'}
  if (selected.length > 8) return { problem: `Select up to eight files for this call. Available handles: ${selected.join(', ')}` }
  for (const handle of selected) {
    const found = await context.attachment(handle)
    if (!found) return { problem: `No attachment ${handle} in this conversation. Handles are shown next to attached files.` }
    attachments.push({ mediaObjectId: found.ref, name: found.name, kind: found.kind })
  }
  return { attachments }
}

export const workspaceOf = async (context: ToolContext): Promise<ProductionWorkspace> => await context.workspace() as ProductionWorkspace
export const existingWorkspaceOf = (context: ToolContext): ProductionWorkspace | undefined => context.existingWorkspace() as ProductionWorkspace | undefined

export const defineTool = <Schema extends z.ZodType>(tool: Omit<AgentTool<z.infer<Schema>>, 'parameters'> & { parameters: Schema }): AgentTool =>
  (tool.kind === 'instant' && !tool.execution ? { ...tool, execution: { kind: 'local' } } : tool) as AgentTool

/** The single run a chain tool waits on. */
export const chainRunOf = (outcome: JobOutcome): { refId: string; status: JobOutcome['targets'][number]['status'] } | undefined => outcome.targets[0]

/** A chain that ended without doing the work is a failed job whose summary says what it needs. */
export const chainFailure = (outcome: ChainOutcome, what: string): JobResult | undefined => {
  if (outcome.status === 'cancelled') return { status: 'failed', summary: `${what} was cancelled before it finished.` }
  if (outcome.status === 'failed') return { status: 'failed', summary: `${what} failed: ${outcome.error ?? 'no reason was recorded'}.` }
  if (outcome.needs) return { status: 'failed', summary: `${what} did not run. It needs: ${outcome.needs.slice(0, 1_200)}` }
  return undefined
}
