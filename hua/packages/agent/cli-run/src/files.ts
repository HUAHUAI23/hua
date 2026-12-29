/** 收集本次运行的实际文件。工具返回给助手的目录名可能只包含最后一级。 */
import { statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace-changes'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 工作区摘要在 turn/end 前可读，子会话释放后不再可读。 */
export class RunFiles {
  readonly #pending = new Map<SessionId, number[]>()
  readonly #paths = new Set<string>()

  constructor(private readonly ctx: Context) {}

  /** append 同步发布事件，此时 recorder 尚未保存摘要。 */
  changed(id: SessionId, seq: number): void {
    const pending = this.#pending.get(id) ?? []
    pending.push(seq)
    this.#pending.set(id, pending)
  }

  collect(id: SessionId): void {
    for (const seq of this.#pending.get(id) ?? []) {
      const summary = this.ctx.get('workspaceChanges')?.summary(id, seq)
      if (summary) for (const file of summary.files) this.#paths.add(resolve(summary.cwd, file.path))
    }
    this.#pending.delete(id)
  }

  exported(exec: ToolExecution, value: unknown): void {
    if (
      exec.name !== 'playbook_export_work'
      && exec.name !== 'export_movie'
      && exec.name !== 'export_cut_materials'
      && exec.name !== 'canvas_export_media'
    ) return
    const session = exec.agent?.session
    if (!session || !record(value)) return
    const cwd = this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
    if (!cwd) return
    if (exec.name === 'playbook_export_work') {
      if (value.status === 'exported' && typeof value.path === 'string') this.#paths.add(resolve(cwd, value.path))
      return
    }
    const args = exec.arguments
    if (!record(args) || typeof args.directory !== 'string' || !args.directory.trim()) return
    const directory = resolve(cwd, args.directory.trim())
    if (exec.name === 'export_movie') {
      if (typeof value.path === 'string') this.#paths.add(resolve(directory, basename(value.path)))
      return
    }
    const add = (file: unknown) => {
      if (typeof file === 'string' && file && basename(file) === file) this.#paths.add(resolve(directory, file))
    }
    if (Array.isArray(value.items)) for (const item of value.items) if (record(item)) add(item.fileName)
    add(value.manifestFile)
    add(value.subtitleFile)
  }

  list(outputs: readonly string[]): string[] {
    for (const id of this.#pending.keys()) this.collect(id)
    return [...new Set([...outputs, ...this.#paths])].filter(path => statSync(path, { throwIfNoEntry: false })?.isFile())
  }
}
