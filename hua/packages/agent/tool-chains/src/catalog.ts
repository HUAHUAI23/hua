/** 面向模型的创作参数。作用域、写入目标和去重键由工具绑定。 */
const text = { type: 'string' } as const
const requiredText = { ...text, required: true } as const
const integer = { type: 'integer', required: true } as const
const source = {
  type: 'object', additionalProperties: false,
  properties: {
    documentId: requiredText, version: integer,
    range: { type: 'object', additionalProperties: false, properties: { from: integer, to: integer }, description: '原文的 UTF-16 半开区间。' },
  },
} as const
const script = { ...source, required: true, description: '剧本文档与版本。' } as const
const style = { type: 'object', additionalProperties: false, properties: { id: requiredText, rev: integer } } as const
const context = {
  style,
  assets: {
    type: 'object', additionalProperties: false, description: '可选的资产清单筛选条件。',
    properties: {
      type: { type: 'string', enum: ['character', 'scene', 'prop'] },
      includeImages: { type: 'boolean' }, maxTokens: { type: 'integer' },
    },
  },
} as const
const writing = {
  instruction: { ...requiredText, description: '用户的创作或修改要求。' }, source,
  continuity: { type: 'array', items: source, description: '需要承接的片段。' },
} as const
const draft = {
  type: 'object', required: true, additionalProperties: false, description: '要修改的原稿及其版本。',
  properties: { documentId: requiredText, version: integer },
} as const
const shots = {
  storyboard: { ...source, required: true },
  shotIds: { type: 'array', required: true, items: text, description: '分镜中的稳定镜号，按执行顺序列出。' },
} as const
const model = {
  type: 'object', additionalProperties: false,
  properties: { model: text, params: { type: 'object', additionalProperties: true } },
} as const

const storyboardContext = { ...context, video: model, userOverride: { type: 'boolean' } } as const

/** 输出语言不影响业务动作。 */
export const locale = { type: 'string', enum: ['zh-Hans', 'en'], description: '默认简体中文。' } as const

const modelDraft = {
  kind: 'job', sideEffect: 'draft', requires: ['canvas', 'chains', 'chainSpend'], produces: ['chain-run'],
} as const
const modelRead = { ...modelDraft, sideEffect: 'read' } as const
const localDraft = {
  kind: 'instant', sideEffect: 'draft', requires: ['canvas', 'chains', 'chainPreview'], produces: ['chain-run'],
} as const

/** 每个条目对应一项用户可请求的动作。 */
export const catalog = [
  {
    name: 'write_script', chain: 'screenplay', hua: modelDraft,
    description: '根据创意、故事或原文写剧本，新建剧本文档并返回版本。',
    parameters: { title: requiredText, ...writing },
  },
  {
    name: 'revise_script', chain: 'screenplay', hua: modelDraft,
    description: '按要求修改已有剧本、润色对白或调整剧情，保存新版本。',
    parameters: { draft, ...writing },
  },
  {
    name: 'set_style', chain: 'style', hua: modelDraft,
    description: '根据风格描述或剧本设定画面风格，返回风格档案和修订号。更新时带上原档案 current。',
    parameters: { description: text, script: source, current: style },
  },
  {
    name: 'extract_assets', chain: 'assets_extract', hua: modelDraft,
    description: '从剧本抽取角色、场景和道具，返回资产候选与原文依据，供用户在卡片中挑选。',
    parameters: { script, ...context },
  },
  {
    name: 'write_storyboard', chain: 'storyboard', hua: modelDraft,
    description: '根据剧本写分镜表，拆分镜头并标明时长，新建分镜文档并返回版本与镜号。',
    parameters: { script, title: requiredText, instruction: text, ...storyboardContext },
  },
  {
    name: 'revise_storyboard', chain: 'storyboard', hua: modelDraft,
    description: '按要求修改已有分镜表的镜头画面、时长或衔接，保存新版本并返回镜号。',
    parameters: { script, draft, instruction: requiredText, ...storyboardContext },
  },
  {
    name: 'compile_shots', chain: 'shots_compile', hua: localDraft,
    description: '把分镜表的指定镜头放到当前画布，返回视频节点和逐镜报告。保留手改，不启动视频生成。',
    parameters: {
      ...shots, ...storyboardContext, firstFrame: model, script: source,
      adjustRunId: { ...text, description: '时长越界后，沿用原参数和运行 ID，整批就近调整并重新校验。' },
      uploads: { type: 'array', items: text },
    },
  },
  {
    name: 'watch_video', chain: 'watch', hua: modelRead,
    description: '观看视频素材的指定时间段，描述这段视频里发生的事，返回带时间位置的观察、差异与未知项。',
    parameters: {
      segments: {
        type: 'array', required: true,
        items: { type: 'object', additionalProperties: false, properties: { mediaId: requiredText, fromMs: integer, toMs: integer } },
      },
      referenceText: text,
    },
  },
  {
    name: 'review_shots', chain: 'review', hua: modelRead,
    description: '对照分镜表审阅镜头计划或看片结果，逐镜返回偏差、依据和修改建议。',
    parameters: {
      ...shots, requirements: text,
      subject: {
        type: 'object', required: true, additionalProperties: false,
        properties: {
          kind: { ...requiredText, enum: ['plan', 'watch'] },
          runId: { ...requiredText, description: '放到画布或看视频所得的运行 ID。' },
        },
      },
    },
  },
] as const
