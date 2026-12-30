/** 助手修改当前步骤的 DOC 版本或未完成正文。确认前后都按作品、位置和版本检查。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { InferArgs } from '@deepseek-ai/dsh-tools'
import type { DocumentScope } from '@hua/documents'
import { draftChanges, PlaybookError, reverseDraft, type ScriptId } from '@hua/playbooks'
import { basis, document, focus, integer, position, text } from './input.ts'
import { scoped, unfinishedVersion } from './read.ts'

const target = { scriptId: text, position: { ...position, required: true }, draft: basis } as const
export const rewrite = {
  ...target,
  draft: {
    required: true, oneOf: [
      { type: 'object', additionalProperties: false, properties: basis.properties },
      { type: 'object', additionalProperties: false, properties: { runId: text, expectedRevision: integer, textVersion: text } },
    ],
  },
  original: text, replacement: text,
  start: { type: 'integer', description: '原文重复时必填，从 0 开始的 UTF-16 偏移。' },
} as const
export const reverse = {
  ...target, version: { ...integer, description: '要处理的修改产生的版本号，从 2 开始。' },
  changes: { type: 'array', items: { type: 'integer' }, description: '只处理指定序号，从 1 开始。省略时处理整次修改。' },
  choices: { type: 'array', items: { type: 'string', enum: ['current', 'proposed'] }, description: '按冲突顺序逐处保留当前或采用拟议内容，先询问作者。' },
} as const
export const revisions = {
  ...target, version: { type: 'integer', description: '指定版本时列出相对上一版的修改。' },
  offset: { type: 'integer', description: '续页起点，默认 0。' },
} as const

type Target = InferArgs<typeof target>
type Rewrite = InferArgs<typeof rewrite>
type Edit = (Rewrite & Target) | InferArgs<typeof reverse>

function currentDraft(ctx: Context, scope: DocumentScope, args: Target, write: boolean) {
  const work = scoped(scope, ctx.playbooks.read(brandString<ScriptId>(args.scriptId), focus(args.position)))
  const { documentId, version } = document(args.draft)
  if (work.checkpoints.at(-1)?.documentId !== documentId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  if (write && work.activeRun) throw new PlaybookError('HUA_PLY_BUSY')
  const current = ctx.documents.read(documentId)
  scoped(scope, current.document)
  if (current.version !== version) throw new PlaybookError('HUA_PLY_STALE_INPUT')
  return current
}

function pair(ctx: Context, args: Target, version: number) {
  if (version < 2 || version > args.draft.version) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  const { documentId } = document(args.draft)
  return {
    before: ctx.documents.read(documentId, { version: version - 1 }).content,
    after: ctx.documents.read(documentId, { version }).content,
  }
}

/** @param ctx - 工作台 Host。
 * @param scope - 会话绑定域。
 * @param args - 当前稿和可选的历史版本。
 * @returns 作者与时间或按序号排列的修改摘要。
 */
export function listRevisions(ctx: Context, scope: DocumentScope, args: InferArgs<typeof revisions>) {
  const current = currentDraft(ctx, scope, args, false)
  const { version, offset = 0 } = args
  if (offset < 0) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  const end = offset + 10
  if (version === undefined) {
    const history = ctx.documents.history(current.documentId)
    return {
      status: 'versions', items: history.slice(offset, end).map(({ version, author, createdAt }) => ({ version, author, createdAt })),
      ...(end < history.length && { next: { offset: end } }),
    }
  }
  const { before, after } = pair(ctx, args, version)
  const changes = draftChanges(before, after)
  if (!changes) return { status: 'too_large' }
  return {
    status: 'changes', version, items: changes.slice(offset, end).map((item, i) => ({
      number: offset + i + 1, before: item.beforeText.slice(0, 120), after: item.afterText.slice(0, 120),
    })), ...(end < changes.length && { next: { version, offset: end } }),
  }
}

function replaceSelection(args: Rewrite, current: string) {
  const { original, replacement } = args
  const start = args.start ?? current.indexOf(original)
  if (!original.trim() || start < 0 || !current.startsWith(original, start)
    || (args.start === undefined && start !== current.lastIndexOf(original))) throw new PlaybookError('HUA_PLY_STALE_INPUT')
  return current.slice(0, start) + replacement + current.slice(start + original.length)
}

/** @param ctx - 工作台 Host。
 * @param scope - 会话绑定域。
 * @param args - 读取时的稿件标识、原文和替换文字。
 * @returns 单次确认后只写回所选稿件的操作，或无需写入的回执。
 */
export function prepareRewrite(ctx: Context, scope: DocumentScope, args: Rewrite) {
  const { draft } = args
  if ('documentId' in draft) return prepareRevision(ctx, scope, { ...args, draft })
  const scriptId = brandString<ScriptId>(args.scriptId)
  const position = focus(args.position)
  const work = scoped(scope, ctx.playbooks.read(scriptId, position))
  const current = work.unfinished
  if (!current || current.runId !== draft.runId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  if (current.state === 'unknown') throw new PlaybookError('HUA_PLY_BUSY')
  if (work.revision !== draft.expectedRevision || unfinishedVersion(current.text) !== draft.textVersion) {
    throw new PlaybookError('HUA_PLY_STALE_INPUT')
  }
  const content = replaceSelection(args, current.text)
  if (content === current.text) return { status: 'unchanged', runId: current.runId }
  if (!content.trim()) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  return {
    reason: `修改《${work.title}》的未完成稿，仅保存本次修改。\n− ${args.original}\n+ ${args.replacement}`,
    commit() {
      ctx.playbooks.update({ scriptId, expectedRevision: draft.expectedRevision }, {
        kind: 'replaceUnfinished', position, runId: current.runId, original: current.text, text: content,
      }, 'agent')
      return { status: 'saved', runId: current.runId, draft: { ...draft, textVersion: unfinishedVersion(content) } }
    },
  }
}

function proposal(ctx: Context, args: Edit, current: string, direction?: 'undo' | 'redo') {
  if ('original' in args) return { content: replaceSelection(args, current), unresolved: false, conflicts: [] }
  if (!direction) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  return reverseDraft({ ...pair(ctx, args, args.version), current, direction, changes: args.changes, choices: args.choices })
}

/** @param ctx - 工作台 Host。
 * @param scope - 会话绑定域。
 * @param args - 当前稿及作者要求的修改。
 * @param direction - 处理历史修改时的方向。
 * @returns 审批所示的差异和仅在单次授权后可执行的保存，或无需写入的回执。
 */
export function prepareRevision(ctx: Context, scope: DocumentScope, args: Edit, direction?: 'undo' | 'redo') {
  const current = currentDraft(ctx, scope, args, true)
  const result = proposal(ctx, args, current.content, direction)
  if (!result) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  if (result.unresolved) return {
    status: 'conflicts', conflicts: result.conflicts.map(({ current, proposed }) => ({ current, proposed })),
  }
  const { content } = result
  if (content === current.content) return { status: 'unchanged', document: { ...args.draft } }
  const changes = draftChanges(current.content, content)
  if (!changes) return { status: 'too_large' }
  const diff = 'original' in args
    ? `− ${args.original}\n+ ${args.replacement}`
    : changes.map(h => `− ${h.beforeText}\n+ ${h.afterText}`).join('\n')
  return {
    reason: `修改《${current.document.title}》v${current.version}，保存为新版本。\n${diff}`,
    commit() {
      currentDraft(ctx, scope, args, true)
      const { documentId, version } = ctx.documents.save(current.documentId, content, { author: 'agent', expectedVersion: current.version })
      return { status: 'saved', document: { documentId, version } }
    },
  }
}
