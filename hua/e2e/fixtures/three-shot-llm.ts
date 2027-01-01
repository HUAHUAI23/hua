import { createServer } from 'node:http'
import { THREE_SHOT_VIDEO_MODEL_KEY } from './three-shot-video-chain.ts'

/** Canonical ~200-character Chinese story prompt for the M2 "Three-Shot Short" demo script. */
export const THREE_SHOT_STORY_PROMPT =
  '雨夜的老港口雾气弥漫，霓虹灯牌在湿漉漉的石板路上拉出暖橙色倒影。身穿黄色雨衣的少女林岚提着一只发光的旧铜灯笼，独自走到木质栈桥尽头。镜头一：远景俯拍雨夜老港口，林岚提灯踏上栈桥，细雨打在灯罩上泛起微光。镜头二：中景跟拍林岚停下脚步，抬头望向浓雾深处缓缓亮起的两盏船灯，铜灯笼在她身侧轻轻摇晃。镜头三：近景特写林岚收紧雨衣领口、露出坚定的微笑，一艘木船破雾靠岸，灯火映亮她的双眼。'

/** Canonical user turns corresponding to steps 2–8 of `hua/docs/demos/three-shot-short.md`. */
export const THREE_SHOT_PROMPTS = {
  extractAssets: `${THREE_SHOT_STORY_PROMPT}\n请根据这段文案先抽取角色和场景资产，并为资产生成参考图。`,
  confirmAssetImages: '同意，继续生成角色和场景资产图',
  writeStoryboard: '请基于以上资产撰写三镜头分镜文档。',
  generateShotImages: '按修改后的分镜生成三个镜头的首帧图片。',
  generateShotVideos: '基于三张首帧生成三段视频，第 2 镜接续第 1 镜的尾帧，第 3 镜接续第 2 镜的尾帧。',
  verifyShot2Version: '我刚刚手动替换了第 2 镜的生效版本，请确认现在第 2 镜使用的是哪个版本。',
} as const

/** Minimal Anthropic Messages content block inspected by scripted responders. */
export interface ScriptedMessageBlock {
  readonly type: string
  readonly text?: string
  readonly name?: string
  readonly id?: string
  readonly tool_use_id?: string
  readonly input?: Record<string, unknown>
  readonly is_error?: boolean
  readonly content?: string | readonly ScriptedMessageBlock[]
}

/**
 * @param blocks - 模拟模型收到的消息。
 * @param tools - 只有不带工具的写作请求可以整理人物。
 * @param drafts - 灯塔故事的逐集稿件，每集第二行是林岚的原文证据。
 * @returns 命中整理指令和对应稿件时返回原稿及人物回复。
 */
export function lighthouseCharacters(blocks: readonly ScriptedMessageBlock[], tools: readonly string[], drafts: readonly string[]) {
  if (tools.length) return
  const request = blocks.find(block => block.type === 'text' && block.text?.includes('"instruction":"Extract only named story characters'))
  const source = drafts.find(text => request?.text?.includes('"source":' + JSON.stringify(text)))
  if (!source) return
  const reply = '- ' + JSON.stringify({
    name: '林岚', goal: '', personality: '', relationships: '', address: '', quote: source.split('\n')[1],
  })
  return { source, reply }
}

/** Tool invocation emitted by a scripted LLM responder. */
export interface ScriptedToolCall {
  readonly name: string
  readonly input: Record<string, unknown>
}

/** Return type for a scripted LLM responder: plain assistant text or a single tool call. */
export type ScriptedLlmReply = string | ScriptedToolCall

/** Assistant text released piece by piece, for tests that observe a reply while it is written. */
export interface ScriptedTextStream {
  readonly thinking?: string
  readonly chunks: AsyncIterable<string>
}

/** Optional context overrides for `resolveThreeShotReply` when testing isolated steps. */
export interface ResolveThreeShotOptions {
  /** Explicit Shot 2 node ID for Step 8 version-awareness verification. */
  readonly shot2NodeId?: string
}

/** Options for starting a scripted Anthropic Messages SSE loopback server. */
export interface ScriptedLlmServerOptions {
  readonly apiKey: string
  readonly defaultReply?: string
  readonly resolveOptions?: ResolveThreeShotOptions
}

/** Running loopback Anthropic Messages SSE mock server. */
export interface ScriptedLlmServer {
  readonly port: number
  readonly baseURL: string
  readonly close: () => Promise<void>
}

