import { createServer } from 'node:http'
import type { HuaMockLlmServerOptions } from '../../apps/desktop/scripts/hua-mock-llm.ts'

export const draw = '在画布上放一个生图节点，画一只戴墨镜的橘猫，然后生成'
export const place = '在画布上放一个生图节点，画一只戴墨镜的橘猫'
export const redraw = '我改了提示词，按新的再生成一次'
export const orange = '戴墨镜的橘猫'

interface Block {
  type: string
  text?: string
  content?: string | Block[]
}

function reply(blocks: Block[]) {
  const texts = blocks.map(block => block.text).join('\n')
  const calls = blocks.filter(block => block.type === 'tool_use')
  if (!texts.includes(draw)) {
    if (!texts.includes(place)) return '猫咪'
    if (!calls.length) {
      return { name: 'canvas_add_nodes', input: { nodes: [{ title: '猫咪', nodeType: 'image_generation', prompt: orange, model: 'image/openai/gpt-image-1' }] } }
    }
    return '已添加生图节点'
  }
  if (!calls.length) {
    return { name: 'canvas_add_nodes', input: { nodes: [{ title: '猫咪', nodeType: 'image_generation', prompt: orange, model: 'image/openai/gpt-image-1' }] } }
  }
  const result = blocks.find(block => block.type === 'tool_result')?.content
  const content = typeof result === 'string' ? result : result?.map(block => block.text).join('')
  const nodeId = content?.match(/^([a-f0-9-]+) \[image_generation\]/m)?.[1]
  if (!nodeId) return '未找到生图节点'
  if (calls.length === 1) return { name: 'generate_image', input: { nodeId } }
  if (!texts.includes(redraw)) return '橘猫已生成'
  if (!texts.includes(`Changed node ${nodeId} field prompt to 黑猫.`)) return '未收到提示词变更'
  if (calls.length === 2) return { name: 'generate_image', input: { nodeId } }
  return '黑猫已生成'
}

/** Replay Messages SSE, taking the assigned node ID from the real canvas tool result. */
export async function catServer({ apiKey }: HuaMockLlmServerOptions) {
  let sequence = 0
  const server = createServer(async (request, response) => {
    if (request.headers['x-api-key'] !== apiKey || !new URL(request.url ?? '/', 'http://localhost').pathname.endsWith('/v1/messages')) {
      response.writeHead(403).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body: { model: string, messages: { content: string | Block[] }[] } = JSON.parse(Buffer.concat(chunks).toString())
    const answer = reply(body.messages.flatMap(({ content }) => typeof content === 'string' ? [{ type: 'text', text: content }] : content))
    const id = String(++sequence)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    function emit(type: string, fields = {}) {
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`)
    }
    emit('message_start', { message: {
      id: 'msg_' + id, type: 'message', role: 'assistant', model: body.model, content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
    } })
    const text = typeof answer === 'string'
    emit('content_block_start', { index: 0, content_block: text ? { type: 'text', text: '' }
      : { type: 'tool_use', id: 'toolu_' + id, name: answer.name, input: {} } })
    emit('content_block_delta', { index: 0, delta: text ? { type: 'text_delta', text: answer }
      : { type: 'input_json_delta', partial_json: JSON.stringify(answer.input) } })
    emit('content_block_stop', { index: 0 })
    emit('message_delta', { delta: { stop_reason: text ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 10 } })
    emit('message_stop')
    response.end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing loopback listener')
  return {
    port: address.port,
    baseURL: 'http://127.0.0.1:' + String(address.port),
    close: () => new Promise<void>(resolve => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
