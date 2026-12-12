import { z } from 'zod'

import type { AgentTool, JobResult } from '../../../agent-kernel/public/capability'
import { JOB_KINDS, type ProductionPorts, type ReferenceFact, type ReferenceLayer } from '../ports'
import { PACK, attributeRequest, chainRunOf, defineTool, existingWorkspaceOf, label, text, workspaceOf, writeFields } from './shared'

/** Analyses longer than this are confirmed by the person first: they take many model calls. */
export const REFERENCE_CONFIRM_SECONDS = 180
const ANALYSIS_TIMEOUT_MS = 90 * 60_000
const LAYERS = ['style', 'camera', 'narrative', 'structure', 'cast'] as const satisfies readonly ReferenceLayer[]
const layer = z.enum(LAYERS)

/** One line about the reference for tool results; the state carries the same facts. */
export const referenceSummary = (fact: ReferenceFact): string => {
  const parts = [`Reference "${fact.name}" (${fact.id})`, fact.status]
  if (fact.shotCount !== undefined) parts.push(`${fact.shotCount} shots`)
  if (fact.durationSeconds !== undefined) parts.push(`${fact.durationSeconds.toFixed(1)}s`)
  if (fact.filmedSeconds !== undefined && fact.durationSeconds !== undefined && fact.filmedSeconds < fact.durationSeconds - 0.5) parts.push(`${fact.filmedSeconds.toFixed(1)}s filmed (the rest is graphics)`)
  if (fact.aspect) parts.push(fact.aspect)
  if (fact.method) parts.push(`read by ${fact.method === 'video' ? 'watching the video' : fact.method === 'frames' ? 'stills of each shot' : 'video and stills'}`)
  if (fact.unread) parts.push(`${fact.unread} shots unread`)
  if (fact.speech === 'missing') parts.push('it has sound, but no spoken words were recognised')
  else if (fact.speech === 'subtitles') parts.push('spoken words read from its subtitles')
  parts.push(fact.focus.length ? `followed in: ${fact.focus.join(', ')}` : 'not followed in any layer yet')
  return parts.join(' · ')
}

