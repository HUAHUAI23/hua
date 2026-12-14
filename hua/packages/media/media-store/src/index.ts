import type { Context } from '@deepseek-ai/cordis'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { MediaObjectId } from '@hua/ids'
import type { FfmpegProbe } from './probe.ts'
import { Store } from './store.ts'
import { MEDIA_MIGRATIONS } from './schema.ts'
import { recover, type Availability } from './recovery.ts'
import type { Config, MediaObject, MediaStoreHost } from './types.ts'

export * from './types.ts'
export { MEDIA_MIGRATIONS }
export const name = 'hua-media-store'
export const inject = ['huaDb']

declare module '@deepseek-ai/cordis' {
  interface Context {
    mediaStore: MediaStoreHost
    ffmpeg: FfmpegProbe
  }
  interface Events {
    'hua/media/imported'(object: Pick<MediaObject, 'id' | 'sha256' | 'mime' | 'bytes' | 'purpose'>): void
    'hua/media/availability-changed'(id: MediaObjectId, state: Availability): void
  }
}

/** Register migrations before exposing the verified local store. */
export async function apply(ctx: Context, config: Config) {
  const home = resolve(process.env.HUA_HOME ?? join(homedir(), '.hua'))
  ctx.effect(() => ctx.huaDb.registerMigrations('media', MEDIA_MIGRATIONS), 'media migrations')
  for (const [table, entityType] of [['media_objects','media_object'],['media_refs','media_ref']] as const) {
    ctx.effect(() => ctx.huaDb.registerBackupTable({ table, entityType }), table)
  }
  await recover(ctx.huaDb, home, config.tempFileRetentionMs, (id, state) => {
    ctx.emit('hua/media/availability-changed', id, state)
  })
  const store = new Store(ctx.huaDb, home, config, undefined, ({ id, sha256, bytes, mime, purpose }) => {
    ctx.emit('hua/media/imported', { id, sha256, bytes, mime, purpose })
  })
  ctx.inject(['ffmpeg'], scope => {
    scope.effect(() => {
      store.ffmpeg = scope.ffmpeg
      return () => { store.ffmpeg = undefined }
    }, 'media probe')
  })
  ctx.provide('mediaStore', store)
}
