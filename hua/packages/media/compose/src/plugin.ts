/** 成片合成的 Host 装配。 */
import { mkdir, realpath, statfs } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { canvasReferencesMedia } from '@hua/gen-tasks'
import { ComposeError, type ComposeTaskId } from './contract.ts'
import { createPersistentComposeExecutor, type ComposeRenderOptions } from './execute.ts'
import { projectComposeMedia } from './media.ts'
import { preparePersistentCompose } from './persistent.ts'
import { resolveComposeConfig, type ComposeConfig } from './preflight.ts'
import { recoverWorkspaces, removeWorkspace } from './workspace.ts'

export const name = 'hua-compose'
export const inject = ['huaDb', 'localTasks', 'mediaStore', 'ffmpeg', 'subprocess']

/**
 * @param ctx - 提供 TSK、MED、SQLite 和受管 FFmpeg 的 Host。
 * @param config - 合成预检限额和编码码率。
 */
export async function apply(ctx: Context, config: Partial<ComposeConfig> = {}): Promise<void> {
  const home = resolve(process.env.HUA_HOME ?? join(homedir(), '.hua'))
  const workRoot = join(home, 'tmp', 'compose')
  await mkdir(workRoot, { recursive: true, mode: 0o700 })
  if (relative(await realpath(home), await realpath(workRoot)) !== relative(home, workRoot)) {
    throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED')
  }
  const { mediaStore, ffmpeg } = ctx
  const retained = new Map<ComposeTaskId, number>()
  const resolved = resolveComposeConfig(config)
  const options: ComposeRenderOptions = {
    config: resolved, workRoot, mediaStore, ffmpeg,
    retainUntilSettled({ taskId, generation }) { retained.set(taskId, generation) },
    media: projectComposeMedia(mediaStore, (id, mediaId) => {
      const canvas = ctx.get('canvas')
      return !!canvas && !canvas.get(id).projectId && canvasReferencesMedia(canvas, id, mediaId)
    }),
    async availableBytes() {
      const { bavail, bsize } = await statfs(workRoot)
      return bavail * bsize
    },
  }
  const start = preparePersistentCompose(ctx)
  await recoverWorkspaces(ctx, workRoot, resolved)
  const pending = new Set<Promise<void>>()
  ctx.effect(function* () {
    yield async () => { await Promise.all(pending) }
    yield ctx.on('hua/task/local-settled', ({ taskId }) => {
      const generation = retained.get(taskId)
      if (generation === undefined) return
      retained.delete(taskId)
      const cleanup = removeWorkspace(workRoot, { taskId, generation }).catch((error: unknown) => {
        ctx.logger.warn('合成临时目录清理失败，将在下次启动时重试', { taskId, error })
      }).finally(() => { pending.delete(cleanup) })
      pending.add(cleanup)
    })
    yield start(options, createPersistentComposeExecutor(options, mediaStore))
  }, 'compose execution and workspace cleanup')
}