const IMAGE_MODEL_KEY = 'image/openai/gpt-image-1'
const FACTS_CHANGES_HEADER = 'Canvas changes since the last facts update:'
const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

interface ToolInvocation {
  readonly index: number
  readonly name: string
  readonly id?: string
  readonly input?: Record<string, unknown>
  readonly resultIndex?: number
  readonly ok: boolean
  readonly failed: boolean
  readonly text: string
}

interface KnownNode {
  readonly id: string
  readonly type: string
  readonly title: string
}

interface VersionSelectionFact {
  readonly nodeId: string
  readonly summary: string
}

type GenerationOutcome =
  | { readonly state: 'rejected' }
  | { readonly state: 'failed' }
  | { readonly state: 'pending'; readonly taskId?: string }
  | { readonly state: 'needs_status'; readonly taskId: string }
  | { readonly state: 'succeeded'; readonly taskId?: string; readonly mediaIds: readonly string[] }

function flattenBlocks(messages: readonly { readonly content: string | readonly ScriptedMessageBlock[] }[]): ScriptedMessageBlock[] {
  return messages.flatMap(({ content }) =>
    typeof content === 'string' ? [{ type: 'text', text: content }] : [...content],
  )
}

function blockText(block: ScriptedMessageBlock): string {
  if (typeof block.text === 'string') return block.text
  if (typeof block.content === 'string') return block.content
  if (Array.isArray(block.content)) return block.content.map(item => item.text ?? '').join('')
  return ''
}

function isFactsBlock(block: ScriptedMessageBlock): boolean {
  if (block.type !== 'text' || typeof block.text !== 'string') return false
  return block.text.startsWith(FACTS_CHANGES_HEADER) || block.text.startsWith('Canvas overview:')
}

/** 按调用 ID 配对会话中的工具请求与结果，供脚本应答和重启回放检查。 */
export function collectInvocations(blocks: readonly ScriptedMessageBlock[]): ToolInvocation[] {
  const invocations: Array<{
    index: number
    name: string
    id?: string
    input?: Record<string, unknown>
    resultIndex?: number
    result?: ScriptedMessageBlock
  }> = []

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    if (!block) continue
    if (block.type === 'tool_use' && typeof block.name === 'string') {
      invocations.push({
        index: i,
        name: block.name,
        ...(block.id !== undefined ? { id: block.id } : {}),
        ...(block.input !== undefined ? { input: block.input } : {}),
      })
      continue
    }
    if (block.type === 'tool_result') {
      const target = block.tool_use_id
        ? invocations.findLast(item => item.id === block.tool_use_id && item.result === undefined)
        : invocations.findLast(item => item.result === undefined)
      if (target) {
        target.resultIndex = i
        target.result = block
      }
    }
  }

  return invocations.map(item => ({
    index: item.index,
    name: item.name,
    ...(item.id !== undefined ? { id: item.id } : {}),
    ...(item.input !== undefined ? { input: item.input } : {}),
    ...(item.resultIndex !== undefined ? { resultIndex: item.resultIndex } : {}),
    ok: item.result !== undefined && item.result.is_error !== true,
    failed: item.result !== undefined && item.result.is_error === true,
    text: item.result ? blockText(item.result) : '',
  }))
}

function parseCanvasReadJson(text: string): { readonly canvasId: string; readonly nodes: readonly KnownNode[] } | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    const record = parsed as { canvasId?: unknown; nodes?: unknown }
    if (typeof record.canvasId !== 'string' || !new RegExp(`^${UUID_PATTERN}$`).test(record.canvasId)) return undefined
    const nodes: KnownNode[] = []
    if (Array.isArray(record.nodes)) {
      for (const entry of record.nodes) {
        if (typeof entry !== 'object' || entry === null) continue
        const node = entry as { id?: unknown; type?: unknown; title?: unknown }
        if (typeof node.id === 'string' && typeof node.type === 'string' && typeof node.title === 'string') {
          nodes.push({ id: node.id, type: node.type, title: node.title })
        }
      }
    }
    return { canvasId: record.canvasId, nodes }
  } catch {
    // Non-JSON tool_result text is ignored.
    return undefined
  }
}

function extractAddedNodes(invocations: readonly ToolInvocation[]): KnownNode[] {
  const nodes: KnownNode[] = []
  const pattern = new RegExp(`^(${UUID_PATTERN}) \\[(image_generation|video_generation|text)\\] ?([^:\\n]*)`, 'gm')
  for (const inv of invocations) {
    if (inv.name !== 'canvas_add_nodes' || !inv.ok) continue
    for (const match of inv.text.matchAll(pattern)) {
      const id = match[1]
      const type = match[2]
      const title = (match[3] ?? '').trim()
      if (id && type && !nodes.some(existing => existing.id === id)) {
        nodes.push({ id, type, title })
      }
    }
  }
  return nodes
}

