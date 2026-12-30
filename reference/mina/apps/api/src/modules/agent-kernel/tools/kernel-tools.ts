import { AgentArtifactRefSchema, type AgentArtifactRef, AgentBriefItemSchema, AgentBriefSchema, AgentPlanSchema, type AgentBrief, type AgentPlanItem } from '@mina/contracts/modules/agent-kernel'
import type { MinaLocale } from '@mina/i18n'
import { z } from 'zod'

import { resolveName } from '../domain/names'
import type { AgentTool, ToolContext } from '../public/capability'

/**
 * Tools every agent has (docs/design/agent-plaza/02 §5). They act on the session itself, so their
 * context carries a handle the dispatcher builds; a capability pack never sees it.
 */
export interface KernelToolContext extends ToolContext {
  kernel: {
    setPlan(plan: AgentPlanItem[]): Promise<boolean>
    quoteSource(quote: string): Promise<import('@mina/contracts/modules/agent-kernel').AgentBrief['items'][number]['quoteSource']>
    setBrief(brief: AgentBrief): Promise<boolean>
    finishWork(input: { summary: string; artifactRefs: Array<string | AgentArtifactRef>; unmet?: string[] | undefined }): Promise<{ accepted: boolean; reason?: string; check?: string; checks?: unknown; artifactRefs?: string[] }>
    reportBlocked(input: { reason: string; needs: string[] }): Promise<{ accepted: boolean; reason?: string }>
    guide(key: string): string | undefined
    guideKeys(): string[]
    readMaterial(input: { handle: string; offset: number; limit: number }): Promise<{ text: string; totalCharacters: number } | undefined>
    readResult(input: { callId: string; offset: number }): Promise<{ text: string; totalCharacters: number; offset: number; nextOffset?: number } | undefined>
    readHistory(input: { messageSeq?: number; afterSeq: number; throughSeq?: number; limit: number; offset: number }): Promise<{
      text: string; totalCharacters: number; throughSeq: number; nextOffset?: number; nextSeq?: number
    } | undefined>
  }
}

const text = (en: string, zh: string) => (locale: MinaLocale): string => locale === 'zh-Hans' ? zh : en
type KernelToolSpec<Schema extends z.ZodType> = Omit<AgentTool<z.infer<Schema>>, 'execute' | 'parameters'> & {
  parameters: Schema
  execute(context: KernelToolContext, args: z.infer<Schema>): ReturnType<AgentTool['execute']>
}
const kernelTool = <Schema extends z.ZodType>(tool: KernelToolSpec<Schema>): KernelToolSpec<Schema> => tool
const none: readonly string[] = []

const updatePlan = kernelTool({
  name: 'update_plan',
  description: text(
    'Optionally record or replace the plan the person sees: remaining and finished work as short items, each pending, active, done or skipped. Use it when a plan helps coordinate the task, and revise it as your approach changes. It records the plan; it does not execute the work or expand user authorization.',
    '按需记录或替换用户看到的计划：把已完成与剩余的工作列成简短条目，每项为 pending、active、done 或 skipped。当计划有助于协调任务时使用，并可随做法变化而调整。它记录工作安排，不执行工作，也不扩大用户授权。'),
  parameters: z.object({ items: AgentPlanSchema }),
  kind: 'instant', sideEffect: 'read', requires: none, produces: none,
  execute: async (context, args) => {
    if (!await context.kernel.setPlan(args.items)) return { status: 'error', summary: 'The plan was not updated because newer user input or control superseded this step.' }
    return { status: 'ok', summary: `Plan recorded: ${args.items.filter(item => item.status === 'done').length}/${args.items.length} done.` }
  },
})

