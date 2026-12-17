import { createServer } from 'node:http'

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
  readonly is_error?: boolean
  readonly content?: string | readonly ScriptedMessageBlock[]
}

/** Tool invocation emitted by a scripted LLM responder. */
export interface ScriptedToolCall {
  readonly name: string
  readonly input: Record<string, unknown>
}

/** Return type for a scripted LLM responder: plain assistant text or a single tool call. */
export type ScriptedLlmReply = string | ScriptedToolCall

/** Options for starting a scripted Anthropic Messages SSE loopback server. */
export interface ScriptedLlmServerOptions {
  readonly apiKey: string
  readonly defaultReply?: string
}
/** Running loopback Anthropic Messages SSE mock server. */
export interface ScriptedLlmServer {
  readonly port: number
  readonly baseURL: string
  readonly close: () => Promise<void>
}

const IMAGE_MODEL_KEY = 'image/openai/gpt-image-1'
const VIDEO_MODEL_KEY = 'video/volcengine/doubao-seedance-2-0-260128'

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

function extractNodeIdsByType(blocks: readonly ScriptedMessageBlock[], nodeType: 'image_generation' | 'video_generation'): string[] {
  const ids: string[] = []
  const pattern = new RegExp(`^([a-f0-9-]+) \\[${nodeType}\\]`, 'gm')
  for (const block of blocks) {
    if (block.type !== 'tool_result') continue
    const text = blockText(block)
    for (const match of text.matchAll(pattern)) {
      const id = match[1]
      if (id && !ids.includes(id)) ids.push(id)
    }
  }
  return ids
}

function countToolCalls(blocks: readonly ScriptedMessageBlock[], name: string): number {
  return blocks.filter(block => block.type === 'tool_use' && block.name === name).length
}

function hasRejectedGenerateImage(blocks: readonly ScriptedMessageBlock[]): boolean {
  return blocks.some(block => {
    if (block.type !== 'tool_result') return false
    const text = blockText(block)
    return block.is_error === true || /reject|denied|拒绝|取消/i.test(text)
  })
}

/**
 * Deterministic responder for the full M2 "Three-Shot Short" demo script.
 * @param blocks - Flattened conversation history blocks from Anthropic Messages `messages`.
 * @returns Next tool call or assistant text reply.
 */