function extractLatestCanvasRead(invocations: readonly ToolInvocation[]): { readonly canvasId: string; readonly nodes: readonly KnownNode[] } | undefined {
  for (const inv of invocations.toReversed()) {
    if (inv.name !== 'canvas_read' || !inv.ok) continue
    const parsed = parseCanvasReadJson(inv.text)
    if (parsed) return parsed
  }
  return undefined
}

function extractAssetRefs(invocations: readonly ToolInvocation[]): { readonly charRef?: string; readonly sceneRef?: string } {
  let charRef: string | undefined
  let sceneRef: string | undefined

  for (const inv of invocations) {
    if (!inv.ok) continue
    if (inv.name === 'create_asset') {
      const charMatch = /已保存角色\s+([^\s。]+)/.exec(inv.text)
      if (charMatch?.[1]) charRef = charMatch[1]
      const sceneMatch = /已保存场景\s+([^\s。]+)/.exec(inv.text)
      if (sceneMatch?.[1]) sceneRef = sceneMatch[1]
    } else if (inv.name === 'asset_list') {
      const charMatch = /(@[^\s；。]+)\s+林岚/.exec(inv.text)
      if (charMatch?.[1]) charRef = charMatch[1]
      const sceneMatch = /(@[^\s；。]+)\s+雨夜老港口/.exec(inv.text)
      if (sceneMatch?.[1]) sceneRef = sceneMatch[1]
    }
  }

  return {
    ...(charRef !== undefined ? { charRef } : {}),
    ...(sceneRef !== undefined ? { sceneRef } : {}),
  }
}

function isRejectionText(text: string): boolean {
  return /reject|denied|declined|HUA_SPEND_NOT_APPROVED|拒绝|取消/i.test(text)
}

function parseMediaIds(raw: string): string[] {
  const matches = raw.match(new RegExp(UUID_PATTERN, 'g'))
  return matches ? [...matches] : []
}

/** 依据本次调用后的回执、查询结果和唤醒消息确定生成结果。 */
export function resolveGenerationOutcome(
  inv: ToolInvocation,
  blocks: readonly ScriptedMessageBlock[],
  invocations: readonly ToolInvocation[],
  nextGenIndex: number,
): GenerationOutcome {
  if (inv.failed) {
    return isRejectionText(inv.text) ? { state: 'rejected' } : { state: 'failed' }
  }
  if (!inv.ok || inv.resultIndex === undefined) {
    return { state: 'pending' }
  }
  if (isRejectionText(inv.text)) {
    return { state: 'rejected' }
  }

  const headerMatch = new RegExp(`^(${UUID_PATTERN}) \\[([a-z_]+)\\]`, 'i').exec(inv.text.trim())
  const taskId = headerMatch?.[1]
  const initialStatus = headerMatch?.[2]?.toLowerCase()

  if (initialStatus === 'failed' || initialStatus === 'cancelled' || initialStatus === 'unknown') {
    return { state: 'failed' }
  }

  // Read check_task results for this taskId first.
  if (taskId) {
    const statusInv = invocations.findLast(
      item => item.name === 'check_task' && item.index > inv.index && item.input?.taskId === taskId,
    )
    if (statusInv?.failed) return { state: 'failed' }
    if (statusInv?.ok) {
      const statusHeader = new RegExp(`^${taskId} \\[([a-z_]+)\\]\\s*(.*)$`, 'i').exec(statusInv.text.trim())
      const status = statusHeader?.[1]?.toLowerCase()
      if (status === 'failed' || status === 'cancelled' || status === 'unknown') return { state: 'failed' }
      if (status === 'succeeded') {
        const mediaIds = parseMediaIds(statusHeader?.[2] ?? '')
        if (mediaIds.length > 0) return { state: 'succeeded', taskId, mediaIds }
      }
    }
  }

  // Check hua-agent-wake notifications arriving after this tool_result and before the next generation call.
  for (let i = inv.resultIndex + 1; i < nextGenIndex; i += 1) {
    const block = blocks[i]
    if (!block || block.type !== 'text' || typeof block.text !== 'string' || isFactsBlock(block)) continue
    if (/生成失败|生成已取消|提交结果未决/.test(block.text)) {
      return { state: 'failed' }
    }
    const wakeMatch = /生成成功。媒体 ID：([^\n]+)/.exec(block.text)
    if (wakeMatch?.[1]) {
      const mediaIds = parseMediaIds(wakeMatch[1])
      if (mediaIds.length > 0) {
        return { state: 'succeeded', ...(taskId ? { taskId } : {}), mediaIds }
      }
    }
  }

  // If generate_image/generate_video itself returned [succeeded] with media IDs inline, accept them;
  // if it returned [succeeded] without media IDs (standard tool-generate render), query check_task.
  if (initialStatus === 'succeeded') {
    const rest = inv.text.slice(headerMatch?.[0].length ?? 0)
    const inlineIds = parseMediaIds(rest)
    if (inlineIds.length > 0) {
      return { state: 'succeeded', ...(taskId ? { taskId } : {}), mediaIds: inlineIds }
    }
    if (taskId) {
      return { state: 'needs_status', taskId }
    }
  }

  return { state: 'pending', ...(taskId ? { taskId } : {}) }
}

