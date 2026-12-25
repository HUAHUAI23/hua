/** Recorded turns use fixture IDs to refer to nodes and imported content. */
export type Reply = string | { name: string; args: object }

export interface Recording {
  prompt: string
  replies: Reply[]
  tools: string[]
  errors: number[]
  spend?: 'approve' | 'reject' | 'budget'
}

/** M1 replay corpus. The tool sequences and zero-based error positions are independent expectations. */
export function recordings(image: string, note: string, mediaId: string) {
  const generate = { name: 'generate_image', args: { nodeId: image } }
  return {
    direct: {
      prompt: '给橘猫起个名字。', replies: ['叫它小橘吧。'], tools: [], errors: [],
    },
    canvas: {
      prompt: '查看画布，把便签改为「橘猫」，再添加一张写着「午睡」的便签和一个橘猫午睡的生图节点。',
      replies: [
        { name: 'canvas_read', args: {} },
        { name: 'canvas_update_node', args: { nodeId: note } },
        { name: 'canvas_update_node', args: { nodeId: note, patch: { nodeType: 'text', text: '橘猫' } } },
        { name: 'canvas_add_nodes', args: { nodes: [
          { title: '动作', text: '午睡' },
          { nodeType: 'image_generation', title: '分镜', prompt: '橘猫午睡', params: { size: '1024x1024' } },
        ] } },
        '已修改便签，新增便签和生图节点。',
      ],
      tools: ['canvas_read', 'canvas_update_node', 'canvas_update_node', 'canvas_add_nodes'], errors: [1],
    },
    approved: {
      prompt: '画一只猫', replies: [generate], spend: 'approve', tools: ['generate_image'], errors: [],
    },
    declined: {
      prompt: '画一只猫', replies: [generate, '你拒绝了本次请求，未提交。'], spend: 'reject',
      tools: ['generate_image'], errors: [0],
    },
    overBudget: {
      prompt: '画一只猫', replies: [generate, '已超预算，未提交。'], spend: 'budget',
      tools: ['generate_image'], errors: [0],
    },
    view: {
      prompt: '查看已导入的图片。', replies: [{ name: 'media_view', args: { mediaId } }, '图片为一个像素。'],
      tools: ['media_view'], errors: [],
    },
  } satisfies Record<string, Recording>
}
