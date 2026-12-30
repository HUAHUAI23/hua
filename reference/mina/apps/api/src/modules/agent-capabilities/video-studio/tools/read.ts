import { z } from 'zod'

import type { AgentTool } from '../../../agent-kernel/public/capability'
import { digest } from '../../../agent-kernel/public/execution-identity'
import { recordAdoption, visualInputs } from '../visual-inputs'
import { withoutCompiledPrompts, type ProductionPorts } from '../ports'
import { defineTool, existingWorkspaceOf, label, text } from './shared'

const STANDARD_FRAMES = ['21:9', '16:9', '3:2', '4:3', '1:1', '3:4', '2:3', '9:16', '9:21']
const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a
/**
 * A frame written as pixels or with another separator (1080:2132, 1920x1080) is read as the ratio it
 * means: reduced when that stays small, else the nearest standard frame. Only a zero side is refused.
 */
export const frameOf = (written: string): { aspect: string; nearest: boolean } | undefined => {
  const [width, height] = written.split(/\s*[:x×/]\s*/).map(Number)
  if (!width || !height) return undefined
  const divisor = gcd(width, height), w = width / divisor, h = height / divisor
  if (w <= 99 && h <= 99) return { aspect: `${w}:${h}`, nearest: false }
  const ratio = Math.log(width / height)
  const aspect = STANDARD_FRAMES.reduce((best, frame) => {
    const [a, b] = frame.split(':').map(Number) as [number, number]
    const [c, d] = best.split(':').map(Number) as [number, number]
    return Math.abs(Math.log(a / b) - ratio) < Math.abs(Math.log(c / d) - ratio) ? frame : best
  })
  return { aspect, nearest: true }
}

