import { z } from 'zod'

import type { AgentTool, ToolOutcome } from '../../../agent-kernel/public/capability'
import { currentSubject, parseSubject, recordChoice, subjectFor, VISUAL_DECISION, visualInputs, visualScope } from '../visual-inputs'
import type { ProductionPorts } from '../ports'
import { defineTool, existingWorkspaceOf, label, text } from './shared'

const changed = (): ToolOutcome => ({ status: 'error',
  summary: 'The selected visual inputs changed, are already supplied or cannot be identified. Check the current state and views.' })

/** Uses the normal question gate. Only the server constructs the versioned subject and
 * option meanings. A free reply is interpreted by the agent, with the original message
 * as evidence. None of these paths can approve a render. */
export const visualTools = (ports: ProductionPorts): AgentTool[] => [
  defineTool({
    name: VISUAL_DECISION, inputQuestion: true,
    description: text(
      'A material visual gap belongs to the person. Ask about the missing inputs and their effect together, or record their explicit latest instruction with its exact text. An inquiry, an ambiguous reply and declining a batch leave the choice open. Scope follows the person. Generation still needs its own batch confirmation.',
      '缺失视觉依据实质影响当前工作时，由用户决定取舍。问题包含缺失对象及影响。用户最新消息已经明确决定时，原文可作为记录依据。询问、歧义、暂不生成均不构成忽略。决定范围以用户要求为准。生成仍需单独确认本批。'),
    parameters: z.object({
      refs: z.array(z.string().trim().min(1).max(260)).min(1).max(200).describe('Missing state or state#view refs in the current facts.'),
      scope: visualScope.describe('Only the named operation, or objective for a decision across this task.'),
      action: z.enum(['ask', 'ignore', 'upload', 'generate', 'reset']),
      question: z.string().trim().min(1).max(300).optional().describe('For ask: what is missing and how it affects the current work, in the person’s language.'),
      quote: z.string().trim().min(1).max(4000).optional().describe('For a decision: the full latest user reply, verbatim.'),
    }),
    kind: 'instant', sideEffect: 'draft', local: true, requires: ['assets'], produces: [],
    onAnswer: async (session, answer) => {
      const subject = parseSubject(answer.subject)
      if (subject && (answer.optionId === 'ignore' || answer.optionId === 'generate')) {
        return recordChoice(session.packState?.('production') ?? {}, session, subject, answer.optionId, { gate: answer.gateId })
      }
    },
    execute: async (context, args) => {
      const workspace = existingWorkspaceOf(context)
      if (!workspace) return changed()
      const view = await ports.reader.overview(context, workspace)
      const inputs = visualInputs(view, context)
      const subject = subjectFor(inputs, args.refs, args.scope)
      if (!subject) return changed()
      if (args.action === 'ask') {
        if (!args.question) return { status: 'error', summary: 'The person needs the missing inputs and their impact.' }
        const targets = inputs.filter(item => subject.targets.some(target => target.ref === item.ref))
        if (targets.some(item => item.ref !== item.state) && targets.some(item => item.ref === item.state))
          return { status: 'error', summary: 'Ask only about missing main images. Extra views are optional and cannot be bundled into that choice.' }
        if (targets.some(item => item.decisions.some(choice => choice.scope === 'objective' || choice.scope === args.scope))) {
          return { status: 'error', summary: 'The state already records the person’s decision. Only unresolved inputs belong in a question.' }
        }
        if (targets.some(item => item.phase === 'running' || item.phase === 'syncing')) {
          return { status: 'error', summary: 'An image in this selection is already running or being linked. It is not a new generation decision.' }
        }
        const scope = args.scope === 'objective' ? label(context.locale, 'this task', '本次任务')
          : args.scope === 'storyboard' ? label(context.locale, 'storyboard only', '仅本次分镜')
            : args.scope === 'compile' ? label(context.locale, 'compilation only', '仅本次编译')
              : label(context.locale, 'video only', '仅本次视频')
        const names = targets.map(target => target.label).join(context.locale === 'zh-Hans' ? '、' : ', ')
        const detail = `${scope} · ${names}`.slice(0, 400)
        return { status: 'ask', subject: JSON.stringify(subject), question: args.question, options: [
          ...(!view.image?.unavailable && context.offers?.('generate_asset_images') !== false ? [{ id: 'generate', label: label(context.locale, 'Generate with AI', 'AI 生成'),
            detail: label(context.locale, 'Review the batch before generation.', '查看本批范围，确认后才生成。') }] : []),
          ...(context.offers?.('use_attached_image') !== false && targets.some(item => item.ref === item.state)
            ? [{ id: 'upload', label: label(context.locale, 'Upload my images', '自己上传'), action: 'attach_image' as const }] : []),
          { id: 'ignore', label: label(context.locale, 'Continue without these images', '忽略并继续'), detail },
        ], allowCustom: true }
      }
      const input = await context.latestInput?.()
      if (!context.updatePackState || !input || !args.quote || input.text.trim() !== args.quote) return {
        status: 'error', summary: 'A decision needs the complete latest message from the person. No decision was recorded.' }
      const reply = input.question?.tool === VISUAL_DECISION ? input.question : undefined
      if (reply) {
        const previous = parseSubject(reply.subject)
        if (!previous || previous.scope !== 'objective' && args.scope !== previous.scope ||
          !subject.targets.every(target => previous.targets.some(item => item.ref === target.ref && item.revision === target.revision))
          || !currentSubject(inputs, subject)) return changed()
      }
      const action = args.action
      await context.updatePackState(data => recordChoice(data, context, subject, action, { message: input.id, ...(reply ? { gate: reply.id } : {}) }))
      if (action === 'upload') return {
        status: 'ask', subject: JSON.stringify(subject), question: label(context.locale,
          'Send your pictures and specify where they belong.', '请发送图片并说明对应的资产和用途。'),
        options: [{ id: 'upload', label: label(context.locale, 'Upload my images', '自己上传'), action: 'attach_image' }],
      }
      return { status: 'ok', summary: `Person's visual decision: ${action} for ${subject.targets.map(item => item.ref).join(', ')} (${args.scope}). No generation authorized or started.` }
    },
  }),
]