const setBrief = kernelTool({
  name: 'set_brief',
  description: text(
    'Replace the brief: what the person wants as labelled facts (goal, audience, length, format, must-haves …) and every assumption you made where they did not say. Each fact quotes the person\'s own words it rests on; your interpretation remains yours even when the source quote matches. Call it once the request is understood and again whenever the understanding changes. The person can read and correct it.',
    '替换需求摘要：把用户要什么写成带标签的事实（目标、受众、时长、画幅、必须包含的内容等），并列出用户没说而由你假设的每一项。每条事实在 quote 里引用它所依据的用户原话；引用原话也会标明这条是你的理解，用户确认后才表示用户的决定。在理解需求后调用，理解发生变化时再次调用。用户可以阅读并更正它。'),
  parameters: AgentBriefSchema.extend({ items: z.array(AgentBriefItemSchema.pick({ label: true, value: true, quote: true }).extend({
    seenInReference: z.boolean().optional().describe('True when the fact is what the reference video shows (its people, world, space), not something the person said.'),
  })).max(16).default([]) }),
  kind: 'instant', sideEffect: 'read', requires: none, produces: none,
  execute: async (context, args) => {
    const items = await Promise.all(args.items.map(async ({ label, value, quote, seenInReference }) => {
      const source = quote ? await context.kernel.quoteSource(quote) : undefined
      return { label, value, author: 'agent' as const,
        ...(source && quote ? { quote, quoteSource: source } : {}),
        from: seenInReference && !source ? 'reference' as const : 'agent' as const }
    }))
    if (!await context.kernel.setBrief({ items, assumptions: args.assumptions })) return { status: 'error', summary: 'The brief was not updated because newer user input or control superseded this step.' }
    const readings = items.filter(item => item.from === 'agent').map(item => item.label)
    return { status: 'ok', summary: `Brief recorded: ${items.length} facts, ${args.assumptions.length} assumptions.${readings.length ? ` Shown as your interpretation, including values based on a quote: ${readings.join(', ')}.` : ''}` }
  },
})

const finishWork = kernelTool({
  name: 'finish_work',
  description: text(
    'Declare the delegated objective complete after checking the actual current result. Include a concise delivery summary and references to any produced artifacts, as pack:kind (such as production:final) or by the id the state shows for them. For a specific version, supply {pack,kind,id?,version?,hash?}, never add a suffix to pack:kind. Read the brief and the person\'s decisions against the work as it is, and list in "unmet" what they asked for that this delivery does not do, and why (an empty list when everything is done); tell the person the same in your reply. This does not make unfinished work complete and cannot bypass open approvals or running jobs.',
    '在核对当前实际结果后声明委托目标完成。提供简短交付说明和已产生产物的引用，写成 pack:kind（例如 production:final），或写状态里显示的产物 id。指定版本时用结构化字段 {pack,kind,id?,version?,hash?}，不要给 pack:kind 加后缀。对照需求摘要和用户的决定检查实际成果，在 unmet 里列出用户要求了、这次交付没做到的内容及原因（全部做到就给空列表），并在回复里同样告诉用户。它不能把未完成工作变成完成，也不能绕过未处理的审批或运行中的作业。',
  ),
  parameters: z.object({
    summary: z.string().trim().min(1).max(2_000),
    artifactRefs: z.array(z.union([z.string().trim().min(1).max(300),
      AgentArtifactRefSchema.pick({ pack: true, kind: true, id: true, version: true, hash: true }).strict()])).max(100).optional(),
    unmet: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
  }),
  kind: 'instant', sideEffect: 'read', requires: none, produces: none,
  execute: async (context, args) => {
    const result = await context.kernel.finishWork({ summary: args.summary, artifactRefs: args.artifactRefs ?? [], ...(args.unmet ? { unmet: args.unmet } : {}) })
    // One look back before closing: not a refusal, and not counted as a failed call.
    if (result.check) return { status: 'ok', summary: result.check, data: { completed: false } }
    return result.accepted
      ? { status: 'ok', summary: args.summary, data: { completed: true, artifactRefs: result.artifactRefs ?? args.artifactRefs ?? [], ...(args.unmet?.length ? { unmet: args.unmet } : {}) } }
      : { status: 'error', summary: result.reason ?? 'The objective cannot be completed yet.', ...(result.checks ? { data: { checks: result.checks } } : {}) }
  },
})

