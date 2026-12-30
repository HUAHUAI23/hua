/** 知识库工具只接受当前会话可见的库，新增引用须由本轮用户指名。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { InferValue, ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type { KnowledgeSession, KnowledgeVersion } from '@hua/knowledge'

const required = { type: 'string', required: true } as const
const libraryId = { ...required, description: 'knowledge_list 或清单中的知识库 ID。' } as const
const path = { ...required, description: '库内路径，以知识库/开头。' } as const
const file = { libraryId, path } as const
const version = { ...required, description: '读取时返回的版本。' } as const
const enabled = { type: 'boolean', required: true } as const
const read = { sideEffect: 'read', kind: 'instant' } as const
const draft = { sideEffect: 'draft', kind: 'instant' } as const
const render = (_args: object, value: object) => huaToolText(JSON.stringify(value))
const receipt = {
  schema: {
    type: 'object', additionalProperties: false,
    properties: { libraryId, path: { type: 'string' }, version: { type: 'string' }, name: { type: 'string' } },
  },
  render,
} as const
const passageSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    ...file, version, text: required, start: { type: 'integer', required: true },
    end: { type: 'integer', required: true }, relevance: { type: 'number', required: true },
  },
} as const
const resultSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    passages: { type: 'array', required: true, items: passageSchema },
    truncated: { type: 'boolean', required: true }, nextStart: { type: 'integer' },
  },
} as const
const passageOutput = {
  schema: resultSchema,
  render,
  presentationMeta: (_args: object, value: InferValue<typeof resultSchema>) => ({
    schema: 'hua.knowledge.passages.v1', version: 1, passages: value.passages,
  }),
}

function invalid(message: string): never {
  throw new HarnessError(message, 'HUA_KNOWLEDGE_INVALID')
}

function session(exec: ToolExecution) {
  return exec.agent?.session ?? invalid('请在当前对话中使用知识库。')
}

async function namedByUser(exec: ToolExecution, name: string): Promise<void> {
  const current = session(exec)
  const events = await current.readEvents(current.inheritedEventCount)
  const last = events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
  const text = last?.type === 'user/message'
    ? last.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').normalize('NFC')
    : ''
  const quoted = ['「」', '《》', '“”', '""'].some(pair => text.includes(pair.charAt(0) + name + pair.charAt(1)))
  const named = text.split(/[\s,，。！？、]/u).some(word => word === name || word.endsWith('知识库' + name)
    || ['引用', '加入', '添加', '使用', '参考'].some(verb => word === verb + name + '知识库'))
  if (!name || (!quoted && !named)) {
    invalid('请让用户在本轮消息中用「完整库名」指明要引用的知识库。')
  }
}

/** @param ctx - 当前助手工具的作用域。 */
export function registerKnowledgeTools(ctx: Context): void {
  const { knowledge, knowledgeFiles: files } = ctx
  function owner(exec: ToolExecution): KnowledgeSession {
    const current = session(exec)
    const working = ctx.get('workingDirectory')
    const cwd = working?.get(current) ?? current.header.cwd
    return { id: current.id, ...(!working?.environment(current) && cwd ? { cwd } : {}) }
  }
  function visible(exec: ToolExecution, id: string) {
    const library = knowledge.effective(owner(exec)).find(item => item.id === id)
    return library?.id ?? invalid('当前对话未引用这个知识库，请先用 knowledge_list 确认范围。')
  }

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_list', hua: read,
    description: '列出当前对话可用的知识库和资料路径。可按库筛选，按 nextOffset 续列。只读免费。',
    parameters: { libraryId: { type: 'string' }, offset: { type: 'integer' } },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          libraries: { type: 'array', required: true, items: {
            type: 'object', additionalProperties: false, properties: { libraryId, name: required, description: required },
          } },
          entries: { type: 'array', required: true, items: {
            type: 'object', additionalProperties: false, properties: { ...file, kind: required, always: enabled },
          } },
          nextOffset: { type: 'integer' }, truncated: { type: 'boolean', required: true },
        },
      },
      render,
    },
    async execute({ libraryId: selected, offset = 0 }, exec) {
      if (!Number.isSafeInteger(offset) || offset < 0) invalid('offset 应为非负整数。')
      const available = knowledge.effective(owner(exec))
      const libraries = available.filter(item => selected === undefined || item.id === selected)
        .map(({ id, name, description }) => ({ libraryId: id, name, description }))
      const entries = []
      let truncated = false
      for (const { libraryId } of libraries) {
        const tree = await files.list({ libraryId }, exec.signal)
        truncated ||= tree.truncated
        const pins = new Set(knowledge.pinned(libraryId))
        for (const item of tree.entries) entries.push({ libraryId, ...item, always: pins.has(item.path) })
      }
      return { libraries, entries: entries.slice(offset, offset + 50), truncated, ...(entries.length > offset + 50 ? { nextOffset: offset + 50 } : {}) }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_search', hua: read,
    description: '按文字检索当前对话资料，可按库筛选。返回带位置和版本的原文段落。只读免费。',
    parameters: { query: required, libraryId: { type: 'string' } },
    output: passageOutput,
    async execute({ query, libraryId: selected }, exec) {
      if (!query.trim()) invalid('请提供检索文字。')
      const passages = []
      let truncated = false
      for (const { id } of knowledge.effective(owner(exec))) {
        if (selected !== undefined && id !== selected) continue
        const hits = await files.search({ libraryId: id }, query, exec.signal)
        truncated ||= hits.truncated
        for (const item of hits.items) passages.push(item.passage)
      }
      passages.sort((a, b) => b.relevance - a.relevance)
      return { passages: passages.slice(0, 20), truncated: truncated || passages.length > 20 }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_read', hua: read,
    description: '从 start 读取最多 4096 个 UTF-16 单元，续读传 nextStart 和原版本 version。只读免费。',
    parameters: { ...file, start: { type: 'integer' }, limit: { type: 'integer' }, version: { type: 'string' } },
    output: passageOutput,
    async execute({ libraryId, path, version, ...args }, exec) {
      const { passage, nextStart } = await files.passage(visible(exec, libraryId), path, {
        ...args, ...(version !== undefined && { version: brandString<KnowledgeVersion>(version) }),
      }, exec.signal)
      return { passages: [passage], truncated: nextStart !== undefined, ...(nextStart !== undefined && { nextStart }) }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_create', hua: draft,
    description: '新建独立本地知识库。不会自动引用，使用前请按用户指名调用 knowledge_reference。免费。',
    parameters: { name: required, description: { type: 'string' }, cover: { type: 'string' } },
    output: receipt,
    execute(args) {
      const library = knowledge.createLibrary(args)
      return Promise.resolve({ libraryId: library.id, name: library.name })
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_reference', hua: draft,
    description: '按完整库名加入或移除引用，默认仅本对话。范围外的库须由本轮用户明确指名。workspace 和 work 只指当前工作区或作品。免费。',
    parameters: {
      name: required, enabled,
      target: { type: 'string', enum: ['conversation', 'workspace', 'work'] },
    },
    output: receipt,
    async execute({ name, enabled, target = 'conversation' }, exec) {
      const current = owner(exec)
      const key = name.trim().normalize('NFC')
      const known = knowledge.effective(current).find(item => item.name === key)
      if (!known || target !== 'conversation') await namedByUser(exec, key)
      const book = known ?? knowledge.libraries().find(item => item.name === key)
      if (!book) invalid('请核对用户指明的知识库全名。')
      const parent = knowledge.parentOwner(current)
      if (target === 'conversation') knowledge.reference({ kind: 'conversation', id: current.id }, book.id, enabled)
      else if (parent?.kind === target) knowledge.reference(parent, book.id, enabled)
      else invalid('当前会话没有这个引用对象。')
      return { libraryId: book.id, name: book.name }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_add', hua: draft,
    description: '向已引用的知识库添加一份文本资料或新建文件夹，重名不覆盖。免费。',
    parameters: {
      libraryId, name: required, folder: { type: 'string' }, text: { type: 'string' },
      kind: { type: 'string', enum: ['folder', 'file'] },
    },
    output: receipt,
    async execute({ libraryId, name, text, folder = '知识库', kind = 'file' }, exec) {
      if (kind === 'folder' && text !== undefined) invalid('文件夹不能带正文。')
      const path = await files.create({ libraryId: visible(exec, libraryId) }, { kind, folder, name, ...(text !== undefined && { text }) })
      return { libraryId, path }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_save', hua: draft,
    description: '依据 knowledge_read 返回的版本替换一份资料的完整正文，冲突时先重读。免费。',
    parameters: { ...file, version, text: required },
    output: receipt,
    async execute({ libraryId, path, version, text }, exec) {
      const result = await files.write({ libraryId: visible(exec, libraryId) }, path, text, brandString<KnowledgeVersion>(version))
      if (result.status === 'conflict') invalid('资料已修改或删除，请重读并合并后再保存。')
      return { libraryId, path, version: result.version }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_move', hua: draft,
    description: '在同一知识库中移动或改名，目标为完整库内路径，重名不覆盖。免费。',
    parameters: { ...file, target: path },
    output: receipt,
    async execute({ libraryId, path, target }, exec) {
      await files.move({ libraryId: visible(exec, libraryId) }, path, target)
      return { libraryId, path: target }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_remove', hua: draft,
    description: '将资料或文件夹移至本库最近删除，返回恢复路径。免费。',
    parameters: file, output: receipt,
    async execute({ libraryId, path }, exec) {
      const removed = await files.trash({ libraryId: visible(exec, libraryId) }, path)
      return { libraryId, path: removed.path }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_deleted', hua: read,
    description: '列出已引用知识库最近删除的资料和文件夹，返回可恢复的路径。只读免费。',
    parameters: { libraryId },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          items: { type: 'array', required: true, items: {
            type: 'object', additionalProperties: false, properties: { path, original: required, deletedAt: { type: 'integer', required: true } },
          } },
        },
      },
      render,
    },
    async execute({ libraryId }, exec) {
      return { items: [...await files.listDeleted({ libraryId: visible(exec, libraryId) })] }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_restore', hua: draft,
    description: '恢复一项已删除的资料或文件夹，重名时追加序号。免费。',
    parameters: file, output: receipt,
    async execute({ libraryId, path }, exec) {
      return { libraryId, path: await files.restore({ libraryId: visible(exec, libraryId) }, path) }
    },
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'knowledge_always', hua: draft,
    description: '设置指定资料是否在引用该库的每轮请求中都带上全文。免费。',
    parameters: { ...file, enabled }, output: receipt,
    async execute({ libraryId, path, enabled }, exec) {
      await files.setAlways(visible(exec, libraryId), path, enabled)
      return { libraryId, path }
    },
  }))
}