export const readTools = (ports: ProductionPorts): AgentTool[] => [
  defineTool({
    name:'compare_adaptation',
    description:text('Check a script or storyboard passage against original excerpts and the current goal. Omit comparisons to list source handles. The report records creative differences and unknowns. It grants no approval.',
      '把文案或分镜与当前目标及原文逐段对照。省略 comparisons 可查原始消息和文件标识。报告区分引文、改编选择与疑问，不授予批准。'),
    parameters:z.object({
      kind:z.enum(['script','storyboard']).default('script'),
      version:z.number().int().positive().optional(),
      comparisons:z.array(z.object({
        handle:z.string().max(300),offset:z.number().int().nonnegative(),quote:z.string().min(1).max(600),
        passageOffset:z.number().int().nonnegative(),passage:z.string().min(1).max(600),
        interpretation:z.string().max(800),uncertainty:z.string().max(500).optional(),
      })).max(16).default([]),
      visualEvidence:z.array(z.object({handle:z.string(),observed:z.string().max(800),interpretation:z.string().max(800)})).max(8).optional(),
    }),
    kind:'instant',sideEffect:'read',requires:[],produces:[],
    execute:async(context,args)=>{
      const sources=await context.sourceContext?.()
      const workspace=existingWorkspaceOf(context)
      const basis={goal:sources?.goal,objectiveKey:context.objectiveKey,handles:sources?.handles,messages:sources?.messages}
      if(!workspace || !args.comparisons.length && !args.visualEvidence?.length)
        return {status:'ok',summary:'Current task source index. Offsets are UTF-16, zero based.',data:basis}
      const current=await ports.reader.document(context,workspace,args.kind,{offset:0,limit:1,version:args.version})
      if(!current) return {status:'error',summary:'Requested document version not found.'}
      const comparisons=[]
      for(const claim of args.comparisons){
        const source=await context.sourceRange?.({handle:claim.handle,offset:claim.offset,limit:claim.quote.length})
        const written=await ports.reader.document(context,workspace,args.kind,{version:current.version,offset:claim.passageOffset,limit:claim.passage.length})
        comparisons.push({...claim,sourceMatched:source?.text===claim.quote,passageMatched:written?.text===claim.passage})
      }
      const visuals=await Promise.all((args.visualEvidence??[]).map(async item=>{
        const image=await context.attachment(item.handle)
        return {...item,mediaObjectId:image?.kind==='image'?image.ref:undefined,by:'model',verified:false}
      }))
      const data={...basis,kind:args.kind,version:current.version,currentVersion:current.currentVersion,comparisons,visuals}
      return {status:'ok',summary:'Only literal source and passage matches were checked. Visual observations, differences and uncertainties are model assessments.',data}
    },
  }),
  defineTool({
    name: 'set_target_length',
    description: text(
      'Record a target length in seconds and its source. A stated limit, an approximate goal and a working assumption carry different authority. The result includes the video model’s allowed range for one generation.',
      '记录目标时长（秒）及依据。用户明示的限制、近似目标与工作假设的约束程度不同。结果包含当前视频模型一次生成可用的时长范围。'),
    parameters: z.object({ seconds: z.number().int().min(3).max(3_600), basis: z.string().trim().min(1).max(400).describe('One line: where this length comes from.') }),
    kind: 'instant', sideEffect: 'draft', local: true, requires: [], produces: [],
    execute: async (context, args) => {
      const workspace = (await context.workspace()) as never
      await ports.workspaces.setTargetLength(context, workspace, args.seconds)
      const video = (await ports.reader.overview(context, workspace)).video
      return { status: 'ok', summary: `Target length is ${args.seconds}s.${video?.minSeconds !== undefined && video.maxSeconds !== undefined
        ? ` With ${video.model} one shot (one generation, which may hold several cuts) runs ${video.minSeconds}–${video.maxSeconds}s; how many shots the length takes and how long each runs is decided when the storyboard is written.` : ''}` }
    },
  }),
  defineTool({
    name: 'set_frame',
    description: text(
      'Record the video aspect ratio and its basis. It applies to new compilations. Existing shots keep their compiled frame until recompiled. The state shows the current setting.',
      '记录成片画幅（宽高比）及依据，作用于后续编译。已经编译的镜头保留原画幅，直至重新编译。state 显示当前设置。'),
    parameters: z.object({ aspect: z.string().trim().regex(/^\d{1,5}\s*[:x×/]\s*\d{1,5}$/).describe('Width and height as positive integers separated by a colon.'),
      basis: z.string().trim().min(1).max(400).describe('One line: where this frame comes from.') }),
    kind: 'instant', sideEffect: 'draft', local: true, requires: [], produces: [],
    execute: async (context, args) => {
      const frame = frameOf(args.aspect)
      if (!frame) return { status: 'error', summary: `${args.aspect} is not a frame: both sides must be above zero.` }
      const workspace = (await context.workspace()) as never
      await ports.workspaces.setFrame(context, workspace, frame.aspect)
      const overview = await ports.reader.overview(context, workspace)
      const compiled = overview.shots.filter(shot => shot.target).length
      const read = frame.aspect === args.aspect ? '' : ` (${args.aspect} was read as ${frame.aspect}${frame.nearest ? ', the nearest standard frame' : ''})`
      return { status: 'ok', summary: `Frame is ${frame.aspect}${read}.${compiled ? ` ${compiled} shots were compiled before this and keep their frame until compiled again.` : ''}` }
    },
  }),
  defineTool({
    // The person's own decision: their references go to the provider for review. Run from the
    // workspace (the generation settings, or the notice a refused shot raises), never by the model.
    name: 'set_real_person_mode',
    description: text(
      'Switch real-person mode of this video: when on, the reference pictures of a shot are registered with the video provider before the video is made, which providers require for a real person\'s face. The person decides this.',
      '开关本视频的真人模式：开启后，镜头的参考图会先在视频服务商处完成真人素材备案再生成视频，服务商对真人面部有此要求。由用户决定。'),
    parameters: z.object({ on: z.boolean() }),
    kind: 'instant', sideEffect: 'draft', local: true, direct: true, personOnly: true, requires: [], produces: [],
    execute: async (context, args) => {
      const workspace = (await context.workspace()) as never
      await ports.workspaces.setRealPersonMode(context, workspace, args.on)
      const refused = (await ports.reader.overview(context, workspace)).shots.filter(shot => shot.rejection === 'real_person')
      return { status: 'ok', summary: `Real-person mode is ${args.on ? 'on' : 'off'}.${args.on && refused.length ? ` Shots refused for a real person's face can now be rendered again: ${refused.map(shot => `#${shot.index} ${shot.id}`).join(', ')}.` : ''}` }
    },
  }),
  defineTool({
    name: 'use_attached_image', inputQuestion: true,
    description: text(
      'Adopt an attachment unchanged as the main reference of an asset state. An existing asset or state has a ref. A new asset needs a name and type. The person determines the target, use and any replacement. Original adoption spends no credits. Using a picture as input to edit_asset_image does not select it as the primary.',
      '将用户指定的附件原样用作资产状态的主参考图。已有资产或状态有对应标识，新资产需要名称和类型。归属、用途及是否替换已有主图由用户决定。原样采用不消耗积分。作为 edit_asset_image 的改图依据不代表同意替换主图。'),
    parameters: z.object({
      attachment: z.string().trim().min(1).max(300).describe('The handle shown next to the attached image in the conversation.'),
      useQuote: z.string().trim().min(1).max(4000).optional().describe('Full latest user message explicitly assigning this attachment as the main reference, unchanged. Unclear use or replacement requires a choice.'),
      asset: z.string().trim().min(1).max(200).optional().describe('Ref of an existing asset or asset state.'),
      name: z.string().trim().min(1).max(160).optional().describe('Name of a new asset, when none exists for this image.'),
      type: z.enum(['character', 'scene', 'prop']).optional().describe('Type of the new asset.'),
      description: z.string().trim().max(2_000).optional().describe('What the new asset is, from what the person said.'),
    }),
    kind: 'instant', sideEffect: 'draft', local: true, requires: [], produces: ['assets'],
    execute: async (context, args) => {
      const attachment = await context.attachment(args.attachment)
      if (!attachment) return { status: 'error', summary: `No attachment ${args.attachment} in this conversation. Handles are shown next to attached files.` }
      if (attachment.kind !== 'image') return { status: 'error', summary: `"${attachment.name}" is not an image.` }
      const workspace = (await context.workspace()) as never
      const words = await context.latestInput?.()
      const explicit = words && args.useQuote && words.text.trim() === args.useQuote ? words : undefined
      let evidence: { message: string } | { gate: string } | undefined = explicit?.images.includes(args.attachment) ? { message: explicit.id } : undefined
      if (!evidence) {
        const target = args.asset ?? args.name
        if (!target) return { status: 'error', summary: 'The intended asset or state is unclear. Nothing was replaced.' }
        const view = await ports.reader.overview(context, workspace)
        const matches = view.assets.filter(asset => args.asset
          ? asset.ref === target || asset.states.some(state => state.ref === target) : asset.name === target)
        const match = matches[0]
        if (matches.length > 1 || args.asset && !match) return { status: 'error', summary: 'A unique current asset state is required. Nothing was replaced.' }
        const subject = JSON.stringify({ ref: args.asset ?? match?.ref,
          key: digest([workspace, args.attachment, attachment.ref, target, args.type, match?.ref, match?.sourceDigest, match?.mediaDigest]) })
        // A clarification may refer to the previous message's image without
        // attaching it again. A different image, state or primary changes the subject.
        if (explicit?.question?.tool === 'use_attached_image' && explicit.question.subject === subject) {
          evidence = { message: explicit.id }
        } else {
          const answer = await context.answeredQuestion?.(subject)
          if (!answer) return { status: 'ask', subject, question: label(context.locale,
            `Use "${attachment.name}" unchanged as the main image for ${match?.name ?? target} (${target})?`,
            `将「${attachment.name}」原样用作「${match?.name ?? target}」（${target}）的主参考图吗？`),
            options: [{ id: 'use', label: label(context.locale, 'Use this image', '采用这张图') },
              { id: 'keep', label: label(context.locale, 'Leave unchanged', '保持现状') }] }
          if (answer.optionId !== 'use') return { status: 'ok', summary: 'The person kept the current state. Nothing was bound.' }
          evidence = { gate: answer.gateId }
        }
      }
      const bound = await ports.assets.useImage(context, workspace, { imageRef: attachment.ref,
        ...(args.asset ? { asset: args.asset } : {}), ...(args.name ? { name: args.name } : {}), ...(args.type ? { type: args.type } : {}), ...(args.description ? { description: args.description } : {}) })
      if ('problem' in bound) return { status: 'error', summary: bound.problem }
      if (bound.selection) {
        const adoption = { ref: bound.stateRef, selection: bound.selection, ...evidence, attachment: args.attachment,
          ...(bound.picture ? { picture: bound.picture } : {}) }
        await context.updatePackState?.(data => recordAdoption(data, adoption))
      }
      return { status: 'ok', summary: `"${attachment.name}" is now the reference image of ${bound.assetName} (${bound.stateRef})${bound.created ? ', a new asset' : ''}.`,
        artifacts: [{ pack: 'production', kind: 'assets' }] }
    },
  }),
  defineTool({
    name: 'read_workspace',
    description: text(
      'Read the full, current facts of the workspace: every asset with its states and image counts, every shot with its status, failure reason and video, the documents and the final cut. The state already carries a compact version; use this when a list there was cut short or a decision needs every row.',
      '读取工作区完整的当前事实：全部资产及其状态与图片数量，全部镜头及其状态、失败原因与视频，各文档与成片。state 里已有精简版；当其中的列表被截断，或判断需要逐行信息时使用。'),
    parameters: z.object({ section: z.enum(['all', 'assets', 'shots']).optional() }),
    kind: 'instant', sideEffect: 'read', requires: [], produces: [],
    execute: async (context, args) => {
      const workspace = existingWorkspaceOf(context)
      if (!workspace) return { status: 'ok', summary: 'The workspace does not exist yet; nothing has been written.' }
      const current = await ports.reader.overview(context, workspace)
      const overview = withoutCompiledPrompts(current)
      const section = args.section ?? 'all'
      if (overview.imagePlan?.remaining === 0 && !overview.imagePlan.issues.length) delete overview.imagePlan
      const gaps = visualInputs(current, context).filter(item => !item.available
        && (item.ref === item.state || item.decisions.length > 0)).map(item => ({
        ref: item.ref, phase: item.phase, decisions: item.decisions.map(choice => ({ scope: choice.scope, decision: choice.decision })),
      }))
      const visual = gaps.length ? { visualGaps: gaps } : {}
      return { status: 'ok', summary: `${overview.assets.length} assets, ${overview.shots.length} shots.`,
        data: section === 'assets' ? { assets: overview.assets, ...visual, ...(overview.imagePlan ? { imagePlan: overview.imagePlan } : {}) } : section === 'shots' ? { shots: overview.shots } : { ...overview, ...visual } }
    },
  }),
  defineTool({
    name: 'read_document',
    description: text(
      'Read a range of the script or the storyboard as it is now, including any edit the person made, or as it was in an earlier "version". Returns up to "limit" characters from "offset" and the total length; a read from the start also lists the latest versions, who made each and when. Use it when a decision depends on the wording, or to find which earlier version the person means; the writing tools read the documents themselves and do not need them passed in.',
      '读取文案（script）或分镜（storyboard）当前内容的一段，包含用户做过的任何修改；也可以用 version 读取较早的版本。返回从 offset 起至多 limit 个字符及总长度；从开头读取时还会列出最近的版本、每版由谁改、何时改。当判断取决于具体措辞，或要确认用户说的是哪一个旧版本时使用；各写作工具会自行读取文档，不需要你把正文传给它们。'),
    parameters: z.object({ kind: z.enum(['script', 'storyboard']), version: z.number().int().min(1).optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().max(6_000).optional() }),
    kind: 'instant', sideEffect: 'read', requires: [], produces: [],
    execute: async (context, args) => {
      const workspace = existingWorkspaceOf(context)
      const offset = args.offset ?? 0
      const document = workspace ? await ports.reader.document(context, workspace, args.kind, { offset, limit: args.limit ?? 3_000, version: args.version, history: offset === 0 }) : undefined
      if (!document) return { status: 'error', summary: `There is no ${args.kind} yet.` }
      // An earlier version says so in the summary, so it is never taken for the current one.
      const which = document.version === document.currentVersion ? `v${document.version}` : `v${document.version} (an earlier version; the current one is v${document.currentVersion})`
      return { status: 'ok', summary: `${args.kind} ${which}, characters ${offset}–${offset + document.text.length} of ${document.totalCharacters}.`,
        data: { version: document.version, currentVersion: document.currentVersion, text: document.text, totalCharacters: document.totalCharacters,
          ...(document.versions ? { versions: document.versions } : {}) } }
    },
  }),
]