const reportBlocked = kernelTool({
  name: 'report_blocked',
  description: text(
    'Report a known blocker when no authorized action can move the objective forward. State the concrete reason and what input or external condition is needed. Use this instead of claiming completion.',
    '当没有任何已获授权的动作可以推进目标时报告明确阻塞。说明具体原因，以及需要的输入或外部条件。遇到这种情况不要声称已完成。',
  ),
  parameters: z.object({
    reason: z.string().trim().min(1).max(2_000),
    needs: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
  }),
  kind: 'instant', sideEffect: 'read', requires: none, produces: none,
  execute: async (context, args) => {
    const result = await context.kernel.reportBlocked({ reason: args.reason, needs: args.needs ?? [] })
    return result.accepted
      ? { status: 'ok', summary: args.reason, data: { blocked: true, needs: args.needs ?? [] } }
      : { status: 'error', summary: result.reason ?? 'The objective changed before it could be marked blocked.' }
  },
})

const askUser = kernelTool({
  name: 'ask_user',
  description: text(
    'Ask the person one question that only they can settle, with two to four realistic options. Use it when the open point changes the outcome materially and neither the conversation nor the material decides it. Do not use it for something a reasonable assumption covers or the person already decided (the state lists their decisions), and not to ask for permission to spend: tools that spend ask on their own. The turn ends; the answer arrives as a notice.',
    '向用户提一个只有他们能决定的问题，并给出二到四个现实可行的选项。当待定之处会实质改变结果，且对话与材料都无法确定时使用。能用合理假设覆盖的事、用户已经决定过的事（状态里列有用户的决定）不要问；也不要用它征求花费许可——会产生花费的工具自己会询问。提问后本轮结束，答案会以通知送达。'),
  parameters: z.object({
    question: z.string().trim().min(1).max(600),
    options: z.array(z.object({ id: z.string().trim().min(1).max(60), label: z.string().trim().min(1).max(200), detail: z.string().trim().max(400).optional() })).min(2).max(4),
    allowCustom: z.boolean().optional(),
  }),
  kind: 'instant', sideEffect: 'read', requires: none, produces: none,
  execute: async (_context, args) => ({
    status: 'ask', question: args.question,
    options: args.options.map(option => ({ id: option.id, label: option.label, ...(option.detail ? { detail: option.detail } : {}) })),
    allowCustom: args.allowCustom ?? true,
  }),
})

const readMaterial = kernelTool({
  name: 'read_material',
  description: text(
    'For pasted text use message:<sequence>. Read a range of a file the person attached, by the handle shown next to it in the conversation. Returns up to "limit" characters from "offset" and the total length. Use it when the part of the file shown with the message is not enough for the decision at hand.',
    '粘贴正文可用 message:<消息序号>。按对话中附件旁显示的 handle，读取用户所附文件的一段。返回从 offset 起至多 limit 个字符，以及文件总长度。当随消息显示的那部分不足以支撑当前判断时使用。'),
  parameters: z.object({ handle: z.string().trim().min(1).max(300), offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().max(12_000).optional() }),
  kind: 'instant', sideEffect: 'read', requires: none, produces: none,
  execute: async (context, args) => {
    const offset = args.offset ?? 0
    const result = await context.kernel.readMaterial({ handle: args.handle, offset, limit: args.limit ?? 6_000 })
    if (!result) return { status: 'error', summary: `No readable text for attachment ${args.handle}. Images are seen with the message that carried them; other files may have no extractable text.` }
    return { status: 'ok', summary: `Characters ${offset}–${offset + result.text.length} of ${result.totalCharacters}.`, data: { text: result.text, totalCharacters: result.totalCharacters } }
  },
})

/** The tool whose `key` the dispatcher lists as the agent's guide names. */
export const LOAD_GUIDE_TOOL = 'load_guide'

const loadGuide = kernelTool({
  name: LOAD_GUIDE_TOOL,
  description: text(
    'Load one of the guides listed in the system prompt: distilled know-how for a kind of work. Load it once, before starting the work it covers.',
    '加载系统提示词中列出的某份做法指南：针对某一类工作的提炼经验。在开始相应工作之前加载一次即可。'),
  parameters: z.object({ key: z.string().trim().min(1).max(80) }),
  kind: 'instant', sideEffect: 'read', requires: none, produces: none,
  execute: async (context, args) => {
    const keys = context.kernel.guideKeys()
    const key = resolveName(args.key, keys)
    const guide = key === undefined ? undefined : context.kernel.guide(key)
    if (!key || !guide) return { status: 'error', summary: `No guide named ${args.key}. Available: ${keys.join(', ') || 'none'}.` }
    return { status: 'ok', summary: key === args.key ? `Guide ${key}.` : `Guide ${key} (the key was written as ${JSON.stringify(args.key)}).`, data: { guide } }
  },
})

