/** 工作台工具与 Agent 作用域一起装卸，所有读写都由 Host 的 PLY 服务执行。 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type InferArgs, type ParameterSchemaSpec, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@hua/connections'
import { DocumentError, type BasisRef, type DocumentScope } from '@hua/documents'
import { isWritingSession } from '@hua/documents/types'
import { autoWriteAmount, admitMaterialAttachment, BUILTIN_METHOD_ID, MAX_EPISODES, defaultMethod, writingSessionId, exportMethod, previewMethodImport, PlaybookError, type AutoWriteId, type AutoWriteRequest, type CharacterId, type CheckpointId, type ReopenManuscript, type ReopenTarget, type MethodId, type PlaybookErrorCode, type RequestId, type ScriptChange, type RunId, type ScriptId, type StageId } from '@hua/playbooks'
import { checkKeys, create, definition, basis, document, episode, focus, integer, position, publish, text } from './input.ts'
import { autoWriting, builtinLanguage, libraryMethod, lookup, preview, read, receipt, running, scoped } from './read.ts'
import { listRevisions, prepareRevision, prepareRewrite, reverse, revisions, rewrite } from './draft.ts'
import { exportWork, planExport } from './export-work.ts'
import { binding, withAccess, type PlaybookToolAccess } from './access.ts'

export { getPlaybookToolAccess, type PlaybookToolAccess, type PlaybookToolAccessOptions } from './access.ts'

export const name = 'hua-tool-playbooks'
export const inject = ['huaTools']

type Result = { status: string } & Record<string, JsonValue>

function output(tool: string) {
  return {
    schema: { type: 'object', properties: { status: text }, additionalProperties: true } as const,
    render: (_args: object, { scope: _scope, canvasId: _canvasId, ...summary }: Result) => huaToolText(JSON.stringify(summary)),
    presentationMeta: (_args: object, value: Result) => ({ schema: 'hua.playbook.v1', version: 1, tool, ...value }),
  }
}

/** 缺价可穿透审批门控：“缺少模型价格”开头与“（模型：…）”结尾供对话卡片提供价格设置入口。 */
class PlaybookPriceMissingError extends ToolArgsError {
  override readonly code: PlaybookErrorCode

  constructor(error: PlaybookError) {
    super([`缺少模型价格，无法估价。请用户在“设置 → AI 服务”填写该模型的价格后重新估价（模型：${error.details.model ?? ''}）`])
    this.name = 'PlaybookPriceMissingError'
    this.code = error.code
    this.cause = error
  }
}

function failure(error: unknown): never {
  if (!(error instanceof PlaybookError)) {
    throw new HarnessError('工作台结果未确认，请核对记录，勿自动重试。', 'HUA_PLY_OUTCOME_UNKNOWN')
  }
  if (error.code === 'HUA_PLY_UNREADABLE_ATTACHMENT') {
    throw new HarnessError('附件无法完整读取。请使用较短、有文字的 UTF-8 文本或 Markdown 文件。', error.code)
  }
  if (error.code === 'HUA_PLY_BUSY') {
    throw new HarnessError('作品有运行中、待确认或结果未核实的任务，请先处理该任务。', error.code)
  }
  if (error.details.priceMissing) throw new PlaybookPriceMissingError(error)
  const { scriptId, runId, revision, causeCode, model, positions, changes } = error.details
  const details = {
    scriptId,
    runId,
    revision,
    causeCode,
    ...(model ? { model } : {}),
    positions: positions?.slice(0, 1),
    changes: changes?.slice(0, 1),
  }
  throw new HarnessError(`${error.code} ${JSON.stringify(details)} 请核对工作台状态，勿自动重试。`, error.code)
}

async function authorize(ctx: Context, exec: ToolExecution, access: PlaybookToolAccess, reason: string) {
  const approval = ctx.get('approval')
  if (!exec.agent || !approval) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
  const answer = await approval.request({
    agent: exec.agent, toolName: exec.name, callId: exec.callId, signal: exec.signal,
    reason: `请确认本次工作台操作，付费授权不包含此决定。${reason}`,
  }, exec.name === 'playbook_export_work' || exec.name === 'playbook_episode_count' || exec.name === 'playbook_rewrite_selection' ? 'confirmation' : 'permission')
  if (answer !== 'allowed-once' || !isDeepStrictEqual(access, binding(exec))) {
    throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
  }
}

const edit = { scriptId: text, expectedRevision: integer } as const
const step = { ...edit, position: { ...position, required: true } } as const
const runInput = {
  ...step, authorRequest: { type: 'string', description: '本轮写作要求。' },
  referenceKey: { type: 'string', description: '先用 playbook_read 的 references 查看参考与版本。有 pendingVersion 时让作者选择，采用修改先逐份 playbook_amend 再重读，仍用已采用稿才传该次预览的 referenceKey。' },
  syncDrafts: { type: 'array', items: { type: 'string' }, description: '批量更新时按 playbook_read 的 affected 顺序传勾选的 checkpointId，position 指向首份。每次只写一份，逐处确认后重读 pendingSync 再继续。' },
  fromScratch: { type: 'boolean', description: '仅作者明确要求从头重写时传 true，默认基于本步最新采用稿重跑。' },
  candidateRunId: { type: 'string', description: '替换待审稿时传当前运行 ID。带要求时在原稿上修改，不带要求时从头重写。' },
  candidateText: { type: 'string', description: '仅在作者手改后随修改意见传入完整候选正文。' },
  continueRunId: { type: 'string', description: '停下的运行 ID，保留它已写出的正文，按 authorRequest 从断点接着写。插话时先用 check_task 确认 continuable 为 true 才可停下续写，结果有 candidateRunId 时一并传入。' },
  requestId: { ...text, description: '非空幂等键。重做换新键，结果不明先核对。' },
} as const

