/** 助手在会话可写目录内新建作品文件，路径决定格式。 */
import { beginTransfer } from '@hua/restart-guard'
import { realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { InferArgs, ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { DocumentScope } from '@hua/documents'
import { PlaybookError, type ScriptId } from '@hua/playbooks'
import { text } from './input.ts'
import { scoped } from './read.ts'

export const exportWork = {
  scriptId: text,
  path: { ...text, description: '会话可写目录下的新文件，扩展名为 .txt 或 .md。' },
  range: { type: 'string', enum: ['final', 'all'], description: '默认 final 只导出最终正文，all 包含其他阶段成果。' },
} as const

function contains(root: string, path: string) {
  const suffix = relative(root, path)
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep)
}

async function save(ctx: Context, exec: ToolExecution, path: string, content: string) {
  const { agent, signal } = exec
  if (!agent) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
  const policy = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
  const cwd = await ctx.get('workingDirectory')?.ensure(agent, signal) ?? agent.session.header.cwd ?? policy?.workspaceRoot
  if (!cwd || !isAbsolute(cwd) || policy?.mode === 'read-only') throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
  try {
    const directory = await realpath(dirname(resolve(cwd, path)))
    const roots = [await realpath(cwd), ...policy?.additionalWritableRoots ?? []]
    if (!roots.some(root => isAbsolute(root) && contains(root, directory))) {
      throw new HarnessError('请选择当前会话可写目录内的位置。', 'HUA_PLY_EXPORT_DENIED')
    }
    signal.throwIfAborted()
    await using _transfer = beginTransfer(ctx)
    await writeFile(join(directory, basename(path)), content, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error instanceof HarnessError || signal.aborted) throw error
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new HarnessError('同名文件已存在，请换一个文件名。', 'HUA_PLY_EXPORT_EXISTS')
    }
    throw new HarnessError('作品写入失败，请核对目录、写入权限和文件完整性。', 'HUA_PLY_STORAGE_FAILED')
  }
}

/**
 * @param ctx - 工作台服务。
 * @param scope - 已核对的会话作用域。
 * @param args - 作品、文件路径和范围。
 * @returns 缺稿列表或待用户确认的文件写入。
 */
export function planExport(ctx: Context, scope: DocumentScope, args: InferArgs<typeof exportWork>) {
  const { path, range = 'final' } = args
  if (!/\.(md|txt)$/iu.test(path) || /[\r\n\0]/u.test(path)) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  const scriptId = brandString<ScriptId>(args.scriptId)
  const work = scoped(scope, ctx.playbooks.read(scriptId))
  const format = path.toLowerCase().endsWith('.md') ? 'md' : 'txt'
  const file = ctx.playbooks.exportWork(scriptId, { format, range })
  const labels = { pending: '候选未采用', missing: '缺稿', stale: '稿件或依据已变更' }
  const warnings = file.warnings.map(item => item.title + '：' + labels[item.reason])
  if (!file.content) return { status: 'blocked', scriptId, warnings }
  return {
    reason: [`将《${work.title}》的${range === 'all' ? '各阶段成果' : '最终正文'}保存到 ${path}，只导出有效的已采用稿件。是否继续？`, ...warnings].join('\n'),
    async commit(exec: ToolExecution) {
      await save(ctx, exec, path, file.content)
      return { status: 'exported', scriptId, path, warnings }
    },
  }
}
