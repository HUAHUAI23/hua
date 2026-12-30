/** 文档工具与编辑器共用 Host 的版本、依据和写入检查。 */
import { WRITING_SCOPE, isWritingSession } from '@hua/documents/types'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { InferArgs, InferValue, ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText, productionProject } from '@hua/agent-kit'
import { DocumentError, type DocumentId, type DocumentKind, type DocumentScope } from '@hua/documents'
import type {} from '@hua/canvas'
import { assetNames } from '@hua/story-assets/types'
import { isUuidV7, type CanvasId, type ProjectId } from '@hua/ids'

import { registerKnowledgeTools } from './knowledge.ts'

export const name = 'hua-tool-documents'
export const inject = ['huaTools', 'documents', 'canvasSelection', 'canvas', 'storyAssets']

const scope = {
  type: 'object', additionalProperties: false,
  description: '文档所属工作区的项目范围和 UUIDv7。省略时使用会话所在工作区。',
  properties: {
    kind: { type: 'string', required: true, enum: ['project', 'canvas'] },
    id: { type: 'string', required: true },
  },
} as const
const kind = { type: 'string', enum: ['script', 'storyboard', 'text'] } as const
const documentId = { type: 'string', required: true, description: '文档或作品工具返回的文档 ID。' } as const
const version = { type: 'integer', required: true } as const
const body = {
  content: { type: 'string', required: true, description: '新版本的完整正文。' },
  basisRefs: {
    type: 'array', description: '实际引用的上游文档及版本。保存时省略沿用原依据，传 [] 清空。',
    items: { type: 'object', additionalProperties: false, properties: { documentId, version } },
  },
} as const
const offset = { type: 'integer', description: '从 0 开始，续读时使用 nextOffset。' } as const
const maxRead = 4096
const maxList = 50
const listParameters = { scope, kind, offset, limit: { type: 'integer', description: '每页 1–50 条，默认 50。' } } as const
const historyParameters = { documentId, offset, limit: listParameters.limit } as const
const restoreParameters = { documentId, version, expectedVersion: version } as const
const readParameters = {
  documentId, version: { type: 'integer', description: '省略读取最新版，续读应指定首段返回的版本。' },
  offset, limit: { type: 'integer', description: '每页 1–4096 个 UTF-16 单元，默认 4096。' },
  range: {
    type: 'object', additionalProperties: false,
    description: 'UTF-16 半开区间 [from, to)，最多 4096 个单元，与 offset、limit 互斥。',
    properties: { from: { type: 'integer', required: true }, to: { type: 'integer', required: true } },
  },
} as const
const createParameters = {
  scope, kind: { ...kind, required: true }, title: { type: 'string', required: true }, ...body,
} as const
const saveParameters = {
  documentId, expectedVersion: { ...version, description: '上次读取并据以修改的版本号。' }, ...body,
} as const

function invalid(message: string): never {
  throw new HarnessError(message, 'HUA_DOC_INVALID_ARGS')
}

function documentProject(ctx: Context, exec: ToolExecution, kind?: DocumentKind) {
  const session = exec.agent?.session
  if (!session) return
  if (isWritingSession(session.id) && kind !== 'storyboard') return WRITING_SCOPE.id
  return productionProject(ctx, session)
}

function parseScope(ctx: Context, exec: ToolExecution, value: InferArgs<typeof listParameters>['scope'], kind?: DocumentKind): DocumentScope {
  const projectId = documentProject(ctx, exec, kind)
  if (projectId) {
    if (value && (value.kind !== 'project' || value.id !== projectId)) invalid('请使用当前工作区。')
    return { kind: 'project', id: projectId }
  }
  if (!value) {
    if (!exec.agent) return invalid('请在对话中调用，或指定文档所属项目或独立画布。')
    const id = ctx.canvasSelection.target(ctx.canvas, exec.agent.session, exec)
    const { projectId } = ctx.canvas.get(id)
    return projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id }
  }
  if (!isUuidV7(value.id)) invalid('请提供项目或独立画布的小写 UUIDv7。')
  return value.kind === 'project'
    ? { kind: 'project', id: brandString<ProjectId>(value.id) }
    : { kind: 'canvas', id: brandString<CanvasId>(value.id) }
}