const autoWriteInput = {
  ...edit,
  stageId: { ...text, description: '已确认集数的分集阶段 ID。' },
  toEpisode: { ...integer, description: '连写终点集号（1 至总集数），包含该集。' },
  requestId: { ...text, description: '非空幂等键。暂停后继续或重试时换新键。' },
} as const

function checkRunIds(args: InferArgs<typeof runInput>): void {
  if ((args.continueRunId !== undefined && !args.continueRunId.trim())
    || (args.candidateRunId !== undefined && !args.candidateRunId.trim())) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
}

function estimateAutoWrite(ctx: Context, args: InferArgs<typeof autoWriteInput>, exec: ToolExecution) {
  checkKeys(args, autoWriteInput)
  if (!args.requestId.trim()) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT')
  if (!args.stageId.trim() || args.toEpisode < 1 || args.toEpisode > MAX_EPISODES) {
    throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  }
  const access = binding(exec)
  const request: AutoWriteRequest = {
    scriptId: brandString<ScriptId>(args.scriptId),
    expectedRevision: args.expectedRevision,
    stageId: brandString<StageId>(args.stageId),
    toEpisode: args.toEpisode,
  }
  const owner = exec.agent ? { owner: exec.agent } : undefined
  const { work, quote } = withAccess(access, () => {
    const loaded = scoped(access.scope, ctx.playbooks.read(request.scriptId))
    return { work: loaded, quote: ctx.playbooks.estimateAutoWrite(request) }
  }, undefined, owner)
  const stage = work.method.stages.find(item => item.id === request.stageId)
  const quotaSource = ctx.get('connections')?.sourceFor('llm') ?? 'byok'
  const route = quote.firstStep.route
  return {
    access,
    quote,
    quotaSource,
    workTitle: work.title,
    stageTitle: stage?.title ?? request.stageId,
    ...(route && { route: { provider: route.provider, model: route.model, mode: route.mode } }),
    requestId: brandString<RequestId>(args.requestId),
  }
}

function estimate(ctx: Context, args: InferArgs<typeof runInput>, exec: ToolExecution) {
  checkKeys(args, runInput)
  checkRunIds(args)
  if (args.candidateText !== undefined && !args.candidateRunId) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  if (!args.requestId.trim()) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT')
  const access = binding(exec)
  const scriptId = brandString<ScriptId>(args.scriptId)
  const location = focus(args.position)
  const quote = withAccess(access, () => {
    scoped(access.scope, ctx.playbooks.read(scriptId, location))
    return ctx.playbooks.estimate({
      scriptId, expectedRevision: args.expectedRevision, ...location,
      ...(args.candidateRunId !== undefined && { candidate: {
        runId: brandString<RunId>(args.candidateRunId), ...(args.candidateText !== undefined && { text: args.candidateText }),
      } }),
      ...(args.continueRunId !== undefined && { continueFrom: brandString<RunId>(args.continueRunId) }),
      ...(args.referenceKey !== undefined && { referenceKey: args.referenceKey }),
      ...(args.syncDrafts !== undefined && { syncDrafts: args.syncDrafts.map(id => brandString<CheckpointId>(id)) }),
      ...(args.fromScratch !== undefined && { fromScratch: args.fromScratch }),
      ...(args.authorRequest !== undefined && { authorRequest: args.authorRequest }),
    })
  }, undefined, exec.agent ? { owner: exec.agent } : undefined)
  const quotaSource = ctx.get('connections')?.sourceFor('llm') ?? 'byok'
  return { access, quote, quotaSource, requestId: brandString<RequestId>(args.requestId) }
}

function createFromDocument(ctx: Context, exec: ToolExecution, scope: DocumentScope, title: string, methodId: MethodId, source: BasisRef) {
  let original
  try {
    original = ctx.documents.read(source.documentId)
  } catch (cause) {
    if (!(cause instanceof DocumentError)) throw cause
    const code = cause.code === 'HUA_DOC_NOT_FOUND' ? 'HUA_PLY_NOT_FOUND' : 'HUA_PLY_STORAGE_FAILED'
    throw new PlaybookError(code, { causeCode: cause.code }, { cause })
  }
  const doc = original.document
  if (doc.scope.kind === scope.kind && doc.scope.id === scope.id) {
    return ctx.playbooks.create(scope, { title, methodId, source })
  }
  const session = exec.agent?.session
  if (!session || isWritingSession(session.id) || doc.scope.kind !== 'project'
    || doc.scope.id !== ctx.get('canvas')?.projectForSession?.(session.id, session.header.cwd)) {
    throw new PlaybookError('HUA_PLY_NOT_FOUND')
  }
  if (doc.kind === 'storyboard') throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  if (doc.currentVersion !== source.version) throw new PlaybookError('HUA_PLY_STALE_INPUT', {
    changes: [{ ...source, position: null, currentVersion: doc.currentVersion }],
  })
  const requestId = brandString<RequestId>(`playbook_create:${session.id}:${exec.callId}`)
  return ctx.playbooks.createFromText(scope, { title, methodId, text: original.content, requestId }, 'agent')
}

