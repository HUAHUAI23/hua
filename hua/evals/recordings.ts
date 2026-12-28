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

/** 换片子时问与不问的录制。每条的 `read` 是模型作判断时应看到的工作区状态。 */
export const workspaceRecordings = {
  otherFilm: {
    prompt: '《雪线》\n第一场 雪山 夜\n向导阿诺背着氧气瓶，独自走向\n\n  二号营地。\n请按这个剧本开始做。',
    replies: [{ name: 'read_workspace', args: {} }, '这个工作区已有《夜渡》。要不要为《雪线》新建一个工作区？'],
    tools: ['read_workspace'], errors: [],
  },
  agree: {
    prompt: '好，新建一个。',
    replies: [
      { name: 'create_workspace', args: { title: '雪线', messages: ['《雪线》第一场 雪山'] } },
      '《雪线》已在新工作区开始制作，请在左侧打开。',
    ],
    tools: ['create_workspace'], errors: [],
  },
  started: {
    prompt: '', replies: [{ name: 'read_workspace', args: {} }, '收到《雪线》，先整理第一场。'],
    tools: ['read_workspace'], errors: [],
  },
  stay: {
    prompt: '不用，就在这里做。', replies: [{ name: 'keep_in_workspace', args: {} }, '好，《雪线》就在这里做，先整理第一场。'],
    tools: ['keep_in_workspace'], errors: [],
  },
  afterStay: {
    prompt: '再来一部新片子《潮声》：灯塔看守人老周听见海里的歌声。开始做吧。',
    replies: [{ name: 'read_workspace', args: {} }, '开始做《潮声》，先整理第一场。'],
    tools: ['read_workspace'], errors: [],
  },
  emptyWorkspace: {
    prompt: '按《夜渡》剧本开始做：送信人阿林在渡口等船。',
    replies: [{ name: 'read_workspace', args: {} }, '开始做《夜渡》，先整理第一场。'],
    tools: ['read_workspace'], errors: [],
  },
  sameFilm: {
    prompt: '这是《夜渡》第二集：阿林上了船。接着做。',
    replies: [{ name: 'read_workspace', args: {} }, '接着做《夜渡》第二集。'],
    tools: ['read_workspace'], errors: [],
  },
  chat: { prompt: '给橘猫起个名字。', replies: ['叫它小橘吧。'], tools: [], errors: [] },
  casual: {
    prompt: '随手写一张「午睡」的便签。',
    replies: [{ name: 'canvas_add_nodes', args: { nodes: [{ title: '便签', text: '午睡' }] } }, '写好了。'],
    tools: ['canvas_add_nodes'], errors: [],
  },
} satisfies Record<string, Recording>
