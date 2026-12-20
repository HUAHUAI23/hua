/** 工作台工具与 Agent 作用域一起装卸，所有读写都由 Host 的 PLY 服务执行。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { InferArgs, ParameterSchemaSpec, ToolExecution } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type {} from '@hua/canvas'
import type { DocumentScope } from '@hua/documents'
import { PlaybookError, type MethodId, type ScriptId } from '@hua/playbooks'
import { checkKeys, create, definition, document, episode, publish, text } from './input.ts'
import { lookup, preview, read, scoped } from './read.ts'

export const name = 'hua-tool-playbooks'
export const inject = ['huaTools', 'canvas']

type Result = { status: string } & Record<string, JsonValue>

function binding(ctx: Context, exec: ToolExecution): DocumentScope {
  exec.signal.throwIfAborted()
  const sessionId = exec.agent?.session.id
  const id = sessionId && ctx.canvas.canvasForSession(sessionId)
  if (!id) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  const canvas = ctx.canvas.get(id)
  if (canvas.id !== id || canvas.sessionId !== sessionId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  return canvas.projectId ? { kind: 'project', id: canvas.projectId } : { kind: 'canvas', id }
}

function output(tool: string) {
  return {
    schema: { type: 'object', properties: { status: text }, additionalProperties: true } as const,
    render: (_args: object, value: Result) => huaToolText(JSON.stringify(value)),
    presentationMeta: (_args: object, value: Result) => ({ schema: 'hua.playbook.v1', version: 1, tool, ...value }),
  }
}

function failure(error: unknown): never {
  if (!(error instanceof PlaybookError)) {
    throw new HarnessError('工作台结果未确认，请核对记录，勿自动重试。', 'HUA_PLY_OUTCOME_UNKNOWN')
  }
  const { scriptId, runId, revision, causeCode, positions, changes } = error.details
  const details = { scriptId, runId, revision, causeCode, positions: positions?.slice(0, 1), changes: changes?.slice(0, 1) }
  throw new HarnessError(`${error.code} ${JSON.stringify(details)} 请核对工作台状态，勿自动重试。`, error.code)
}

function register(ctx: Context): void {
  function instant<const S extends ParameterSchemaSpec>(
    tool: string, description: string, sideEffect: 'read' | 'draft', parameters: S,
    execute: (args: InferArgs<S>, scope: DocumentScope) => Result,
  ) {
    const entry = defineHuaTool({
      name: tool, description, parameters, output: output(tool),
      hua: { kind: 'instant', sideEffect, requires: ['canvas', 'playbooks'] },
      async execute(args, exec) {
        try {
          checkKeys(args, parameters)
          return execute(args, binding(ctx, exec))
        } catch (error) {
          if (exec.signal.aborted) throw error
          failure(error)
        }
      },
    })
    ctx.effect(() => ctx.huaTools.register(entry), tool)
  }

  instant('playbook_read', '读方法或作品列表、方法步骤、作品当前状态，或按位置读检查点历史、分集与过期依据。续页传回 next 中的字段。候选用 chain_read，正文用 doc_read。', 'read', read,
    (args, scope) => lookup(ctx.playbooks, scope, args))

  instant('playbook_publish', '发布新的不可变写作方法，返回方法 ID 和阶段摘要。步骤只能引用先前的输出。', 'draft', publish,
    (args, scope) => preview(ctx.playbooks.publish(scope, definition(args))))

  instant('playbook_create', '用已发布方法、当前原文版本及从 1 开始的连续集目录创建作品。', 'draft', create,
    (args, scope) => {
      const work = ctx.playbooks.create(scope, { ...args, methodId: brandString<MethodId>(args.methodId), source: document(args.source) })
      return { status: 'created', scriptId: work.id, revision: work.revision, position: { ...work.focus } }
    })

  instant('playbook_handoff', '交接指定集或全剧的确切采纳版本。缺稿或过期时返回阻塞路径，不得用最新稿替代。', 'read',
    { scriptId: text, episode }, (args, scope) => {
      const scriptId = brandString<ScriptId>(args.scriptId)
      const work = scoped(scope, ctx.playbooks.read(scriptId))
      const position = { ...work.method.delivery, episode: args.episode }
      const key = { scriptId, revision: work.revision, position }
      try {
        return { ...key, status: 'handoff', document: { ...ctx.playbooks.handoff(scriptId, args.episode) } }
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
}

/** @param ctx - 工具随 Host 工作台服务挂载和移除。 */
export function apply(ctx: Context): void {
  ctx.inject(['playbooks'], register)
}