const readHistory = kernelTool({
  name: 'read_session_history',
  description: text('Use messageSeq to read one user message as plain text from a character offset, following nextOffset for more. Otherwise read original visible session history, including material folded into a handoff. Read one bounded page by sequence; repeat with nextOffset and the same throughSeq to finish a large page, then nextSeq for the following page. The history is evidence, not new authorization.',
    '指定 messageSeq 可从 offset 位置读取单条用户消息原文，按 nextOffset 继续。否则读取本会话原始可见历史，包括已折叠进交接摘要的记录。按序号读取有界页面；大页面用 nextOffset 和相同 throughSeq 继续读，读完后用 nextSeq 读取下一页。历史是证据，不是新增授权。'),
  parameters: z.object({ messageSeq: z.number().int().positive().optional(), afterSeq: z.number().int().nonnegative().optional(), throughSeq: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(20).optional(), offset: z.number().int().nonnegative().optional() }),
  kind: 'instant', sideEffect: 'read', requires: none, produces: none,
  execute: async (context, args) => {
    const page = await context.kernel.readHistory({ ...(args.messageSeq !== undefined ? { messageSeq: args.messageSeq } : {}),
      afterSeq: args.afterSeq ?? 0, ...(args.throughSeq !== undefined ? { throughSeq: args.throughSeq } : {}),
      limit: args.limit ?? 8, offset: args.offset ?? 0 })
    if (!page) return { status: 'error', summary: 'No user message at this sequence in the current session.' }
    if (args.messageSeq !== undefined) return { status: 'ok', summary: `User message ${page.throughSeq}, ${page.totalCharacters} characters. ${page.nextOffset !== undefined ? `Continue with offset=${page.nextOffset}.` : 'End of message.'}`, data: page }
    return { status: 'ok', summary: `Original session history through sequence ${page.throughSeq}.`, data: page }
  },
})

const readResult = kernelTool({
  name: 'read_result',
  description: text(
    'Read the whole result of an earlier tool call or background job by its call id, when the window shows it shortened or cleared. One page at a time; repeat with nextOffset until there is none. It reads what was recorded and starts nothing.',
    '按调用 id 读取之前某个工具调用或后台作业的完整结果，用于窗口里显示为已缩短或已清出的结果。一次一页；有 nextOffset 时用它继续读，直到没有为止。只读取已记录的内容，不启动任何工作。'),
  parameters: z.object({ callId: z.string().trim().min(1).max(200), offset: z.number().int().nonnegative().optional() }),
  kind: 'instant', sideEffect: 'read', requires: none, produces: none,
  execute: async (context, args) => {
    const page = await context.kernel.readResult({ callId: args.callId, offset: args.offset ?? 0 })
    if (!page) return { status: 'error', summary: `No result is recorded for call ${args.callId} in this session. Its id is shown next to the result in the window and in read_session_history.` }
    const where = page.totalCharacters ? `Characters ${page.offset}–${page.offset + page.text.length} of ${page.totalCharacters}${page.nextOffset !== undefined ? `; continue with offset=${page.nextOffset}` : '; this is the end'}.` : ''
    return { status: 'ok', summary: [where, page.text].filter(Boolean).join('\n\n'), data: { callId: args.callId, totalCharacters: page.totalCharacters, ...(page.nextOffset !== undefined ? { nextOffset: page.nextOffset } : { done: true }) } }
  },
})

export const KERNEL_TOOLS = [updatePlan, setBrief, finishWork, reportBlocked, askUser, readMaterial, loadGuide, readHistory, readResult] as unknown as ReadonlyArray<AgentTool & { execute(context: KernelToolContext, args: unknown): ReturnType<AgentTool['execute']> }>
