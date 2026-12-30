/** 作品决定会话的可用性。底座归档与作品库分开持久化，启动时按作品和删除记录核对。 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { WorkspaceUnknownSessionError } from '@deepseek-ai/dsh-workspace'
import { ScriptIdSchema } from '@hua/contracts'
import { isWritingSession } from '@hua/documents/types'
import { PlaybookError } from './errors.ts'
import { WRITING_SCOPE, writingSessionId, type ScriptId } from './types.ts'

/**
 * @param ctx - 文字创作 Host。
 * @returns 合并同时打开同一作品的请求。只在打开作品或准备写作时创建会话。
 */
export function writingSessions(ctx: Context) {
  const opening = new Map<ScriptId, Promise<SessionId>>()
  const pending = new Set<Promise<void>>()
  function active(id: ScriptId): boolean {
    return !!ctx.huaDb.read(db => db.get(`SELECT 1 FROM scripts
      WHERE id=? AND scope_kind=? AND scope_id=? AND archived=0 AND deleted_at IS NULL`,
    [id, WRITING_SCOPE.kind, WRITING_SCOPE.id]))
  }

  async function sync(id: ScriptId) {
    const registry = ctx.get('workspaceRegistry')
    if (!registry) return
    const sessionId = writingSessionId(id)
    if (active(id)) {
      await registry.unarchiveSession(sessionId)
      return
    }
    try {
      await registry.archiveSession(sessionId, { stopActivity: true })
    } catch (error) {
      // 助手创建后尚未打开过的作品没有会话。
      if (!(error instanceof WorkspaceUnknownSessionError)) throw error
    }
  }

  function changed(id: ScriptId) {
    const work = sync(id).catch((error: unknown) => {
      ctx.logger.warn('作品会话状态同步失败，重启后重新核对', id, error)
    }).finally(() => { pending.delete(work) })
    pending.add(work)
  }

  ctx.inject(['workspaceRegistry'], host => {
    host.on('workspace/session-unarchiving', ({ sessionId }) => {
      if (isWritingSession(sessionId) && !active(ScriptIdSchema.parse(sessionId.slice('writing-'.length)))) {
        throw new PlaybookError('HUA_PLY_NOT_FOUND')
      }
    })
    const inactive = ctx.huaDb.read(db => db.all(`SELECT id FROM scripts WHERE scope_kind=? AND scope_id=?
      AND (archived=1 OR deleted_at IS NOT NULL)`, [WRITING_SCOPE.kind, WRITING_SCOPE.id]))
    for (const row of inactive) changed(ScriptIdSchema.parse(row.id))
    for (const sessionId of host.workspaceRegistry.archivedSessionIds) {
      if (isWritingSession(sessionId)) {
        const id = ScriptIdSchema.parse(sessionId.slice('writing-'.length))
        if (active(id)) changed(id)
      }
    }
  })

  async function open(id: ScriptId) {
    const controller = ctx.get('sessionController')
    const sessionId = writingSessionId(id)
    if (!controller) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    await sync(id)
    if (!active(id)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    const resolved = await controller.resolveAgent(sessionId)
    if ('error' in resolved) {
      if (resolved.error.code !== 'session/not-found') throw resolved.error
      if (!active(id)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      const cwd = join(process.env.HUA_HOME || join(homedir(), '.hua'), 'writing', id)
      const created = await controller.create({ sessionId, cwd })
      if (created.sessionId !== sessionId) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
    }
    if (!active(id)) {
      await sync(id)
      throw new PlaybookError('HUA_PLY_NOT_FOUND')
    }
    return sessionId
  }

  ctx.effect(() => async () => {
    await Promise.allSettled([...pending, ...opening.values()])
  }, 'playbooks: writing sessions')
  return {
    changed,
    ensure(id: ScriptId) {
      if (!ScriptIdSchema.safeParse(id).success || !active(id)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      const sessionId = writingSessionId(id)
      if (ctx.get('agents')?.get(sessionId) && !ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId)) {
        return Promise.resolve(sessionId)
      }
      const current = opening.get(id)
      if (current) return current
      const started = open(id).finally(() => { opening.delete(id) })
      opening.set(id, started)
      return started
    },
  }
}
