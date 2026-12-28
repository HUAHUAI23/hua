import { ProjectIdSchema } from '@hua/contracts'
import type {} from '@hua/restart-guard'
import { ImageRuntime } from '@hua/media-derive'
import type { Context } from '@deepseek-ai/cordis'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { MediaObjectId } from '@hua/ids'
import { Derivatives, type DerivedEvent, type MediaDerive } from './derive.ts'
import { MediaGc } from './gc.ts'
import { Store } from './store.ts'
import { mediaRoute } from './route.ts'
import { MEDIA_MIGRATIONS, MEDIA_REFERENCE_TABLE } from './schema.ts'
import { recover, type Availability } from './recovery.ts'
import type { Config, MediaObject, MediaStoreHost } from './types.ts'

export * from './types.ts'
export type { LibraryMedia, MediaFilter, MediaPage, MediaTasks } from './library.ts'
export type { DeriveRequest, DerivedEvent, DerivationId, MediaDerive, MediaDerivative } from './derive.ts'
export { MEDIA_MIGRATIONS }
export const name = 'hua-media-store'
export const inject = process.versions.electron ? ['huaDb', 'subprocess'] : ['huaDb']

declare module '@deepseek-ai/cordis' {
  interface Context {
    mediaStore: MediaStoreHost
    mediaDerive: MediaDerive
  }
  interface Events {
    /**
     * An unreferenced original entered the trash.
     * @mode emit
     * @param id Trashed media object.
     * @param deletedAt Tombstone timestamp in milliseconds.
     */
    'hua/media/trashed'(id: MediaObjectId, deletedAt: number): void
    /**
     * The original was removed and its digest is available for reuse.
     * @mode emit
     * @param id Purged media object.
     * @param sha256 Original content digest.
     */
    'hua/media/purged'(id: MediaObjectId, sha256: string): void
    /**
     * An original left the trash after a restore or verified reimport.
     * @mode emit
     * @param id Restored media object.
     */
    'hua/media/restored'(id: MediaObjectId): void
    /**
     * A media derivation attempt finished and committed.
     * @mode emit
     * @param event Media and derivative IDs with the committed result.
     */
    'hua/media/derived'(event: DerivedEvent): void
    /**
     * A media import committed. Listeners can refresh the library entry.
     * @mode emit
     * @param object Stored media identity, content metadata and import purpose.
     */
    'hua/media/imported'(object: Pick<MediaObject, 'id' | 'sha256' | 'mime' | 'bytes' | 'purpose'>): void
    /**
     * Recovery changed the recorded availability of an original file.
     * @mode emit
     * @param id Media object whose original was checked.
     * @param state Availability recorded after the check.
     */
    'hua/media/availability-changed'(id: MediaObjectId, state: Availability): void
  }
}

/** Register migrations before exposing the verified local store. */
export async function apply(ctx: Context, config: Config) {
  const home = resolve(process.env.HUA_HOME ?? join(homedir(), '.hua'))
  ctx.effect(() => ctx.huaDb.registerMigrations('media', MEDIA_MIGRATIONS), 'media migrations')
  for (const { table, entityType } of [{ table: 'media_objects', entityType: 'media_object' }, MEDIA_REFERENCE_TABLE]) {
    ctx.effect(() => ctx.huaDb.registerBackupTable({ table, entityType }), table)
  }
  const store = new Store(ctx.huaDb, home, config, undefined, ({ id, sha256, bytes, mime, purpose }) => {
    ctx.emit('hua/media/imported', { id, sha256, bytes, mime, purpose })
  }, id => { ctx.emit('hua/media/restored', id) })
  if (process.versions.electron) {
    const runtime = new ImageRuntime(ctx.subprocess)
    store.imageRuntime = runtime
    ctx.effect(() => () => runtime.dispose(), 'desktop image decoders')
  }
  ctx.effect(() => () => { store.stopNotifications() }, 'media store notifications')
  const logger = ctx.logger(name)
  const gc = new MediaGc(store, {
    trashed(id, time) { ctx.emit('hua/media/trashed', id, time) },
    purged(id, hash) { ctx.emit('hua/media/purged', id, hash) },
    failed(id) { logger.warn('Media cleanup failed, will retry when idle', { id }) },
  })
  ctx.effect(() => store.registerOwnerKind('library_upload', 'backup'), 'library originals')
  ctx.effect(() => store.registerOwnerScope('library_upload', id => ProjectIdSchema.safeParse(id).data), 'library workspace')
  await gc.recover()
  await recover(ctx.huaDb, home, config.tempFileRetentionMs, (id, state) => {
    ctx.emit('hua/media/availability-changed', id, state)
  }, sha256 => { logger.warn('Isolated orphaned media original', { sha256 }) })
  ctx.inject(['restartGuard'], scope => {
    scope.effect(() => scope.restartGuard.register('transfer', () => {
      const count = store.activeImports
      return count ? [{ kind: 'transfer', count }] : []
    }))
  })
  ctx.inject(['ffmpeg'], scope => {
    scope.effect(() => {
      store.ffmpeg = scope.ffmpeg
      return () => { store.ffmpeg = undefined }
    }, 'media probe')
  })
  const derivatives = new Derivatives(store, event => { ctx.emit('hua/media/derived', event) })
  ctx.effect(() => () => derivatives.dispose(), 'media derivatives')
  await derivatives.recover()
  ctx.effect(() => gc.start(), 'media garbage collection')
  ctx.provide('mediaStore', store)
  ctx.provide('mediaDerive', derivatives)
  ctx.inject(['webServer'], scope => {
    const server = scope.webServer
    scope.effect(() => server.register(mediaRoute(server.host, store, derivatives)), 'local media route')
  })
}
