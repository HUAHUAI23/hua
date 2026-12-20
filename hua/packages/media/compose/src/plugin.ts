/** 成片合成的 Host 装配。 */
import { mkdir, realpath, statfs } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { ComposeError } from './contract.ts'
import { createPersistentComposeExecutor, type ComposeRenderOptions } from './execute.ts'
import { projectComposeMedia } from './media.ts'
import { providePersistentCompose } from './persistent.ts'
import { resolveComposeConfig, type ComposeConfig } from './preflight.ts'

export const name = 'hua-compose'
export const inject = ['huaDb', 'localTasks', 'mediaStore', 'ffmpeg']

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
  const options: ComposeRenderOptions = {
    config: resolveComposeConfig(config), workRoot, mediaStore, ffmpeg,
    media: projectComposeMedia(mediaStore),
    async availableBytes() {
      const { bavail, bsize } = await statfs(workRoot)
      return bavail * bsize
    },
  }
  providePersistentCompose(ctx, options, createPersistentComposeExecutor(options, mediaStore))
}