export const referenceTools = (ports: ProductionPorts): AgentTool[] => [
  defineTool({
    name: 'analyze_ref_video', formerNames: ['analyze_reference_video'],
    description: text(
      'Break down a reference video the person attached, so a new video can follow it: its shots (framing, angle, camera movement, timing), its look, its structure and pacing, its story, and who and what appears. Give "attachment" for a new video; give "retry": "failed" to read again only the shots that failed last time, or "all" to analyse the current reference again. "focus" records which layers the new video follows, when the person already said; set_ref_use changes it later. The breakdown becomes the reference artifact that the script, style, assets, storyboard and compiling read, in the layers followed. Analyse before writing anything the reference should shape. The breakdown describes the reference as it is: "instruction" says only what to look at closely; a change the person wants (live action instead of animation, another look, other people) is not written into the breakdown but carried to set_ref_use, set_style and the storyboard. Graphics the edit added (cards, collages, comparison panels) are reported apart from the cast. A video longer than three minutes is confirmed by the person first: the result asks, and you call again with "confirmed" once they agree.',
      '拆解用户附带的参考片，供新视频复刻：逐镜的景别、角度、运镜与时长，画面风格，结构与节奏，叙事，以及出场的人与物。新视频用 attachment 指明；retry 为 failed 时只重新解析上次失败的镜头，为 all 时重新解析当前参考片。用户已说明要复刻哪些方面时用 focus 记下，之后可用 set_ref_use 修改。拆解结果是 reference 产物，文案、风格、资产、分镜和编译会按复刻的层读取它。在写任何应受参考片影响的内容之前先拆解。拆解如实描述参考片：instruction 只写需要重点看什么；用户想要的改变（动画改真人、换风格、换人物）不写进拆解，而是放到 set_ref_use、set_style 和写分镜时。剪辑后加上的图形（字卡、拼贴、对比排版）与出场分开报告。超过三分钟的视频要先由用户确认：结果会提出确认问题，用户同意后带 confirmed 再调用一次。'),
    parameters: z.object({
      attachment: z.string().trim().min(1).max(300).optional().describe('The handle shown next to the attached video in the conversation.'),
      retry: z.enum(['failed', 'all']).optional().describe('Analyse the current reference again: only the failed shots, or all of it.'),
      focus: z.array(layer).max(LAYERS.length).optional().describe('The layers the new video follows, when the person said.'),
      confirmed: z.boolean().optional().describe('The person agreed to analyse a video longer than three minutes.'),
      ...writeFields,
    }),
    kind: 'job', sideEffect: 'draft', direct: true, requires: [], produces: ['reference'], checkpoint: 'reference', keyCheckpoint: true,
    describe: (args, locale) => ({ title: label(locale, args.retry ? 'Analyse the reference again' : 'Analyse the reference video', args.retry ? '重新解析参考片' : '解析参考片') }),
    execute: async (context, args) => {
      if (!args.attachment && !args.retry) return { status: 'error', summary: 'Name the attached video ("attachment"), or retry the current reference ("retry").' }
      let mediaObjectId: string | undefined, name: string | undefined
      if (args.attachment) {
        const attachment = await context.attachment(args.attachment)
        if (!attachment) return { status: 'error', summary: `No attachment ${args.attachment} in this conversation. Handles are shown next to attached files.` }
        if (attachment.kind !== 'video') return { status: 'error', summary: `"${attachment.name}" is not a video.` }
        mediaObjectId = attachment.ref
        name = attachment.name
        const seconds = await ports.references.duration(context, attachment.ref).catch(() => undefined)
        if (seconds !== undefined && seconds > REFERENCE_CONFIRM_SECONDS && !args.confirmed) {
          const minutes = Math.ceil(seconds / 60)
          return context.locale === 'zh-Hans'
            ? { status: 'ask', question: `参考片约 ${minutes} 分钟，拆解需要较多次模型调用，会按用量计费。现在开始拆解吗？`, allowCustom: true,
              options: [{ id: 'analyze', label: '开始拆解' }, { id: 'skip', label: '先不拆解' }] }
            : { status: 'ask', question: `The reference is about ${minutes} minutes long; breaking it down takes many model calls, charged by use. Analyse it now?`, allowCustom: true,
              options: [{ id: 'analyze', label: 'Analyse it' }, { id: 'skip', label: 'Not now' }] }
        }
      }
      const workspace = await workspaceOf(context)
      const words = await attributeRequest(context, args.request, args.instruction)
      const started = await ports.references.analyze(context, workspace, {
        ...(mediaObjectId ? { mediaObjectId } : {}), ...(name ? { name } : {}), scope: args.retry === 'failed' ? 'failed' : 'all',
        ...(args.focus ? { focus: args.focus } : {}), request: words.request, ...(words.instruction ? { instruction: words.instruction } : {}), idempotencyKey: context.idempotencyKey,
        ...(context.settings?.viewing ? { detail: context.settings.viewing } : {}),
      })
      if ('problem' in started) return { status: 'error', summary: started.problem }
      return { status: 'started', summary: `The reference ${started.referenceId} is being analysed.`,
        job: { title: label(context.locale, 'Analyse the reference video', '解析参考片'), targets: [{ kind: JOB_KINDS.chain, refId: started.runId }], timeoutMs: ANALYSIS_TIMEOUT_MS } }
    },
    reconcile: async context => {
      const workspace = existingWorkspaceOf(context)
      if (!workspace) return undefined
      const accepted = await ports.references.reconcile(context, workspace, context.idempotencyKey)
      if (!accepted) return undefined
      return { status: 'succeeded', receipt: accepted, result: { status: 'started', summary: 'The analysis was recovered from its idempotency receipt.',
        job: { title: 'Reference analysis', targets: [{ kind: JOB_KINDS.chain, refId: accepted.runId }], timeoutMs: ANALYSIS_TIMEOUT_MS } } }
    },
    complete: async (context, _args, outcome): Promise<JobResult> => {
      const run = chainRunOf(outcome)
      const workspace = existingWorkspaceOf(context)
      const overview = workspace ? await ports.reader.overview(context, workspace) : undefined
      const fact = overview?.reference
      if (!fact) return { status: 'failed', summary: 'The reference could not be found; read the workspace for the current state.' }
      if (run?.status === 'cancelled') return { status: 'failed', summary: 'The analysis was cancelled before it finished.' }
      if (fact.status !== 'ready') {
        // The reference keeps the analysis's own error; a run the service lost before it could write one says why in its run.
        const runError = fact.error ? undefined : run ? (await ports.chains.outcome(context, run.refId).catch(() => undefined))?.error : undefined
        return { status: 'failed', summary: `The analysis failed: ${fact.error ?? runError ?? 'no reason was recorded'}.` }
      }
      return { status: fact.unread ? 'partial' : 'succeeded', summary: referenceSummary(fact),
        data: { reference: fact }, artifacts: [{ pack: PACK, kind: 'reference', id: fact.id, version: fact.version, label: label(context.locale, 'Reference', '参考片') }] }
    },
    cancel: async (context, _args, targets) => { for (const target of targets) await ports.chains.cancel(context, target.refId) },
  }),
  defineTool({
    name: 'set_ref_use', formerNames: ['set_reference_use'],
    description: text(
      'Record how the new video follows the reference: "focus" is the layers followed (style: the look; camera: framing, angle and movement shot by shot; structure: sections and pacing; narrative: the story and its beats; cast: who and what appears), and "cast" says, per person, place or object of the reference (ids from the state), whether it is kept, replaced by an asset of this video (its ref), or dropped; a subject\'s looks (states) follow it. Graphics the edit added are never made, so they are not decided here. Only the layers followed reach the writing tools, so a layer the person did not ask for never leaks in. Changing it makes what was written from the old choice out of date. Record it as soon as the person says what to follow or whom to replace.',
      '记录新视频怎样复刻参考片：focus 是复刻的层（style 画面风格；camera 逐镜的景别、角度与运镜；structure 段落与节奏；narrative 故事与节拍；cast 出场的人与物）；cast 对参考片中的每个人物、场景或物品（取 state 中的 id）说明沿用、替换为本片的某个资产（给出其 ref）或删去；同一主体的不同外观（状态）随主体一起决定。剪辑加上的画面包装不会生成，不在这里决定。只有复刻的层会传给写作工具，用户没要的层不会混进来。修改后，依据旧选择写成的内容会过期。用户一说明要复刻什么、替换谁，就立即记录。'),
    parameters: z.object({
      focus: z.array(layer).max(LAYERS.length).optional(),
      cast: z.array(z.object({ castId: z.string().trim().min(1).max(60), use: z.enum(['keep', 'replace', 'drop']), asset: z.string().trim().min(1).max(200).optional(), note: z.string().trim().max(400).optional() })).max(200).optional(),
      basis: z.string().trim().max(600).optional().describe('One line: whose words this rests on.'),
    }),
    kind: 'instant', sideEffect: 'draft', local: true, direct: true, requires: ['reference'], produces: ['reference'],
    execute: async (context, args) => {
      const workspace = existingWorkspaceOf(context)
      if (!workspace) return { status: 'error', summary: 'There is no reference yet; analyse one first.' }
      const saved = await ports.references.setUse(context, workspace, { ...(args.focus ? { focus: args.focus } : {}), ...(args.cast ? { cast: args.cast } : {}) })
      if ('problem' in saved) return { status: 'error', summary: saved.problem }
      return { status: 'ok', summary: referenceSummary(saved), artifacts: [{ pack: PACK, kind: 'reference', id: saved.id, version: saved.version }] }
    },
  }),
  defineTool({
    name: 'set_ref_media_use', formerNames: ['set_reference_media_use'],
    description: text(
      'Allow or stop sending clips of the reference video to the video model as reference videos, so a shot can follow its camera movement closely. The clips show the reference\'s own people and content, so the person decides.',
      '允许或停止把参考片的片段作为参考视频发给视频模型，使镜头能更贴近地复刻运镜。片段里有参考片本身的人物与内容，因此由用户决定。'),
    parameters: z.object({ on: z.boolean() }),
    kind: 'instant', sideEffect: 'draft', local: true, direct: true, personOnly: true, requires: ['reference'], produces: ['reference'],
    execute: async (context, args) => {
      const workspace = existingWorkspaceOf(context)
      if (!workspace) return { status: 'error', summary: 'There is no reference yet.' }
      const saved = await ports.references.setUse(context, workspace, { allowMediaReference: args.on })
      if ('problem' in saved) return { status: 'error', summary: saved.problem }
      return { status: 'ok', summary: `Reference clips ${args.on ? 'may now be sent to the video model; shots compiled from now on can bind them' : 'are no longer sent to the video model'}.` }
    },
  }),
  defineTool({
    name: 'read_ref', formerNames: ['read_reference'],
    description: text(
      'Read the reference breakdown as text: the given layers, or all of them, and its shots within a range. The state carries only a summary; use this when a decision needs the reference\'s details, such as which of its people to replace, or what a stretch of shots does.',
      '以文字读取参考片拆解：指定的层或全部层，以及某一范围内的镜头。state 里只有摘要；当判断需要参考片的细节时使用，例如要替换其中哪个人物，或某段镜头在做什么。'),
    parameters: z.object({ layers: z.array(layer).max(LAYERS.length).optional(), fromShot: z.number().int().positive().optional(), toShot: z.number().int().positive().optional() }),
    kind: 'instant', sideEffect: 'read', requires: [], produces: [],
    execute: async (context, args) => {
      const workspace = existingWorkspaceOf(context)
      const read = workspace ? await ports.references.read(context, workspace, args) : undefined
      if (!read) return { status: 'error', summary: 'There is no analysed reference video.' }
      return { status: 'ok', summary: referenceSummary(read.fact), data: { text: read.text, cast: read.fact.cast } }
    },
  }),
]
