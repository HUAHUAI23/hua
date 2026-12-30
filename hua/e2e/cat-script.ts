import { createServer } from 'node:http'
import type { HuaMockLlmServerOptions } from '../../apps/desktop/scripts/hua-mock-llm.ts'

export const ask = '画一只戴墨镜的橘猫，先帮我选模型和画幅'
export const selection = '推荐 GPT Image 1，方形 1024×1024，也可选横向 1536×1024。用哪种？'
export const draw = '用 GPT Image 1，方形 1024×1024，在画布上画一只戴墨镜的橘猫并生成'
export const place = '在画布上放一个生图节点，画一只戴墨镜的橘猫'
export const redraw = '我改了提示词，按新的再生成一次'
export const orange = '戴墨镜的橘猫'

interface Block {
  type: string
  name?: string
  text?: string
  content?: string | Block[]
}

function reply(blocks: Block[]) {
  const texts = blocks.map(block => block.text).join('\n')
  const calls = blocks.filter(block => block.type === 'tool_use')
  if (texts.includes(ask) && !texts.includes(draw)) {
    if (!calls.length) return { name: 'canvas_get_defaults', input: { kind: 'image' } }
    const result = JSON.stringify(blocks.find(block => block.type === 'tool_result')?.content)
    return result?.includes('image/openai/gpt-image-1') ? selection : '无可用选项'
  }
  if (!texts.includes(draw)) {
    if (!texts.includes(place)) return '猫咪'
    if (!calls.length) {
      return { name: 'canvas_add_nodes', input: { nodes: [{ title: '猫咪', nodeType: 'image_generation', prompt: orange, model: 'image/openai/gpt-image-1' }] } }
    }
    return '已添加生图节点'
  }
  if (!calls.some(call => call.name === 'canvas_set_default')) {
    return { name: 'canvas_set_default', input: { kind: 'image', model: 'image/openai/gpt-image-1', params: { size: '1024x1024' } } }
  }
  if (!calls.some(call => call.name === 'canvas_add_nodes')) {
    return { name: 'canvas_add_nodes', input: { nodes: [{ title: '猫咪', nodeType: 'image_generation', prompt: orange }] } }
  }
  const outputs = blocks.filter(block => block.type === 'tool_result').map(({ content }) =>
    typeof content === 'string' ? content : content?.map(block => block.text).join(''))
  const nodeId = outputs.join('\n').match(/^([a-f0-9-]+) \[image_generation\]/m)?.[1]
  if (!nodeId) return '未找到生图节点'
  const generated = calls.filter(call => call.name === 'generate_image').length
  if (generated && !texts.includes(redraw)) return '橘猫已生成'
  if (generated && !texts.includes(`Changed node ${nodeId} field prompt to 黑猫.`)) return '未收到提示词变更'
  if (generated < 2) {
    if (calls.at(-1)?.name !== 'estimate_generation') return { name: 'estimate_generation', input: { nodeId } }
    const quote = outputs.at(-1)
    if (!quote?.includes('1024x1024') || !quote.includes('1:1')) return '报价参数不符'
    const { items: [item], count, estimate } = JSON.parse(quote)
    const summary = `用 ${item.model} 生成 ${count} 张 ${item.resolution}（${item.ratio}）图片，预计 ${estimate.amount} ${estimate.currency}。`
    return { name: 'generate_image', input: { nodeId }, summary }
  }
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
    let index = 0
    if (!text && answer.summary) {
      emit('content_block_start', { index, content_block: { type: 'text', text: '' } })
      emit('content_block_delta', { index, delta: { type: 'text_delta', text: answer.summary } })
      emit('content_block_stop', { index })
      index++
    }
    emit('content_block_start', { index, content_block: text ? { type: 'text', text: '' }
      : { type: 'tool_use', id: 'toolu_' + id, name: answer.name, input: {} } })
    emit('content_block_delta', { index, delta: text ? { type: 'text_delta', text: answer }
      : { type: 'input_json_delta', partial_json: JSON.stringify(answer.input) } })
    emit('content_block_stop', { index })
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