function findPromptIndex(blocks: readonly ScriptedMessageBlock[], prompt: string): number {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]
    if (!block || block.type !== 'text' || typeof block.text !== 'string' || isFactsBlock(block)) continue
    if (block.text.includes(prompt)) return i
  }
  return -1
}

function extractVersionSelectionFacts(blocks: readonly ScriptedMessageBlock[]): VersionSelectionFact[] {
  const facts: VersionSelectionFact[] = []
  const linePattern = new RegExp(`^- Changed node (${UUID_PATTERN}) field mediaView to (.+)\\.$`, 'gm')
  for (const block of blocks) {
    if (block.type !== 'text' || typeof block.text !== 'string') continue
    if (!block.text.startsWith(FACTS_CHANGES_HEADER)) continue
    for (const match of block.text.matchAll(linePattern)) {
      const nodeId = match[1]
      const summary = match[2]?.trim()
      if (nodeId && summary) {
        facts.push({ nodeId, summary })
      }
    }
  }
  return facts
}

function orderVideoNodes(nodes: readonly KnownNode[]): KnownNode[] {
  const videos = nodes.filter(node => node.type === 'video_generation')
  const shot1 = videos.find(node => node.title === '镜头一视频')
  const shot2 = videos.find(node => node.title === '镜头二视频')
  const shot3 = videos.find(node => node.title === '镜头三视频')
  if (shot1 && shot2 && shot3) return [shot1, shot2, shot3]
  return videos
}

function resolveShot2NodeId(
  invocations: readonly ToolInvocation[],
  options: ResolveThreeShotOptions,
): string | undefined {
  if (options.shot2NodeId) return options.shot2NodeId
  const latestRead = extractLatestCanvasRead(invocations)
  const knownNodes = latestRead ? latestRead.nodes : extractAddedNodes(invocations)
  const videoNodes = orderVideoNodes(knownNodes)
  const shot2Video = videoNodes.find(node => node.title === '镜头二视频') ?? videoNodes[1]
  if (shot2Video) return shot2Video.id
  const imageNodes = knownNodes.filter(node => node.type === 'image_generation')
  const shot2Image = imageNodes.find(node => node.title === '镜头二首帧')
  if (shot2Image) return shot2Image.id
  return undefined
}

function findGenCallsForNode(
  invocations: readonly ToolInvocation[],
  toolName: 'generate_image' | 'generate_video',
  nodeId: string,
  fallbackOrdinal: number,
): ToolInvocation[] {
  const calls = invocations.filter(inv => inv.name === toolName)
  const matchedByInput = calls.filter(inv => inv.input?.nodeId === nodeId)
  if (matchedByInput.length > 0) return matchedByInput
  const hasAnyNodeId = calls.some(inv => typeof inv.input?.nodeId === 'string')
  if (hasAnyNodeId) return []
  const positional = calls[fallbackOrdinal]
  return positional ? [positional] : []
}

/**
 * Deterministic responder for the full M2 "Three-Shot Short" demo script.
 * Advances strictly on successful tool results, actual asset refs/media IDs,
 * prepared video continuation nodes, and independent `hua-facts` version-change records.
 * @param blocks - Flattened conversation history blocks from Anthropic Messages `messages`.
 * @param options - Optional context overrides for isolated step tests.
 * @returns Next tool call or assistant text reply.
 */
