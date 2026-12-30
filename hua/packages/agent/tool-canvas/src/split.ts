/** 定位与切片都使用同一份原文，位置从 1 起，结束位置不属于片段。 */
import type { Context } from '@deepseek-ai/cordis'
import { defineHuaTool, huaToolText, productionProject } from '@hua/agent-kit'
import { isWritingSession } from '@hua/documents/types'
import type { CanvasSplitResult } from '@hua/canvas'
import { invalid, readSource } from './source.ts'
import { canvasFailure, requireAgent } from './tool-utils.ts'

const string = { type: 'string', required: true } as const
const integer = { type: 'integer', required: true } as const
const point = { oneOf: [{ type: 'integer' }, { type: 'string' }] } as const
type Cut = { title: string; start: number | string; end?: number | string }
type Gap = { start: number; end: number; characters: number }
type Result = Partial<CanvasSplitResult> & { digest: string; messageSeq?: number; preview?: string; nextOffset?: number; gaps?: Gap[] }

function sliceParts(text: string, cuts: Cut[]) {
  if (!cuts.length) invalid('至少提供一段起止位置。')
  const lines = [0]
  for (const match of text.matchAll(/\r\n|[\n\r]/gu)) lines.push(match.index + match[0].length)
  function locate(point: number | string) {
    if (typeof point === 'number') {
      const offset = lines[point - 1]
      if (offset === undefined) invalid(`行号须在 1 至 ${lines.length} 之间，文末请省略 end。`)
      return offset
    }
    if (!point || point.length > 120) invalid('请使用 1 至 120 字符的唯一定位片段或行号。')
    const index = text.indexOf(point)
    if (index === -1 || text.indexOf(point, index + 1) !== -1) invalid(`「${point}」未找到或不唯一，请改用行号或更长的原文片段。`)
    return index
  }
  let cursor = 0
  let position = 1
  const gaps: Gap[] = []
  function gap(end: number) {
    if (end <= cursor) return
    const characters = Array.from(text.slice(cursor, end)).length
    gaps.push({ start: position, end: position + characters, characters })
    position += characters
  }
  const parts = cuts.map((cut, index) => {
    const title = cut.title.trim()
    const start = locate(cut.start)
    const end = cut.end === undefined ? text.length : locate(cut.end)
    if (!title || title.length > 200 || start < cursor || end <= start || !text.slice(start, end).trim()) {
      invalid(`第 ${index + 1} 段无效。标题须为 1 至 200 字符，正文非空，各段须按原文顺序且不能重叠。`)
    }
    gap(start)
    cursor = end
    const body = text.slice(start, end)
    position += Array.from(body).length
    return { title, text: body }
  })
  gap(text.length)
  return { parts, gaps }
}

/** 仅在提交分段时写入，分页定位不会创建或选中画布。 */
export function splitTool(ctx: Context) {
  return defineHuaTool({
    name: 'split_text_to_canvases',
    description: '把长文本按指定位置逐字拆到本工作区，每段一张画布、一个文本节点，返回画布、可用 undo_edit 撤销的 batchId 和未覆盖的字符区间（从 1 起，左闭右开）。先读原文确定切分点，省略 parts 可分页定位。遇到 existing 先列出现有画布，询问更新还是另建，copyOnly 为 true 时只能另建，用户同意后再传 decision。',
    hua: { sideEffect: 'draft', kind: 'instant', produces: ['canvas', 'canvas-node'] },
    parameters: {
      source: {
        type: 'object', required: true, additionalProperties: false,
        properties: {
          kind: { ...string, enum: ['message', 'attachment', 'file', 'work'] },
          id: { type: 'string', description: '依次为无需 ID、本会话文字附件的附件 ID、媒体 ID 或唯一文件名、工作区文件路径、文字创作 scriptId。' },
          messageSeq: { type: 'integer', description: '用户消息序号，默认取最近一条消息，附件按本会话查找。确认或翻页时沿用返回值。' },
          documentId: { type: 'string', description: '作品默认读取原文，也可指定已采用稿件的 documentId。' },
          version: { type: 'integer', description: '从作品交接定稿时，传入对应的 documentId 和 version，版本变化后停止。' },
        },
      },
      offset: { type: 'integer', description: '预览起点，首次省略，然后用 nextOffset。' },
      digest: { type: 'string', description: '翻页或提交时原样传回预览的 digest，防止原文改变。' },
      parts: {
        type: 'array', description: '每段给出标题、起点和不包含的终点。用从 1 开始的行号或唯一原文短片段的开头定位，最后一段至文末可省略 end。',
        items: { type: 'object', additionalProperties: false, properties: { title: string, start: { ...point, required: true }, end: point } },
      },
      decision: {
        type: 'object', additionalProperties: false,
        properties: { batchId: string, action: { ...string, enum: ['update', 'copy'] } },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          digest: string, messageSeq: { type: 'integer' }, preview: { type: 'string' }, nextOffset: { type: 'integer' },
          batchId: { type: 'string' }, status: { type: 'string' }, copyOnly: { type: 'boolean' },
          gaps: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { start: integer, end: integer, characters: integer } } },
          canvases: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { canvasId: string, nodeId: { type: 'string' }, title: string } } },
        },
      },
      render: (_args, value: Result) => huaToolText(JSON.stringify(value)),
      presentationMeta: (_args, value: Result) => value.canvases && value.status && value.gaps
        ? { schema: 'hua.canvas.split.v1', version: 1, status: value.status, canvases: value.canvases, gaps: value.gaps, ...(value.copyOnly && { copyOnly: true }) }
        : null,
    },
    async execute(args, exec): Promise<Result> {
      const { session } = requireAgent(exec.agent)
      const projectId = isWritingSession(session.id) && args.source.kind === 'work'
        ? productionProject(ctx, session) : ctx.canvas.projectForSession?.(session.id, session.header.cwd)
      if (!projectId || !ctx.canvas.splitText) invalid('请在已登记工作区的对话中拆分。')
      const { text, sourceKey, ...receipt } = await readSource(ctx, exec, projectId, args.source)
      exec.signal.throwIfAborted()
      if (args.digest !== undefined && args.digest !== receipt.digest) invalid('原文已变化，请重新读取后定位。')
      if (!args.parts) {
        const offset = args.offset ?? 0
        if (args.decision || offset < 0 || offset >= text.length) invalid('请传入有效预览起点，确认时须提供分段。')
        let end = Math.min(text.length, offset + 8000)
        if (end < text.length && /[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end--
        return { ...receipt, preview: text.slice(offset, end), ...(end < text.length && { nextOffset: end }) }
      }
      if (args.offset !== undefined) invalid('提交分段时请省略预览起点。')
      const { parts, gaps } = sliceParts(text, args.parts)
      try {
        const batch = ctx.canvas.splitText({ projectId, sourceKey, digest: receipt.digest, parts,
          ...(args.decision && { decision: args.decision }) }, { author: 'agent', sessionId: session.id, callId: exec.rootCallId })
        return { ...receipt, ...batch, gaps }
      } catch (error) {
        throw canvasFailure(error, ctx.logger('hua-tool-canvas'), exec.name)
      }
    },
  })
}