function register(ctx: Context): void {
  function instant<const S extends ParameterSchemaSpec>(
    tool: string, description: string, sideEffect: 'read' | 'draft', parameters: S,
    execute: (args: InferArgs<S>, scope: DocumentScope, exec: ToolExecution) => Result | Promise<Result> | { reason: string, commit(exec: ToolExecution): Result | Promise<Result> } | { prepare(): Promise<void>, commit(): Result },
    confirm?: (args: InferArgs<S>) => string,
  ) {
    const entry = defineHuaTool({
      name: tool, description, parameters, output: output(tool),
      hua: { kind: 'instant', sideEffect, requires: ['playbooks'] },
      async execute(args, exec) {
        try {
          checkKeys(args, parameters)
          const access = binding(exec)
          const input = structuredClone(args)
          if (confirm) await authorize(ctx, exec, access, confirm(input))
          const owner = exec.agent ? { owner: exec.agent } : undefined
          const planned = await withAccess(access, () => execute(input, access.scope, exec), undefined, owner)
          if ('status' in planned) return { ...planned, scope: access.scope }
          if ('prepare' in planned) {
            await planned.prepare()
            exec.signal.throwIfAborted()
            if (!isDeepStrictEqual(access, binding(exec))) throw new PlaybookError('HUA_PLY_NOT_FOUND')
          } else await authorize(ctx, exec, access, planned.reason)
          const result = await withAccess(access, () => planned.commit(exec), undefined, owner)
          return { ...result, scope: access.scope }
        } catch (error) {
          if (exec.signal.aborted) throw error
          if ((tool === 'playbook_continue' || tool === 'playbook_redo_step') && error instanceof PlaybookError) {
            if (error.code === 'HUA_PLY_BUSY') throw new HarnessError('作品有未结束的任务，请处理后重新预览。', error.code)
            if (error.code === 'HUA_PLY_STALE_INPUT' || error.code === 'HUA_PLY_REVISION_CONFLICT') {
              throw new HarnessError('作品或稿件已变化，请重新读取和预览，勿自动重试。', error.code)
            }
          }
          if (error instanceof HarnessError && !(error instanceof PlaybookError)) throw error
          failure(error)
        }
      },
    })
    ctx.effect(() => ctx.huaTools.register(entry), tool)
  }

  instant('playbook_read', '用 affected 列出受影响稿件和原因，suggestions 按位置查看待审更新的修改序号与对照。用 models 查看步骤可选模型。用 references 核对当前步骤的参考、版本和 referenceKey，referencesConfirmed 为真时可沿用原选择。读方法（含内置 builtin）或作品列表、方法步骤、作品当前状态与创作备注（script），或按位置读检查点历史、分集、作品资料（materials）、作品人物、差异和未整理原因（characters 的 sync）与过期依据。按用户要求传 prompt 和 position 预览步骤发送内容。续页传回 next 中的字段。unfinished 按位置分页读取未完成稿，改写时传回同一份 draft。candidates 按位置列出可取回的历史候选，正文用 doc_read。', 'read', read,
    (args, scope) => lookup(ctx.playbooks, scope, args))

  instant('playbook_publish', '发布新的不可变写作方法，返回方法 ID 和阶段摘要。步骤只能引用先前的输出。', 'draft', publish,
    (args, scope) => preview(ctx.playbooks.publish(scope, definition(args))))

  const namedMethod = { methodId: text, name: text } as const
  instant('playbook_copy', '复制内置或个人方法并命名，返回新方法 ID。原方法和作品不变。', 'draft',
    { ...namedMethod, language: builtinLanguage }, ({ methodId, name, language }, scope) => {
      if (methodId === BUILTIN_METHOD_ID) {
        return preview(ctx.playbooks.publish(scope, { ...defaultMethod(language ?? 'zh-Hans'), name: name.trim() }))
      }
      return preview(ctx.playbooks.copyMethod(scope, brandString<MethodId>(methodId), name))
    })
  instant('playbook_rename_method', '重命名个人方法，返回新方法 ID。已有作品继续沿用原方法。', 'draft', namedMethod,
    (args, scope) => preview(ctx.playbooks.renameMethod(scope, brandString<MethodId>(args.methodId), args.name)))
  instant('playbook_delete_method', '经确认删除个人方法，保留已有作品。', 'draft', { methodId: text },
    (args, scope) => {
      ctx.playbooks.deleteMethod(scope, brandString<MethodId>(args.methodId))
      return { status: 'deleted', methodId: args.methodId }
    }, () => '从方法库删除该方法？已有作品仍可继续写。')
  instant('playbook_activate', '设为新建作品的默认方法。传 null 恢复内置方法。', 'draft',
    { methodId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true } }, (args, scope) => {
      ctx.playbooks.setDefaultMethod(scope, args.methodId === null || args.methodId === BUILTIN_METHOD_ID ? null : brandString<MethodId>(args.methodId))
      return { status: 'activated', methodId: args.methodId }
    })
  instant('playbook_import', '导入完整的 hua 或 mina v4 方法包 JSON。先预览名称、阶段与模块数，用户确认后新增。', 'draft',
    { json: text }, (args, scope) => preview(ctx.playbooks.publish(scope, previewMethodImport(args.json))),
    args => {
      const method = previewMethodImport(args.json)
      return `导入「${method.name}」？包含 ${method.stages.length} 个阶段、${method.modules?.length ?? 0} 个模块。不会覆盖已有方法。`
    })
  instant('playbook_export_work', '把作品已采用的正文或各阶段成果导出为 TXT 或 Markdown 文件。确认缺稿和目标路径后新建文件，返回路径。', 'draft',
    exportWork, (args, scope) => planExport(ctx, scope, args))

  instant('playbook_export', '按用户要求导出写作方法 JSON，含完整指导。按 next.offset 续读并顺序拼接片段。', 'read',
    { methodId: text, language: builtinLanguage, offset: { type: 'integer' } }, ({ methodId, language, offset = 0 }, scope) => {
      const file = exportMethod(libraryMethod(ctx.playbooks, scope, methodId, language))
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= file.length) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
      const end = offset + 4000
      return { status: 'exported', methodId, json: file.slice(offset, end), ...(end < file.length && { next: { offset: end, ...(language && { language }) } }) }
    })

  instant('playbook_create', '用内置短剧创作方法（23 步）或已发布方法、当前原文版本创建作品。工作区原文会复制到文字创作，后续用返回的 document 读取副本。到分集阶段才用 playbook_episode_count 确认总集数。', 'draft', create,
    (args, scope, exec) => {
      const { methodId, language, title, source } = args
      if (methodId !== undefined && language !== undefined) throw new PlaybookError('HUA_PLY_INVALID_METHOD')
      const id = methodId === undefined
        ? ctx.playbooks.publish(scope, { ...defaultMethod(language ?? 'zh-Hans'), purpose: 'builtin' }).id
        : brandString<MethodId>(methodId)
      const work = createFromDocument(ctx, exec, scope, title, id, document(source))
      return { status: 'created', scriptId: work.id, revision: work.revision, document: { ...work.source }, position: { ...work.focus },
        ...(work.suggestedEpisodeCount && { suggestedEpisodeCount: work.suggestedEpisodeCount }) }
    })

  instant('playbook_create_from_text', '把提供的原文保存为文档并创建作品。省略 methodId 时使用默认方法，用户可从卡片打开作品。重试沿用同一请求 ID。', 'draft',
    { title: text, methodId: { type: 'string' }, text, requestId: text }, (args, scope) => {
      const selected = args.methodId ?? ctx.playbooks.listMethods(scope).defaultMethod?.id
      const methodId = selected === undefined || selected === BUILTIN_METHOD_ID
        ? ctx.playbooks.publish(scope, { ...defaultMethod('zh-Hans'), purpose: 'builtin' }).id
        : brandString<MethodId>(selected)
      const work = ctx.playbooks.createFromText(scope, {
        ...args, methodId, requestId: brandString<RequestId>(args.requestId),
      }, 'agent')
      return { status: 'created', scriptId: work.id, revision: work.revision, document: { ...work.source }, position: { ...work.focus },
        ...(work.suggestedEpisodeCount && { suggestedEpisodeCount: work.suggestedEpisodeCount }) }
    })

  function target(scope: DocumentScope, args: InferArgs<typeof edit>) {
    const scriptId = brandString<ScriptId>(args.scriptId)
    scoped(scope, ctx.playbooks.read(scriptId))
    return { scriptId, expectedRevision: args.expectedRevision }
  }

  function update(scope: DocumentScope, args: InferArgs<typeof edit>, change: ScriptChange) {
    const work = ctx.playbooks.update(target(scope, args), change, 'agent')
    const character = change.kind === 'addCharacter' ? work.characters?.at(-1) : undefined
    const material = change.kind === 'addMaterial' ? work.supplements?.at(-1)
      : change.kind === 'replaceMaterial' ? work.supplements?.find(item => item.documentId === change.target.documentId) : undefined
    return { status: 'updated', scriptId: work.id, revision: work.revision, title: work.title, archived: work.archived,
      ...(character && { characterId: character.id }),
      ...(material && { documentId: material.documentId, version: material.version }),
      episodeCount: work.episodeCount, position: { ...work.focus } }
  }

  function writeMaterial(scope: DocumentScope, args: InferArgs<typeof edit>,
    change: Extract<ScriptChange, { kind: 'addMaterial' | 'replaceMaterial' }>) {
    const commit = () => update(scope, args, change)
    if (change.fileName === undefined) return commit()
    const view = scoped(scope, ctx.playbooks.read(brandString<ScriptId>(args.scriptId)))
    return { prepare: () => admitMaterialAttachment(ctx, view, args.expectedRevision, change), commit }
  }

  const content = { ...edit, text, fileName: { type: 'string', description: '来自文字附件时传原文件名，text 须为完整正文。' } } as const
  const characterId = (id: string) => brandString<CharacterId>(id)
  const characterFields = {
    goal: { type: 'string' }, personality: { type: 'string' }, relationships: { type: 'string' }, address: { type: 'string' },
  } as const
  instant('playbook_character_add', '为作品新增人物。填写姓名，可附目标、性格、关系与称呼，返回人物 ID 和作品修订。', 'draft',
    { ...edit, name: text, ...characterFields }, ({ scriptId, expectedRevision, ...profile }, scope) =>
      update(scope, { scriptId, expectedRevision }, { kind: 'addCharacter', profile }))
  instant('playbook_character_edit', '只修改指定的人物字段，空串清空设定。对有差异的字段，传原值保留或传建议值采纳。', 'draft',
    { ...edit, id: text, name: { type: 'string' }, ...characterFields }, ({ scriptId, expectedRevision, id, ...patch }, scope) =>
      update(scope, { scriptId, expectedRevision }, { kind: 'editCharacter', id: characterId(id), patch }))
  instant('playbook_character_merge', '把 remove 的设定和步骤选择合并到 keep，保留双方文字并移除原卡。', 'draft',
    { ...edit, keep: text, remove: text }, (args, scope) => update(scope, args, {
      kind: 'mergeCharacters', keep: characterId(args.keep), remove: characterId(args.remove),
    }))
  instant('playbook_character_delete', '从作品删除一张人物卡，既有稿件和画布不变。', 'draft',
    { ...edit, id: text }, (args, scope) => update(scope, args, { kind: 'deleteCharacter', id: characterId(args.id) }))
  instant('playbook_character_select', '设置本步下次写作参考的全部人物 ID，空列表清除选择。', 'draft',
    { ...step, ids: { type: 'array', required: true, items: { type: 'string' } } }, (args, scope) => update(scope, args, {
      kind: 'selectCharacters', position: focus(args.position), ids: args.ids.map(characterId),
    }))
  instant('playbook_character_retry', '只重试本作品 sync 中 failed 的检查点，先解决 reason 所示问题。人物表免费，正文按作品对话模型计入写作用量，不另询问。用 characters 查看结果，unknown 不可重试。', 'draft',
    { ...edit, checkpointId: text }, (args, scope, exec) => {
      const sessionId = exec.agent?.session.id
      if (sessionId && isWritingSession(sessionId) && sessionId !== writingSessionId(brandString<ScriptId>(args.scriptId))) {
        throw new PlaybookError('HUA_PLY_NOT_FOUND')
      }
      return update(scope, args, { kind: 'retryCharacters', checkpointId: brandString<CheckpointId>(args.checkpointId) })
    })

  const materialId = (id: string) => brandString<BasisRef['documentId']>(id)
  instant('playbook_material_add', '为作品添加一份文字或附件资料，返回文档 ID 和版本。默认不选入步骤。', 'draft',
    { ...content, title: text }, (args, scope) => writeMaterial(scope, args, {
      kind: 'addMaterial', title: args.title, text: args.text, ...(args.fileName !== undefined && { fileName: args.fileName }),
    }))
  instant('playbook_material_replace', '用文字或附件替换作品资料的指定版本，返回新版本。不会重写稿件。', 'draft',
    { ...content, target: basis }, (args, scope) => writeMaterial(scope, args, {
      kind: 'replaceMaterial', target: document(args.target), text: args.text, ...(args.fileName !== undefined && { fileName: args.fileName }),
    }))
  instant('playbook_material_rename', '修改作品内的资料名称，返回作品修订。', 'draft',
    { ...edit, documentId: text, title: text }, (args, scope) => update(scope, args, {
      kind: 'renameMaterial', documentId: materialId(args.documentId), title: args.title,
    }))
  instant('playbook_material_remove', '从作品移除一份资料，保留文档和原有稿件，返回作品修订。', 'draft',
    { ...edit, documentId: text }, (args, scope) => update(scope, args, {
      kind: 'removeMaterial', documentId: materialId(args.documentId),
    }))
  instant('playbook_material_select', '指定本步骤下次写作要参考的全部作品资料，传空列表清除选择。返回作品修订。', 'draft',
    { ...step, documentIds: { type: 'array', required: true, items: { type: 'string' } } }, (args, scope) => update(scope, args, {
      kind: 'selectMaterials', position: focus(args.position), documentIds: args.documentIds.map(materialId),
    }))

  instant('playbook_set_creative_notes', '设置整部作品之后每一步写作的长期要求，最多 4000 字符，空字符串清除。返回新修订。', 'draft',
    { ...edit, text }, (args, scope) => update(scope, args, { kind: 'setCreativeNotes', text: args.text }))
  instant('playbook_rename', '修改作品名称，返回作品 ID 和新修订。', 'draft', { ...edit, title: text },
    (args, scope) => update(scope, args, { kind: 'rename', title: args.title }))
  instant('playbook_archive', '将作品移入已归档，返回作品 ID 和新修订。', 'draft', edit,
    (args, scope) => update(scope, args, { kind: 'archive' }))
  instant('playbook_unarchive', '将已归档作品恢复至创作中，返回作品 ID 和新修订。', 'draft', edit,
    (args, scope) => update(scope, args, { kind: 'unarchive' }))
  instant('playbook_delete', '经作者确认删除作品，保留文档与画布内容，返回已删除的作品 ID。', 'draft', edit,
    (args, scope) => {
      const selected = target(scope, args)
      ctx.playbooks.remove(selected)
      return { status: 'deleted', scriptId: selected.scriptId }
    }, args => `删除作品 ${args.scriptId}？文档和画布内容会保留。`)
  instant('playbook_episode_count', '读取作品状态，有 suggestedEpisodeCount 时向作者提出总集数建议，经确认后开始分集。已分集可修改总数（1–100），缩减会删除尾部各集及其采纳稿。', 'draft',
    { ...edit, count: integer }, (args, scope) => {
      const work = scoped(scope, ctx.playbooks.read(brandString<ScriptId>(args.scriptId)))
      if ((!work.episodeCount && !work.suggestedEpisodeCount) || args.count === work.episodeCount
        || args.count < 1 || args.count > MAX_EPISODES) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
      const removal = work.episodeCount && args.count < work.episodeCount
        ? `将删除第 ${args.count + 1} 至 ${work.episodeCount} 集及其采纳稿。` : ''
      return {
        reason: `将《${work.title}》的总集数设为 ${args.count} 集？` + removal,
        commit: () => update(scope, args, { kind: 'setEpisodeCount', count: args.count, confirmed: true }),
      }
    })
  instant('playbook_episode_add', '在分集作品末尾增加一集，返回集数、作品 ID 和新修订。', 'draft', { ...edit, title: text },
    (args, scope) => update(scope, args, { kind: 'addEpisode', title: args.title }))
  instant('playbook_episode_rename', '修改指定集的标题，返回作品 ID 和新修订。', 'draft', { ...edit, episode: integer, title: text },
    (args, scope) => update(scope, args, { kind: 'renameEpisode', episode: args.episode, title: args.title }))
  instant('playbook_episode_delete', '经作者确认删除一集，后续集号前移，返回集数、作品 ID 和新修订。', 'draft',
    { ...edit, episode: integer },
    (args, scope) => update(scope, args, { kind: 'deleteEpisode', episode: args.episode, confirmed: true }),
    args => `删除作品 ${args.scriptId} 的第 ${args.episode} 集及其采纳记录？后续集号将前移。`)

  instant('playbook_handoff', '交接指定集或全剧的确切采纳版本和人物文字副本。不得覆盖画布已有角色或形象。缺稿或过期时返回阻塞路径，不得用最新稿替代。分集回执的 episodeId 是作品内的永久集键。position.episode 仅为显示集号。', 'read',
    { scriptId: text, episode }, (args, scope) => {
      const scriptId = brandString<ScriptId>(args.scriptId)
      const work = scoped(scope, ctx.playbooks.read(scriptId))
      const position = { ...work.method.delivery, episode: args.episode }
      const key = { scriptId, revision: work.revision, position }
      try {
        const episode = args.episode === null ? null : work.episodeKeys[args.episode - 1]
        if (episode === undefined) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
        const { characters, ...document } = ctx.playbooks.handoff(scriptId, args.episode)
        const episodeId = episode === null ? null : { scriptId, episode }
        return { ...key, status: 'handoff', document, episodeId, ...(characters && { characters: characters.map(item => ({ ...item })) }) }
      } catch (error) {
        if (!(error instanceof PlaybookError) || (error.code !== 'HUA_PLY_STALE_INPUT' && error.code !== 'HUA_PLY_MISSING_INPUT')) throw error
        const { changes, positions } = error.details
        return {
          ...key, status: changes?.length ? 'stale' : 'blocked', errorCode: error.code,
          waiting: (positions ?? [position]).slice(0, 2).map(p => ({ ...p })),
          changes: (changes ?? []).slice(0, 1).map(c => ({ ...c, position: c.position && { ...c.position } })),
        }
      }
    })
  const quotes = new WeakMap<ToolExecution, ReturnType<typeof estimate>>()
  const run = defineHuaTool({
    name: 'playbook_run', description: '仅在用户要求写作或改稿时启动单步后台写作，返回运行与 job ID。作品会话的修改意见默认针对当前位置，沿用 scriptId、expectedRevision 和 position。修改待审稿传 candidateRunId、authorRequest 和已提供的手改 candidateText，无需先拒绝。用 check_task 核对。按方法确认方式采纳，勿自动重试。',
    parameters: runInput, output: output('playbook_run'),
    hua: {
      kind: 'job', sideEffect: 'model', requires: ['playbooks'],
      async prepare(args, exec) {
        checkRunIds(args)
        let snapshot: ReturnType<typeof estimate>
        try {
          const access = binding(exec)
          await withAccess(access, () => ctx.playbooks.prepareModel?.(access.scope, {
            scriptId: brandString<ScriptId>(args.scriptId), ...focus(args.position),
          }), undefined,
            exec.agent ? { owner: exec.agent } : undefined)
          exec.signal.throwIfAborted()
          snapshot = estimate(ctx, args, exec)
        } catch (error) {
          if (error instanceof PlaybookError && error.details.priceMissing) failure(error)
          throw error
        }
        quotes.set(exec, snapshot)
        return structuredClone(snapshot.quote.ceiling)
      },
    },
    async execute(args, exec) {
      const granted = quotes.get(exec)
      quotes.delete(exec)
      try {
        if (!granted) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
        exec.signal.throwIfAborted()
        await withAccess(granted.access, () => ctx.playbooks.verifyWritingInputs?.(granted.quote.step.scriptId, 'step', granted.requestId),
          undefined, exec.agent ? { owner: exec.agent } : undefined)
        if (!isDeepStrictEqual(granted, estimate(ctx, args, exec))) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
        const { access, quote, requestId } = granted
        exec.signal.throwIfAborted()
        const result = withAccess(access, () => ctx.playbooks.run(quote.step, quote.id, requestId), quote, {
          ...(exec.agent ? { owner: exec.agent } : {}),
          ...(exec.rootCallId ? { toolCall: { callId: exec.callId, rootCallId: exec.rootCallId } } : {}),
        })
        // 接着写是对作者插话的回应，保留本轮由助手说明怎么处理。其余写作由进度卡显示，结束本轮以免助手反复查询。
        if (args.continueRunId === undefined && (result.state === 'running' || result.state === 'queued')) exec.concludeTurn()
        return {
          ...(quote.route && { model: { provider: quote.route.provider, model: quote.route.model },
            ...(quote.route.mode === 'fallback' && { warning: '指定模型在本机不可用，已跟随作品模型。' }) }),
          ...running(result), scope: access.scope,
          ...(quote.ceiling.currency !== 'UNPRICED' && { estimate: { amount: quote.ceiling.amount, currency: quote.ceiling.currency } }),
        }
      } catch (error) {
        if (exec.signal.aborted) throw error
        failure(error)
      }
    },
  })
  ctx.effect(() => ctx.huaTools.register(run), run.name)

  const autoQuotes = new WeakMap<ToolExecution, ReturnType<typeof estimateAutoWrite>>()
  const autoWrite = defineHuaTool({
    name: 'playbook_auto_write',
    description: '仅在用户明确要求分集连写或继续已暂停的连写时启动后台连写，从该分集阶段首个未完成位置一直写到 toEpisode 并自动采纳通过检查的步骤。汇总预计费用并沿用会话的「询问 / 直接生成」权限与预算。用 check_task（传 autoWriteId）或 playbook_read 查看进度，用 cancel_task（传 autoWriteId 或当前 runId）随时停止。暂停后勿自动重试。',
    parameters: autoWriteInput,
    output: output('playbook_auto_write'),
    hua: {
      kind: 'job',
      sideEffect: 'spend',
      requires: ['playbooks'],
      async estimate(args, exec) {
        const previous = autoQuotes.get(exec)
        let snapshot: ReturnType<typeof estimateAutoWrite>
        try {
          const access = binding(exec)
          await withAccess(access, () => ctx.playbooks.prepareAutoWrite?.(access.scope, {
            scriptId: brandString<ScriptId>(args.scriptId),
            expectedRevision: args.expectedRevision,
            stageId: brandString<StageId>(args.stageId),
            toEpisode: args.toEpisode,
          }), undefined, exec.agent ? { owner: exec.agent } : undefined)
          exec.signal.throwIfAborted()
          snapshot = estimateAutoWrite(ctx, args, exec)
        } catch (error) {
          if (error instanceof PlaybookError && error.details.priceMissing) failure(error)
          throw error
        }
        if (previous && !isDeepStrictEqual(previous.quote, snapshot.quote)) {
          throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
        }
        const { ceiling, ceilings = [] } = snapshot.quote
        // 通用花费门控处理首个币种，其他币种在询问前逐项核对。Host 在派发前再次检查全部金额。
        const policy = ctx.get('huaPolicy')
        for (const cost of ceilings.slice(1)) {
          if (!exec.agent || !policy) throw new PlaybookError('HUA_PLY_BUDGET_UNAVAILABLE')
          if (policy.evaluate(exec.agent.session, exec.name, cost).kind === 'deny_budget') {
            throw new PlaybookError('HUA_PLY_BUDGET_EXCEEDED')
          }
        }
        autoQuotes.set(exec, snapshot)
        return structuredClone(ceiling)
      },
      approvalDetails(_args, exec) {
        const current = autoQuotes.get(exec)
        if (!current) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
        const costs = current.quote.ceilings?.map(item => {
          const { cost, small } = autoWriteAmount(item)
          return small ? `不足 ${cost}` : `预计不超过 ${cost}`
        }) ?? []
        if (current.quote.ceiling.metrics.unpriced) costs.push('未设单价')
        return Promise.resolve({
          target: `《${current.workTitle}》${current.stageTitle} 第 ${String(current.quote.fromEpisode)}–${String(current.quote.toEpisode)} 集（${String(current.quote.stepCount)} 步），${costs.join(' + ') || '未设单价'}`,
          ...(current.route && { model: `${current.route.provider}/${current.route.model}` }),
          quotaSource: current.quotaSource,
        })
      },
    },
    async execute(args, exec) {
      const granted = autoQuotes.get(exec)
      autoQuotes.delete(exec)
      try {
        if (!granted) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
        exec.signal.throwIfAborted()
        await withAccess(granted.access, () => ctx.playbooks.verifyWritingInputs?.(granted.quote.request.scriptId, 'auto', granted.requestId),
          undefined, exec.agent ? { owner: exec.agent } : undefined)
        if (!isDeepStrictEqual(granted, estimateAutoWrite(ctx, args, exec))) {
          throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
        }
        const { access, quote, requestId, route } = granted
        exec.signal.throwIfAborted()
        const result = withAccess(access, () => ctx.playbooks.startAutoWrite(quote.request, quote.id, requestId), quote, {
          ...(exec.agent ? { owner: exec.agent } : {}),
          ...(exec.rootCallId ? { toolCall: { callId: exec.callId, rootCallId: exec.rootCallId } } : {}),
        })
        if (result.state === 'running') exec.concludeTurn()
        return {
          ...(route && {
            model: { provider: route.provider, model: route.model },
            ...(route.mode === 'fallback' && { warning: '指定模型在本机不可用，已跟随作品模型。' }),
          }),
          ...autoWriting(result),
          estimates: (quote.ceilings ?? []).map(({ amount, currency }) => ({ amount, currency })),
          scope: access.scope,
          ...(quote.ceiling.currency !== 'UNPRICED' && { estimate: { amount: quote.ceiling.amount, currency: quote.ceiling.currency } }),
        }
      } catch (error) {
        if (exec.signal.aborted) throw error
        failure(error)
      }
    },
  })
  ctx.effect(() => ctx.huaTools.register(autoWrite), autoWrite.name)

  ctx.huaTools.registerTask('playbook', (id, exec, cancel) => {
    // 只读预设未开放工作台运行控制。
    if (cancel && !ctx.huaTools.get('playbook_run', exec.agent) && !ctx.huaTools.get('playbook_auto_write', exec.agent)) return
    if (!exec.agent) return
    try {
      const access = binding(exec)
      const reconcileAutoWrite = ctx.playbooks.reconcileAutoWrite?.bind(ctx.playbooks)
      if (reconcileAutoWrite) {
        try {
          const auto = withAccess(
            access,
            () => reconcileAutoWrite(brandString<AutoWriteId>(id), cancel),
            undefined,
            { owner: exec.agent },
          )
          scoped(access.scope, ctx.playbooks.read(auto.scriptId))
          const status = auto.terminal ?? auto.state
          return {
            ...autoWriting(auto),
            status,
            taskId: auto.id,
            kind: 'playbook',
            progress: { completed: auto.completedSteps, total: auto.totalSteps },
            cost: { unknownSpend: true },
            resultIds: [],
          }
        } catch (autoError) {
          if (!(autoError instanceof PlaybookError) || autoError.code !== 'HUA_PLY_NOT_FOUND') throw autoError
        }
      }
      const runId = brandString<RunId>(id)
      const run = withAccess(access, () => cancel ? ctx.playbooks.cancel(runId) : ctx.playbooks.reconcile(runId),
        undefined, { owner: exec.agent })
      const ready = ['awaiting_checkpoint', 'applying', 'adopted', 'rejected'].includes(run.state)
      return {
        ...running(run), taskId: run.id, kind: 'playbook', progress: { completed: ready ? 1 : 0, total: 1 },
        cost: run.usage && !run.usage.metrics.unpriced
          ? { amount: run.usage.amount, currency: run.usage.currency, unknownSpend: run.state === 'unknown' }
          : { unknownSpend: true },
        resultIds: ready && run.chainRunId ? [run.chainRunId] : [],
      }
    } catch (error) {
      if (error instanceof PlaybookError && error.code === 'HUA_PLY_NOT_FOUND') return
      failure(error)
    }
  })

  instant('playbook_decide', '仅按作者明确指示采纳、拒绝待审候选，或用 restoreRunId 取回同一修订的历史候选，单独确认。', 'draft',
    { ...edit, runId: text, action: { ...text, enum: ['adopt', 'reject', 'restore'] }, restoreRunId: { type: 'string' },
      acceptChanges: { type: 'array', items: { type: 'integer' }, description: '仅 adopt 时传作者确认的 suggestions 序号，按升序排列。省略则接受整份，全部放弃用 reject。' },
    }, (args, scope) => {
      if (args.acceptChanges !== undefined && args.action !== 'adopt') throw new PlaybookError('HUA_PLY_MISSING_INPUT')
      const scriptId = brandString<ScriptId>(args.scriptId)
      const runId = brandString<RunId>(args.runId)
      const current = scoped(scope, ctx.playbooks.read(scriptId, undefined, args.action === 'adopt'))
      const target = { scriptId, expectedRevision: args.expectedRevision }
      if (args.action === 'restore') {
        if (!args.restoreRunId) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
        const restore = brandString<RunId>(args.restoreRunId)
        return {
          reason: `用历史候选 ${restore} 替换当前候选 ${runId}，作品 ${scriptId} r${args.expectedRevision}。`,
          commit() {
            const work = ctx.playbooks.decide(target, runId, { restore })
            return { status: 'restored', scriptId, runId: restore, revision: work.revision, position: { ...work.focus },
              ...(work.suggestedEpisodeCount && { suggestedEpisodeCount: work.suggestedEpisodeCount }) }
          },
        }
      }
      const accepted = args.acceptChanges
      const decision = accepted !== undefined ? { acceptChanges: accepted } : args.action
      const reason = accepted !== undefined
        ? `只采纳候选 ${runId} 的第 ${accepted.join('、')} 处修改，作品 ${scriptId} r${args.expectedRevision}。`
        : `${args.action === 'adopt' ? '采纳' : '拒绝'}候选 ${runId}，作品 ${scriptId} r${args.expectedRevision}。`
      const selected = accepted && new Set(accepted)
      const preview = current.activeRun?.id === runId ? current.suggestions?.flatMap((item, i) =>
        !selected || selected.has(i + 1) ? [`第 ${i + 1} 处\n− ${item.beforeText}\n+ ${item.afterText}`] : []) : undefined
      return {
        reason: preview?.length ? [reason, ...preview].join('\n') : reason,
        commit() {
          scoped(scope, ctx.playbooks.read(scriptId))
          const work = ctx.playbooks.decide(target, runId, decision)
          const cp = work.checkpoints.find(item => item.kind === 'adopt' && item.runId === runId)
          return {
            status: args.action === 'adopt' ? 'adopted' : 'rejected', scriptId, runId, revision: work.revision,
            position: { ...work.focus }, ...(cp && receipt(cp)),
          }
        },
      }
    })

  instant('playbook_revisions', '查看指定步骤稿件的修改记录，按版本查看逐处修改的序号和摘要。draft 传当前稿版本，全文用 doc_read。', 'read',
    revisions, (args, scope) => listRevisions(ctx, scope, args))
  instant('playbook_rewrite_selection', '仅改写作者选中的原文，展示差异并经作者确认后保存。文档传当前 draft 文档 ID 和版本，保存为新版本。未完成稿传 playbook_read 的 unfinished 视图返回的 draft，仅保存到该次运行，不采纳、不续写、不计费。', 'draft',
    rewrite, (args, scope) => prepareRewrite(ctx, scope, args))
  instant('playbook_undo_change', '撤销稿件某一版的全部或指定修改，保留后续编辑。重叠时返回冲突供作者逐处决定，确认后返回新版本。', 'draft',
    reverse, (args, scope) => prepareRevision(ctx, scope, args, 'undo'))
  instant('playbook_redo_change', '重做稿件某一版的全部或指定修改，保留后续编辑。重叠时返回冲突供作者逐处决定，确认后返回新版本。', 'draft',
    reverse, (args, scope) => prepareRevision(ctx, scope, args, 'redo'))

  const checkpoint = { ...step, checkpointId: text } as const
  function reopen(args: InferArgs<typeof checkpoint>, scope: DocumentScope, mode: ReopenTarget['mode']) {
    const scriptId = brandString<ScriptId>(args.scriptId)
    const position = focus(args.position)
    const work = scoped(scope, ctx.playbooks.read(scriptId, position))
    const target = { scriptId, position, expectedRevision: args.expectedRevision, checkpointId: brandString<CheckpointId>(args.checkpointId), mode }
    const plan = ctx.playbooks.previewReopen(target)
    const label = (item: ReopenManuscript) =>
      `${item.position.episode ? `第${item.position.episode}集 · ` : ''}${item.stepTitle}《${item.title}》v${item.version}`
    const action = mode === 'redo' ? '重做这一步' : '从这里继续'
    const reason = [
      `《${work.title}》${action}：${label(plan.target)}，取 v${plan.sourceVersion} 另存为新版本。旧稿保留，不会自动生成。`,
      plan.staleInputs ? '旧结果的依据已变化，本步仍需更新。' : '',
      plan.affected.length ? '以下步骤和稿件需更新：' : '没有受影响的后续稿件。',
      ...plan.affected.map(label),
    ].filter(Boolean).join('\n')
    return {
      reason,
      commit() {
        const view = ctx.playbooks.reopen(target, plan.fingerprint, 'agent')
        const saved = ctx.playbooks.read(scriptId, position).checkpoints.at(-1)
        if (!saved) throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN')
        return { status: 'reopened', scriptId, revision: view.revision, position: { ...view.focus }, ...receipt(saved) }
      },
    }
  }
  instant('playbook_continue', '从指定检查点的旧结果继续写作。展示受影响的步骤与稿件，经作者确认后返回下一位置和新版本。', 'draft',
    checkpoint, (args, scope) => reopen(args, scope, 'continue'))
  instant('playbook_redo_step', '回到指定检查点重做这一步，保留旧稿。展示影响并经作者确认后返回待写位置，不自动生成。', 'draft',
    checkpoint, (args, scope) => reopen(args, scope, 'redo'))

  instant('playbook_amend', '仅按作者明确指示将手改稿的确切 DOC 版本确认为检查点。', 'draft',
    { ...step, draft: basis, keepChanges: { type: 'string', description: '作者选择保持不变时传 script 返回的 keepChanges 和当前采用稿版本，确认已知的上游变化，不改正文。' } }, (args, scope) => {
      const scriptId = brandString<ScriptId>(args.scriptId)
      const location = focus(args.position)
      scoped(scope, ctx.playbooks.read(scriptId, location))
      const work = ctx.playbooks.amend({
        scriptId, expectedRevision: args.expectedRevision, ...location,
        ...(args.keepChanges !== undefined && { keepChanges: args.keepChanges }),
      }, document(args.draft))
      const cp = work.checkpoints.at(-1)
      if (!cp) throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN')
      return { status: 'amended', scriptId, revision: work.revision, position: { ...work.focus }, ...receipt(cp) }
    }, args => `${args.keepChanges ? '保持不变' : '确认改稿'} ${args.draft.documentId} v${args.draft.version}，作品 ${args.scriptId} r${args.expectedRevision}，${JSON.stringify(args.position)}。`)

}

/** @param ctx - 工具随 Host 工作台服务挂载和移除。 */
export function apply(ctx: Context): void {
  ctx.inject(['playbooks', 'documents'], register)
}