export function resolveThreeShotReply(
  blocks: readonly ScriptedMessageBlock[],
  options: ResolveThreeShotOptions = {},
): ScriptedLlmReply {
  const invocations = collectInvocations(blocks)
  const { charRef, sceneRef } = extractAssetRefs(invocations)

  // Step 8: verify Shot 2 version switch awareness from independent hua-facts records only.
  const verifyIndex = findPromptIndex(blocks, THREE_SHOT_PROMPTS.verifyShot2Version)
  if (verifyIndex !== -1) {
    const versionFacts = extractVersionSelectionFacts(blocks)
    if (versionFacts.length === 0) {
      return '尚未收到第 2 镜的版本切换事实记录。'
    }
    const shot2NodeId = resolveShot2NodeId(invocations, options)
    if (!shot2NodeId) {
      const step8Reads = invocations.filter(inv => inv.index > verifyIndex && inv.name === 'canvas_read')
      if (step8Reads.length === 0) {
        return { name: 'canvas_read', input: {} }
      }
      if (step8Reads.at(-1)?.failed) {
        return '读取画布失败，无法确认第 2 镜的当前生效版本。'
      }
      return '未能在画布中找到第 2 镜节点，无法确认其生效版本。'
    }
    const matchingFact = versionFacts.findLast(fact => fact.nodeId === shot2NodeId)
    if (!matchingFact) {
      return '未收到第 2 镜的版本切换事实记录（仅收到其他节点的变更）。'
    }
    return `已感知到第 2 镜（${shot2NodeId}）的当前生效版本已切换为：${matchingFact.summary}。`
  }

  // Step 6: read prepared video_generation continuation chain and run generate_video sequentially.
  const videoPromptIndex = findPromptIndex(blocks, THREE_SHOT_PROMPTS.generateShotVideos)
  if (videoPromptIndex !== -1) {
    const step6Invocations = invocations.filter(inv => inv.index > videoPromptIndex)
    const step6Reads = step6Invocations.filter(inv => inv.name === 'canvas_read')
    if (step6Reads.length === 0) {
      return { name: 'canvas_read', input: {} }
    }
    const latestStep6Read = step6Reads.at(-1)
    if (!latestStep6Read || latestStep6Read.failed) {
      return '读取画布失败，无法获取视频生成节点。'
    }
    const parsedRead = parseCanvasReadJson(latestStep6Read.text)
    const videoNodes = parsedRead ? orderVideoNodes(parsedRead.nodes) : []
    if (videoNodes.length < 3) {
      return '当前画布缺少 3 个视频生成节点及尾帧接续连线，请先通过画布准备三镜头视频链路。'
    }
    const orderedShots = videoNodes.slice(0, 3)
    const videoCalls = step6Invocations.filter(inv => inv.name === 'generate_video')
    for (let i = 0; i < orderedShots.length; i += 1) {
      const node = orderedShots[i]
      if (!node) continue
      const callsForNode = findGenCallsForNode(step6Invocations, 'generate_video', node.id, i)
      const latestCall = callsForNode.at(-1)
      if (!latestCall) {
        return { name: 'generate_video', input: { nodeId: node.id } }
      }
      const nextCall = videoCalls.find(call => call.index > latestCall.index)
      const outcome = resolveGenerationOutcome(
        latestCall,
        blocks,
        step6Invocations,
        nextCall?.index ?? blocks.length,
      )
      if (outcome.state === 'rejected' || outcome.state === 'failed') {
        return `生成${node.title}失败，已停止后续接续视频生成。`
      }
      if (outcome.state === 'needs_status') {
        return { name: 'check_task', input: { taskId: outcome.taskId } }
      }
      if (outcome.state === 'pending') {
        return `已提交${node.title}生成任务，等待完成后继续。`
      }
    }
    return '三段视频均已完成生成，第 2、3 镜已接续上一镜尾帧。'
  }

  // Step 5: create 3 shot image_generation nodes using actual asset refs and generate each shot keyframe.
  const shotImagePromptIndex = findPromptIndex(blocks, THREE_SHOT_PROMPTS.generateShotImages)
  if (shotImagePromptIndex !== -1) {
    const step5Invocations = invocations.filter(inv => inv.index > shotImagePromptIndex)
    const step5Adds = step5Invocations.filter(inv => inv.name === 'canvas_add_nodes')
    if (step5Adds.some(inv => inv.failed)) {
      return '添加镜头首帧节点失败，无法继续生成镜头首帧图片。'
    }
    const shotNodes = extractAddedNodes(step5Adds).filter(node => node.type === 'image_generation')
    if (shotNodes.length < 3) {
      const characterToken = charRef ?? '@char_linlan'
      const sceneToken = sceneRef ?? '@scene_old_harbor'
      return {
        name: 'canvas_add_nodes',
        input: {
          nodes: [
            { title: '镜头一首帧', nodeType: 'image_generation', prompt: `远景俯拍雨夜老港口，${characterToken} 提铜灯笼踏上栈桥`, model: IMAGE_MODEL_KEY },
            { title: '镜头二首帧', nodeType: 'image_generation', prompt: `中景跟拍 ${characterToken} 望向 ${sceneToken} 浓雾中闪烁亮起的两盏船灯`, model: IMAGE_MODEL_KEY },
            { title: '镜头三首帧', nodeType: 'image_generation', prompt: `近景特写 ${characterToken} 坚定微笑，木船破雾靠岸`, model: IMAGE_MODEL_KEY },
          ],
        },
      }
    }
    const shotCalls = step5Invocations.filter(inv => inv.name === 'generate_image')
    for (let i = 0; i < 3; i += 1) {
      const node = shotNodes[i]
      if (!node) continue
      const callsForNode = findGenCallsForNode(step5Invocations, 'generate_image', node.id, i)
      const latestCall = callsForNode.at(-1)
      if (!latestCall) {
        return { name: 'generate_image', input: { nodeId: node.id } }
      }
      const nextCall = shotCalls.find(call => call.index > latestCall.index)
      const outcome = resolveGenerationOutcome(
        latestCall,
        blocks,
        step5Invocations,
        nextCall?.index ?? blocks.length,
      )
      if (outcome.state === 'rejected' || outcome.state === 'failed') {
        return `生成${node.title}失败，未继续后续镜头生成。`
      }
      if (outcome.state === 'needs_status') {
        return { name: 'check_task', input: { taskId: outcome.taskId } }
      }
      if (outcome.state === 'pending') {
        return `已提交${node.title}生成任务，等待完成后继续。`
      }
    }
    return '三个镜头的首帧图片已全部生成并回写到画布节点。'
  }

  // Step 4: doc_create resolves the session workspace. Use the asset refs found there.
  const storyboardPromptIndex = findPromptIndex(blocks, THREE_SHOT_PROMPTS.writeStoryboard)
  if (storyboardPromptIndex !== -1) {
    const step4Invocations = invocations.filter(inv => inv.index > storyboardPromptIndex)
    if (!charRef || !sceneRef) {
      const step4AssetLists = step4Invocations.filter(inv => inv.name === 'asset_list')
      if (step4AssetLists.length === 0) {
        return { name: 'asset_list', input: {} }
      }
      if (step4AssetLists.some(inv => inv.failed)) {
        return '读取故事资产失败，无法引用资产创建分镜文档。'
      }
      return '未找到角色与场景资产引用，无法创建分镜文档。'
    }
    const step4DocCreates = step4Invocations.filter(inv => inv.name === 'doc_create')
    const latestDocCreate = step4DocCreates.at(-1)
    if (!latestDocCreate) {
      return {
        name: 'doc_create',
        input: {
          kind: 'storyboard',
          title: '雨夜老港口三镜头分镜',
          content: [
            '# 雨夜老港口三镜头分镜',
            '',
            `资产引用：${charRef}（林岚）、${sceneRef}（雨夜老港口）`,
            '',
            '## 镜头一',
            `远景俯拍 ${sceneRef}，${charRef} 身穿黄色雨衣提旧铜灯笼踏上栈桥。`,
            '',
            '## 镜头二',
            `中景跟拍 ${charRef} 停下脚步，抬头望向 ${sceneRef} 浓雾深处缓缓亮起的两盏船灯。`,
            '',
            '## 镜头三',
            `近景特写 ${charRef} 露出坚定的微笑，一艘木船破雾靠岸。`,
          ].join('\n'),
        },
      }
    }
    if (latestDocCreate.failed) {
      return '创建分镜文档失败，未能保存分镜文档。'
    }
    if (!latestDocCreate.ok) {
      return '正在等待分镜文档创建结果。'
    }
    return '已创建分镜文档「雨夜老港口三镜头分镜」，你可以从卡片打开分镜，在画布中编辑并保存。'
  }

  // Step 2–3: extract character & scene assets, add asset image nodes, generate with approval, and attach actual media IDs.
  const storyPromptIndex = findPromptIndex(blocks, THREE_SHOT_STORY_PROMPT)
  if (storyPromptIndex !== -1) {
    const assetCreates = invocations.filter(inv => inv.name === 'create_asset')
    if (assetCreates.some(inv => inv.failed)) {
      return '保存故事资产失败，无法继续生成资产参考图。'
    }
    const succeededCreates = assetCreates.filter(inv => inv.ok)
    if (succeededCreates.length === 0) {
      return {
        name: 'create_asset',
        input: { type: 'character', name: '林岚', description: '身穿黄色雨衣、手提发光旧铜灯笼的少女' },
      }
    }
    if (succeededCreates.length === 1) {
      return {
        name: 'create_asset',
        input: { type: 'scene', name: '雨夜老港口', description: '雾气弥漫的雨夜老港口与湿润石板路、木质栈桥、暖橙色霓虹倒影' },
      }
    }
    if (!charRef || !sceneRef) {
      return '未能获取资产引用，无法继续绑定资产参考图。'
    }

    const canvasAdds = invocations.filter(inv => inv.name === 'canvas_add_nodes')
    if (canvasAdds.some(inv => inv.failed)) {
      return '添加资产参考图节点失败，无法继续生成资产参考图。'
    }
    const assetImageNodes = extractAddedNodes(canvasAdds).filter(node => node.type === 'image_generation')
    if (assetImageNodes.length < 2) {
      return {
        name: 'canvas_add_nodes',
        input: {
          nodes: [
            { title: '角色资产：林岚', nodeType: 'image_generation', prompt: '身穿黄色雨衣、手提旧铜灯笼的少女林岚，雨夜暖光', model: IMAGE_MODEL_KEY },
            { title: '场景资产：雨夜老港口', nodeType: 'image_generation', prompt: '雨夜老港口雾气弥漫，霓虹倒影与木质栈桥', model: IMAGE_MODEL_KEY },
          ],
        },
      }
    }

    const [charNode, sceneNode] = assetImageNodes
    if (!charNode || !sceneNode) return '未找到资产参考图节点。'

    const confirmIndex = findPromptIndex(blocks, THREE_SHOT_PROMPTS.confirmAssetImages)
    const imageCalls = invocations.filter(inv => inv.name === 'generate_image')
    const attachCalls = invocations.filter(inv => inv.name === 'asset_attach_image')

    const assetTargets = [
      { node: charNode, ref: charRef, label: '角色', caption: '角色林岚参考图', ordinal: 0 },
      { node: sceneNode, ref: sceneRef, label: '场景', caption: '雨夜老港口场景参考图', ordinal: 1 },
    ] as const

    for (const target of assetTargets) {
      const callsForTarget = findGenCallsForNode(invocations, 'generate_image', target.node.id, target.ordinal)
      const latestGen = callsForTarget.at(-1)
      if (!latestGen) {
        return { name: 'generate_image', input: { nodeId: target.node.id } }
      }
      const nextGen = imageCalls.find(call => call.index > latestGen.index)
      const outcome = resolveGenerationOutcome(latestGen, blocks, invocations, nextGen?.index ?? blocks.length)

      if (outcome.state === 'rejected') {
        if (target.ordinal === 0 && confirmIndex !== -1 && latestGen.index < confirmIndex) {
          return { name: 'generate_image', input: { nodeId: target.node.id } }
        }
        return `已收到拒绝审批，未提交${target.label}资产图生成任务。如需继续，请确认后再发起。`
      }
      if (outcome.state === 'failed') {
        return `${target.label}资产参考图生成失败，未能完成资产图绑定。`
      }
      if (outcome.state === 'needs_status') {
        return { name: 'check_task', input: { taskId: outcome.taskId } }
      }
      if (outcome.state === 'pending') {
        return `已提交${target.label}资产参考图生成任务，等待完成后绑定到资产。`
      }

      const mediaId = outcome.mediaIds[0]
      if (!mediaId) {
        return `${target.label}资产参考图未返回媒体 ID，无法绑定到资产。`
      }

      const attachForTarget = attachCalls.filter(
        inv => inv.input?.ref === target.ref || (!inv.input?.ref && inv.index > latestGen.index && inv.index < (nextGen?.index ?? blocks.length)),
      )
      const latestAttach = attachForTarget.at(-1)
      if (!latestAttach) {
        return {
          name: 'asset_attach_image',
          input: { ref: target.ref, mediaId, caption: target.caption, isPrimary: true },
        }
      }
      if (latestAttach.failed) {
        return `绑定${target.label}资产参考图失败，未能完成资产图绑定。`
      }
      if (!latestAttach.ok) {
        return `正在等待${target.label}资产参考图绑定结果。`
      }
    }

    return `角色（${charRef}）与场景（${sceneRef}）资产参考图均已生成并绑定完成。`
  }

  return '三镜头短片回放服务已就绪。'
}

