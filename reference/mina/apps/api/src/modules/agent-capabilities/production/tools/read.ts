import { z } from 'zod'

import type { AgentTool } from '../../../agent-kernel/public/capability'
import { withoutCompiledPrompts, type ProductionPorts } from '../ports'
import { defineTool, existingWorkspaceOf, text } from './shared'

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
    name: 'set_target_length',
    description: text(
      'Record the total length the finished video should have, in seconds, once it is settled: the person stated it, answered your question about it, or it is the default you chose and recorded as an assumption. The script and the storyboard are written to this length. The result states how long a single shot (one generation) can be with the current video model.',
      '记录成片的总时长（秒）。在时长确定之后调用：用户明说了、回答了你的提问，或是你选用的默认值并已作为假设记下。文案和分镜都按这个时长来写。结果会给出当前视频模型下单个镜头（一次生成）的时长范围。'),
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
      'Record the frame (aspect ratio) of the video once it is settled, e.g. "9:16" for a vertical feed ad or "16:9" for landscape: the person stated it, or it follows from where the video will run. Shot videos are compiled in this frame; shots compiled before it keep theirs until compiled again. The state shows the current frame.',
      '记录成片的画幅（宽高比），例如竖屏信息流广告用 "9:16"，横屏用 "16:9"。在画幅确定后调用：用户明说了，或由投放位置决定。镜头视频按这个画幅编译；在此之前已编译的镜头保持原画幅，重新编译后才改变。state 会显示当前画幅。'),
    parameters: z.object({ aspect: z.string().trim().regex(/^\d{1,5}\s*[:x×/]\s*\d{1,5}$/).describe('Width:height, e.g. "9:16", "16:9", "1:1".'),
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
    name: 'use_attached_image',
    description: text(
      'Make an image the person attached the reference image of an asset, as it is: their product, a person, a place. Name the asset by its ref from the state, or give "name" and "type" to add a new asset for it. The image becomes that asset\'s main reference, so everything compiled afterwards uses it; nothing is generated and nothing is spent. Use it only when the person says the picture IS how something looks; when they want an image made from it or changed after it, use edit_asset_image.',
      '把用户附带的图片原样设为某个资产的参考图：他们的产品、人物或场景。用 state 里的资产标识指明资产；若是新资产，给出 name 与 type 来新增。该图片成为这个资产的主参考图，之后编译的内容都会使用它；不生成任何内容，也不消耗积分。只在用户说这张图就是某物的样子时使用；用户想依据它生成或在它上面修改时，用 edit_asset_image。'),
    parameters: z.object({
      attachment: z.string().trim().min(1).max(300).describe('The handle shown next to the attached image in the conversation.'),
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
      const bound = await ports.assets.useImage(context, (await context.workspace()) as never, { imageRef: attachment.ref,
        ...(args.asset ? { asset: args.asset } : {}), ...(args.name ? { name: args.name } : {}), ...(args.type ? { type: args.type } : {}), ...(args.description ? { description: args.description } : {}) })
      if ('problem' in bound) return { status: 'error', summary: bound.problem }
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
      const overview = withoutCompiledPrompts(await ports.reader.overview(context, workspace))
      const section = args.section ?? 'all'
      return { status: 'ok', summary: `${overview.assets.length} assets, ${overview.shots.length} shots.`,
        data: section === 'assets' ? { assets: overview.assets } : section === 'shots' ? { shots: overview.shots } : overview }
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