function parseId(id: string): DocumentId {
  if (!isUuidV7(id)) invalid('请用 doc_list 查询有效的文档 ID。')
  return brandString<DocumentId>(id)
}

function positive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function authorship({ basisRefs }: InferArgs<typeof body>) {
  const author = 'agent' as const
  if (!basisRefs) return { author }
  return {
    author,
    basisRefs: basisRefs.map(ref => {
      if (!isUuidV7(ref.documentId) || !positive(ref.version)) throw new DocumentError('HUA_DOC_INVALID_BASIS')
      return { documentId: brandString<DocumentId>(ref.documentId), version: ref.version }
    }),
  }
}

function page(args: { offset?: number; limit?: number }, maximum: number) {
  const { offset = 0, limit = maximum } = args
  if (!Number.isSafeInteger(offset) || offset < 0 || !positive(limit) || limit > maximum) {
    invalid(`offset 必须是非负整数，limit 必须是 1 到 ${maximum} 之间的整数。`)
  }
  return { offset, limit }
}

async function call<T>(parameters: object, args: object, operation: () => T): Promise<T> {
  if (Object.keys(args).some(key => !Object.hasOwn(parameters, key))) {
    invalid(`请只提供这些参数：${Object.keys(parameters).join('、')}。`)
  }
  try {
    return await operation()
  } catch (error) {
    if (!(error instanceof DocumentError)) throw error
    const advice = {
      HUA_DOC_NOT_FOUND: '文档不存在，请用 doc_list 刷新文档 ID。',
      HUA_DOC_VERSION_NOT_FOUND: '版本不存在，请省略 version 用 doc_read 读取最新版。',
      HUA_DOC_VERSION_CONFLICT: `文档已更新到第 ${error.currentVersion} 版。请用 doc_read 重读最新版，合并更改后用新的 expectedVersion 保存，勿直接重试。`,
      HUA_DOC_INVALID_RANGE: '读取区间无效，请检查 UTF-16 起止位置，或用 doc_read 分页读取。',
      HUA_DOC_INVALID_BASIS: '依据无效，请用 doc_read 确认上游文档 ID 和版本号。',
      HUA_DOC_STORAGE_FAILED: '无法确认文档状态，请检查本地存储并重新查询文档，勿自动重试写入。',
    }
    throw new HarnessError(advice[error.code], error.code)
  }
}

const changeSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    documentId, version, action: { type: 'string', required: true, enum: ['created', 'saved'] },
    basisRefs: { ...body.basisRefs, required: true },
  },
} as const
type Change = InferValue<typeof changeSchema>
const changeOutput = {
  schema: changeSchema,
  render: (_args: object, value: Change) => huaToolText(
    `已${value.action === 'created' ? '创建' : '保存'}文档 ${value.documentId}，第 ${value.version} 版。`,
  ),
  presentationMeta: (_args: object, value: Change) => ({
    schema: 'hua.document.changed.v1', version: 1, action: value.action, documentId: value.documentId,
    documentVersion: value.version, basisRefs: value.basisRefs,
  }),
}

/**
 * 在调用方的 preset 作用域注册即时文档工具。
 * @param ctx - 决定工具可见范围并提供文档服务的上下文。
 */