/**
 * Start a reusable loopback Anthropic Messages SSE server driven by a deterministic responder function.
 * @param options - Server options containing the expected `apiKey`.
 * @param responder - Selects the next reply from the conversation and the tools offered by this request.
 * @returns Running loopback server handle.
 */
export async function createScriptedLlmServer(
  options: ScriptedLlmServerOptions,
  responder: (blocks: readonly ScriptedMessageBlock[], tools: readonly string[]) =>
    ScriptedLlmReply | ScriptedTextStream | Promise<ScriptedLlmReply | ScriptedTextStream>,
): Promise<ScriptedLlmServer> {
  let sequence = 0
  const server = createServer((request, response) => {
    void (async () => {
      if (
        request.headers['x-api-key'] !== options.apiKey
        || !new URL(request.url ?? '/', 'http://127.0.0.1').pathname.endsWith('/v1/messages')
      ) {
        response.writeHead(403).end()
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        readonly model: string
        readonly tools?: readonly { readonly name: string }[]
        readonly messages: readonly { readonly content: string | readonly ScriptedMessageBlock[] }[]
      }
      const answer = await responder(flattenBlocks(body.messages), body.tools?.map(tool => tool.name) ?? [])
      const id = String(++sequence)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const emit = (type: string, fields: Record<string, unknown> = {}) => {
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`)
      }
      emit('message_start', {
        message: {
          id: `msg_${id}`,
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      })
      const call = typeof answer === 'object' && 'name' in answer ? answer : undefined
      let index = 0
      const block = (content: Record<string, unknown>) => { emit('content_block_start', { index, content_block: content }) }
      const delta = (fields: Record<string, unknown>) => { emit('content_block_delta', { index, delta: fields }) }
      const stop = () => { emit('content_block_stop', { index: index++ }) }
      if (call) {
        block({ type: 'tool_use', id: `toolu_${id}`, name: call.name, input: {} })
        delta({ type: 'input_json_delta', partial_json: JSON.stringify(call.input) })
        stop()
      } else if (typeof answer === 'string') {
        block({ type: 'text', text: '' })
        delta({ type: 'text_delta', text: answer })
        stop()
      } else if ('chunks' in answer) {
        if (answer.thinking !== undefined) {
          block({ type: 'thinking', thinking: '', signature: '' })
          delta({ type: 'thinking_delta', thinking: answer.thinking })
          delta({ type: 'signature_delta', signature: 'e2e' })
          stop()
        }
        block({ type: 'text', text: '' })
        for await (const text of answer.chunks) {
          if (response.destroyed) return
          delta({ type: 'text_delta', text })
        }
        stop()
      }
      emit('message_delta', {
        delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 10 },
      })
      emit('message_stop')
      response.end()
    })().catch(() => {
      if (!response.destroyed && !response.writableEnded) response.writeHead(500).end()
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing loopback listener')
  return {
    port: address.port,
    baseURL: `http://127.0.0.1:${String(address.port)}`,
    close: () => new Promise<void>(resolve => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}

/**
 * Start the M2 "Three-Shot Short" scripted Anthropic Messages SSE server for `withApp({ llm })`.
 * @param options - Server options containing the per-run `apiKey`.
 * @returns Running loopback LLM server handle.
 */
export async function createThreeShotLlmServer(options: ScriptedLlmServerOptions): Promise<ScriptedLlmServer> {
  return createScriptedLlmServer(options, blocks => {
    const reply = resolveThreeShotReply(blocks, options.resolveOptions)
    if (typeof reply === 'string' || !['generate_image', 'generate_video'].includes(reply.name)) return reply
    const video = reply.name === 'generate_video'
    const kind = video ? 'video' : 'image'
    if (blocks.some(block => block.name === 'canvas_set_default' && block.input?.kind === kind)) return reply
    return { name: 'canvas_set_default', input: { kind, model: video ? THREE_SHOT_VIDEO_MODEL_KEY : IMAGE_MODEL_KEY,
      ...(video && { params: { ratio: 'adaptive' } }) } }
  })
}