export function resolveThreeShotReply(blocks: readonly ScriptedMessageBlock[]): ScriptedLlmReply {
  const texts = blocks.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
  const assetUpserts = countToolCalls(blocks, 'asset_upsert')
  const canvasAdds = countToolCalls(blocks, 'canvas_add_nodes')
  const imageCalls = countToolCalls(blocks, 'generate_image')
  const videoCalls = countToolCalls(blocks, 'generate_video')
  const docCreates = countToolCalls(blocks, 'doc_create')
  const imageNodes = extractNodeIdsByType(blocks, 'image_generation')
  const videoNodes = extractNodeIdsByType(blocks, 'video_generation')

  // Step 8: verify version switch awareness from injected facts.
  if (texts.includes(THREE_SHOT_PROMPTS.verifyShot2Version)) {
    const hasVersionFact = /selectedOutput|版本|version|Changed node/i.test(texts)
    return hasVersionFact
      ? '已感知到第 2 镜的当前生效版本已切换为你手动选中的版本。'
      : '尚未收到第 2 镜的版本切换事实记录。'
  }

  // Step 6: create 3 video_generation nodes (shots 2 & 3 continuing from previous tail frame) and run them.
  if (texts.includes(THREE_SHOT_PROMPTS.generateShotVideos)) {
    if (videoNodes.length < 3) {
      return {
        name: 'canvas_add_nodes',
        input: {
          nodes: [
            { title: '镜头一视频', nodeType: 'video_generation', prompt: '雨夜老港口远景，少女林岚提灯踏上木栈桥', model: VIDEO_MODEL_KEY },
            { title: '镜头二视频', nodeType: 'video_generation', prompt: '接续镜头一尾帧，林岚停步抬头望向浓雾中的两盏船灯', model: VIDEO_MODEL_KEY },
            { title: '镜头三视频', nodeType: 'video_generation', prompt: '接续镜头二尾帧，林岚露出坚定微笑，木船破雾靠岸', model: VIDEO_MODEL_KEY },
          ],
        },
      }
    }
    const nextVideoNode = videoNodes[videoCalls]
    if (nextVideoNode) {
      return { name: 'generate_video', input: { nodeId: nextVideoNode } }
    }
    return '三段视频均已完成生成，第 2、3 镜已接续上一镜尾帧。'
  }

  // Step 5: create 3 shot image_generation nodes and generate each shot keyframe.
  if (texts.includes(THREE_SHOT_PROMPTS.generateShotImages)) {
    if (imageNodes.length < 5) {
      return {
        name: 'canvas_add_nodes',
        input: {
          nodes: [
            { title: '镜头一首帧', nodeType: 'image_generation', prompt: '远景俯拍雨夜老港口，@char_linlan 提铜灯笼踏上栈桥', model: IMAGE_MODEL_KEY },
            { title: '镜头二首帧', nodeType: 'image_generation', prompt: '中景跟拍 @char_linlan 望向 @scene_old_harbor 浓雾中闪烁亮起的两盏船灯', model: IMAGE_MODEL_KEY },
            { title: '镜头三首帧', nodeType: 'image_generation', prompt: '近景特写 @char_linlan 坚定微笑，木船破雾靠岸', model: IMAGE_MODEL_KEY },
          ],
        },
      }
    }
    const shotNodes = imageNodes.slice(-3)
    const generatedShotCount = Math.max(0, imageCalls - (hasRejectedGenerateImage(blocks) ? 3 : 2))
    const nextShotNode = shotNodes[generatedShotCount]
    if (nextShotNode) {
      return { name: 'generate_image', input: { nodeId: nextShotNode } }
    }
    return '三个镜头的首帧图片已全部生成并回写到画布节点。'
  }

  // Step 4: create storyboard document referencing extracted assets.
  if (texts.includes(THREE_SHOT_PROMPTS.writeStoryboard)) {
    if (docCreates === 0) {
      return {
        name: 'doc_create',
        input: {
          title: '雨夜老港口三镜头分镜',
          kind: 'storyboard',
          content: [
            '# 雨夜老港口三镜头分镜',
            '',
            '## 镜头一',
            '远景俯拍雨夜老港口，林岚身穿黄色雨衣提旧铜灯笼踏上栈桥。',
            '',
            '## 镜头二',
            '中景跟拍林岚停下脚步，抬头望向浓雾深处缓缓亮起的两盏船灯。',
            '',
            '## 镜头三',
            '近景特写林岚露出坚定的微笑，一艘木船破雾靠岸。',
          ].join('\n'),
        },
      }
    }
    return '已创建分镜文档「雨夜老港口三镜头分镜」，你可以在文档面板中直接编辑并保存。'
  }

  // Step 2–3: extract character & scene assets, add asset image nodes, and request spend approval.
  if (texts.includes(THREE_SHOT_STORY_PROMPT)) {
    if (assetUpserts === 0) {
      return {
        name: 'asset_upsert',
        input: { type: 'character', name: '林岚', description: '身穿黄色雨衣、手提发光旧铜灯笼的少女' },
      }
    }
    if (assetUpserts === 1) {
      return {
        name: 'asset_upsert',
        input: { type: 'scene', name: '雨夜老港口', description: '雾气弥漫的雨夜老港口与湿润石板路、木质栈桥、暖橙色霓虹倒影' },
      }
    }
    if (canvasAdds === 0) {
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
    const [charNode, sceneNode] = imageNodes
    if (!charNode || !sceneNode) return '未找到资产参考图节点。'
    if (imageCalls === 0) {
      return { name: 'generate_image', input: { nodeId: charNode } }
    }
    if (hasRejectedGenerateImage(blocks) && !texts.includes(THREE_SHOT_PROMPTS.confirmAssetImages)) {
      return '已收到拒绝审批，未提交角色资产图生成任务。如需继续，请确认后再发起。'
    }
    if (hasRejectedGenerateImage(blocks)) {
      if (imageCalls === 1) return { name: 'generate_image', input: { nodeId: charNode } }
      if (imageCalls === 2) return { name: 'generate_image', input: { nodeId: sceneNode } }
      return '角色与场景资产参考图已生成完成。'
    }
    if (imageCalls === 1) {
      return { name: 'generate_image', input: { nodeId: sceneNode } }
    }
    return '角色与场景资产参考图已生成完成。'
  }

  return '三镜头短片回放服务已就绪。'
}

/**
 * Start a reusable loopback Anthropic Messages SSE server driven by a deterministic responder function.
 * @param options - Server options containing the expected `apiKey`.
 * @param responder - Pure function mapping flattened conversation blocks to the next text or tool call.
 * @returns Running loopback server handle.
 */
export async function createScriptedLlmServer(
  options: ScriptedLlmServerOptions,
  responder: (blocks: readonly ScriptedMessageBlock[]) => ScriptedLlmReply,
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
        readonly messages: readonly { readonly content: string | readonly ScriptedMessageBlock[] }[]
      }
      const answer = responder(flattenBlocks(body.messages))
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
      const isText = typeof answer === 'string'
      emit('content_block_start', {
        index: 0,
        content_block: isText
          ? { type: 'text', text: '' }
          : { type: 'tool_use', id: `toolu_${id}`, name: answer.name, input: {} },
      })
      emit('content_block_delta', {
        index: 0,
        delta: isText
          ? { type: 'text_delta', text: answer }
          : { type: 'input_json_delta', partial_json: JSON.stringify(answer.input) },
      })
      emit('content_block_stop', { index: 0 })
      emit('message_delta', {
        delta: { stop_reason: isText ? 'end_turn' : 'tool_use', stop_sequence: null },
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
  return createScriptedLlmServer(options, resolveThreeShotReply)
}