export function apply(ctx: Context): void {
  ctx.inject(['knowledge', 'knowledgeFiles'], registerKnowledgeTools)
  const documents = ctx.documents
  function ownedId(value: string, exec: ToolExecution) {
    const id = parseId(value)
    const { scope, kind } = documents.read(id).document
    if (kind !== 'storyboard' && scope.kind === WRITING_SCOPE.kind && scope.id === WRITING_SCOPE.id) return id
    const project = documentProject(ctx, exec, kind)
    if (project && (scope.kind !== 'project' || scope.id !== project)) throw new DocumentError('HUA_DOC_NOT_FOUND')
    return id
  }
  function encodeContent(owner: DocumentScope, documentKind: DocumentKind, content: string) {
    if (documentKind !== 'storyboard' || !content.includes('@')) return content
    const projectId = owner.kind === 'canvas' ? ctx.canvas.get(owner.id).projectId : undefined
    const assets = ctx.storyAssets.list(projectId ? { kind: 'project', id: projectId } : owner)
    const { text, choices } = assetNames(assets).encode(content)
    if (choices.length) invalid(`同名素材需要注明类型，请使用 ${choices.join('、')}。`)
    return text
  }

  ctx.huaTools.register(defineHuaTool({
    name: 'doc_list',
    description: '查找当前工作区中的文档。返回标题、ID、类型和当前版本，不含正文。只读免费。',
    parameters: listParameters,
    hua: { sideEffect: 'read', kind: 'instant' },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          documents: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                id: { type: 'string', required: true }, title: { type: 'string', required: true },
                kind: { ...kind, required: true }, currentVersion: version,
              },
            },
          },
          nextOffset: { type: 'integer' },
        },
      },
      render: (_args, value) => huaToolText(JSON.stringify(value)),
    },
    execute: (args, exec) => call(listParameters, args, () => {
      const { offset, limit } = page(args, maxList)
      if (!args.scope && exec.agent && !isWritingSession(exec.agent.session.id) && !ctx.canvas.projectForSession?.(exec.agent.session.id, exec.agent.session.header.cwd) && !ctx.canvasSelection.current(ctx.canvas, exec.agent.session)) return { documents: [] }
      const views = documents.list(parseScope(ctx, exec, args.scope, args.kind), args.kind ? { kind: args.kind } : undefined)
      return {
        documents: views.slice(offset, offset + limit).map(({ id, title, kind, currentVersion }) => ({ id, title, kind, currentVersion })),
        ...(offset + limit < views.length ? { nextOffset: offset + limit } : {}),
      }
    }),
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'doc_read',
    description: '按文档 ID 分页或按范围读取当前或历史正文，返回版本和上游依据。保存前读完所需版本。只读免费。',
    parameters: readParameters,
    hua: { sideEffect: 'read', kind: 'instant', requires: ['document'] },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          documentId, version, currentVersion: version, content: body.content,
          basisRefs: { ...body.basisRefs, required: true }, nextOffset: { type: 'integer' },
        },
      },
      render: (_args, value) => huaToolText(JSON.stringify(value)),
    },
    execute: (args, exec) => call(readParameters, args, () => {
      const { range, version } = args
      if (version !== undefined && !positive(version)) invalid('version 必须是从 1 开始的版本号。')
      if (range && (args.offset !== undefined || args.limit !== undefined || range.to - range.from > maxRead)) {
        invalid(`range 最多读取 ${maxRead} 个 UTF-16 单元，请勿与 offset 或 limit 同传。`)
      }
      const { offset, limit } = page(args, maxRead)
      const result = documents.read(ownedId(args.documentId, exec), {
        ...(version === undefined ? {} : { version }), ...(range ? { range } : {}),
      })
      const { content } = result
      if (offset > content.length) throw new DocumentError('HUA_DOC_INVALID_RANGE')
      let end = range ? content.length : Math.min(offset + limit, content.length)
      if (end < content.length && /[\uD800-\uDBFF]/u.test(content.charAt(end - 1))) {
        if (--end === offset) invalid('当前字符需要两个 UTF-16 单元，请增大 limit。')
      }
      return {
        documentId: result.documentId, version: result.version, currentVersion: result.document.currentVersion,
        basisRefs: result.basisRefs.map(ref => ({ ...ref })), content: content.slice(offset, end),
        ...(end < content.length ? { nextOffset: end } : {}),
      }
    }),
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'list_doc_versions',
    description: '分页查看文档版本、时间、作者与上游依据。用 doc_read 读取指定版本正文。只读免费。',
    parameters: historyParameters,
    hua: { sideEffect: 'read', kind: 'instant' },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          versions: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                id: { type: 'string', required: true }, documentId, version,
                author: { type: 'string', required: true }, createdAt: { type: 'integer', required: true },
                basisRefs: { ...body.basisRefs, required: true },
              },
            },
          },
          nextOffset: { type: 'integer' },
        },
      },
      render: (_args, value) => huaToolText(JSON.stringify(value)),
    },
    execute: (args, exec) => call(historyParameters, args, () => {
      const { offset, limit } = page(args, maxList)
      const history = documents.history(ownedId(args.documentId, exec))
      return {
        versions: history.slice(offset, offset + limit).map(row => ({ ...row, basisRefs: [...row.basisRefs] })),
        ...(offset + limit < history.length ? { nextOffset: offset + limit } : {}),
      }
    }),
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'check_doc_sources',
    description: '检查当前文档的上游依据是否已变更，返回引用版本和最新版本（缺失时为 null）。只读免费。',
    parameters: { documentId },
    hua: { sideEffect: 'read', kind: 'instant' },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          stale: { type: 'boolean', required: true },
          changes: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: { documentId, version, currentVersion: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] } },
            },
          },
        },
      },
      render: (_args, value) => huaToolText(JSON.stringify(value)),
    },
    execute: (args, exec) => call({ documentId }, args, () => {
      const { stale, changes } = documents.staleness(ownedId(args.documentId, exec))
      return { stale, changes: [...changes] }
    }),
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'restore_doc_version',
    description: '把历史 version 的正文和依据追加为新版。expectedVersion 必须是已核对的当前版本，冲突后请重新核对。免费写入草稿。',
    parameters: restoreParameters,
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['document'], produces: ['document'] },
    output: changeOutput,
    execute: (args, exec) => call(restoreParameters, args, (): Change => {
      if (!positive(args.version) || !positive(args.expectedVersion)) invalid('历史版本和当前版本必须是正整数。')
      const result = documents.restoreVersion(ownedId(args.documentId, exec), args.version, {
        expectedVersion: args.expectedVersion, author: 'agent',
      })
      return { action: 'saved', documentId: result.documentId, version: result.version, basisRefs: [...result.basisRefs] }
    }),
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'doc_create',
    description: '需要新文档时，提供类型、标题和全文，默认使用会话所在工作区，创建第 1 版并返回文档 ID。免费写入草稿。',
    parameters: createParameters,
    hua: { sideEffect: 'draft', kind: 'instant', produces: ['document'] },
    output: changeOutput,
    execute: (args, exec) => call(createParameters, args, (): Change => {
      if (!args.title.trim()) invalid('请提供非空文档标题。')
      const owner = parseScope(ctx, exec, args.scope, args.kind)
      const content = encodeContent(owner, args.kind, args.content)
      const input = { kind: args.kind, title: args.title, content, ...authorship(args) }
      const view = documents.create(owner, input)
      return { action: 'created', documentId: view.id, version: view.currentVersion, basisRefs: input.basisRefs ?? [] }
    }),
  }))

  ctx.huaTools.register(defineHuaTool({
    name: 'doc_save',
    description: '修改已有文档时，用读到的 expectedVersion 和完整正文追加新版本。冲突时重读并合并，切勿覆盖并发修改。免费写入草稿。',
    parameters: saveParameters,
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['document'], produces: ['document'] },
    output: changeOutput,
    execute: (args, exec) => call(saveParameters, args, (): Change => {
      if (!positive(args.expectedVersion)) invalid('请用 doc_read 确认 expectedVersion，版本号从 1 开始。')
      const id = ownedId(args.documentId, exec)
      const { document } = documents.read(id)
      const result = documents.save(id, encodeContent(document.scope, document.kind, args.content), {
        expectedVersion: args.expectedVersion, ...authorship(args),
      })
      return {
        action: 'saved', documentId: result.documentId, version: result.version,
        basisRefs: result.basisRefs.map(ref => ({ ...ref })),
      }
    }),
  }))
}
