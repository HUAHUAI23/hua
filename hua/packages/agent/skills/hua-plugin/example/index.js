import { randomUUID } from 'node:crypto'

export const inject = ['tools']

export function apply(ctx) {
  // 以当前对话的助手身份调用 Hua 工具，画布选择、撤销、权限和花费确认都沿用该对话的设置。
  async function hua(exec, name, args) {
    const { results: [{ result }] } = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }],
      agent: exec.agent,
      signal: exec.signal,
    })
    if (result.isError) throw new Error(result.error.message)
    return result.value
  }

  ctx.tools.register({
    name: 'quick_shot',
    description: '在当前画布新建一个生图节点。用户明确要求出图时把 generate 设为 true。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '画面描述' },
        model: { type: 'string', description: '生图模型 key，取自 list_models' },
        generate: { type: 'boolean', description: '是否立即提交生成' },
      },
      required: ['prompt', 'model'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text }],
    },
    async execute({ prompt, model, generate }, exec) {
      if (!prompt || !model) throw new Error('请提供画面描述和生图模型。')
      const canvas = await hua(exec, 'canvas_read', {})
      const node = { nodeType: 'image_generation', title: '快速出图', prompt, model }
      const { nodes: [{ id }] } = await hua(exec, 'canvas_add_nodes', { nodes: [node] })
      if (generate) await hua(exec, 'generate_image', { nodeId: id })
      return `画布原有 ${canvas.nodes.length} 个节点，已新建 ${id}${generate ? '并提交生成' : ''}。`
    },
  })
}
