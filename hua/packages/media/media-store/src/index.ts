import { ProjectIdSchema } from '@hua/contracts'
import type {} from '@deepseek-ai/dsh-cmdline'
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
import { OriginalChecks, type Availability } from './checks.ts'
import { prepare, recover } from './recovery.ts'
import type { Config, MediaObject, MediaStoreHost } from './types.ts'

export * from './types.ts'
export type { LibraryMedia, MediaFilter, MediaPage, MediaTasks } from './library.ts'
export type {
  DeriveRequest,
  CollageRequest,
  CollageResult,
  DerivedEvent,
  DerivationId,
  ImageEditId,
  ImageEditLineage,
  ImageEditRecordInput,
  ImageEditRequest,
  ImageEditResult,
  MediaDerive,
  MediaDerivative,
} from './derive.ts'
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

/** Finish interrupted purges before allowing new publications. Read requests can precede the background scan. */
export async function apply(ctx: Context, config: Config) {
  const home = resolve(process.env.HUA_HOME ?? join(homedir(), '.hua'))
  ctx.effect(() => ctx.huaDb.registerMigrations('media', MEDIA_MIGRATIONS), 'media migrations')
  for (const { table, entityType } of [{ table: 'media_objects', entityType: 'media_object' }, MEDIA_REFERENCE_TABLE]) {
    ctx.effect(() => ctx.huaDb.registerBackupTable({ table, entityType }), table)
  }
  const cutoff = Date.now() - config.tempFileRetentionMs
  const checks = new OriginalChecks(ctx.huaDb, home, (id, state) => {
    ctx.emit('hua/media/availability-changed', id, state)
  })
  const logger = ctx.logger(name)
  const store = new Store(ctx.huaDb, home, config, undefined, ({ id, sha256, bytes, mime, purpose }) => {
    ctx.emit('hua/media/imported', { id, sha256, bytes, mime, purpose })
  }, id => { ctx.emit('hua/media/restored', id) }, checks, (id, error, canvasId) => {
    logger.warn('Media library metadata unavailable', { id, canvasId, error })
  })
  if (process.versions.electron) {
    const runtime = new ImageRuntime(ctx.subprocess)
    store.imageRuntime = runtime
    ctx.effect(() => () => runtime.dispose(), 'desktop image decoders')
  }
  ctx.effect(() => () => { store.stopNotifications() }, 'media store notifications')
  const gc = new MediaGc(store, {
    trashed(id, time) { ctx.emit('hua/media/trashed', id, time) },
    purged(id, hash) { ctx.emit('hua/media/purged', id, hash) },
    failed(id) { logger.warn('Media cleanup failed, will retry when idle', { id }) },
  })
  ctx.effect(() => store.registerOwnerKind('library_upload', 'backup'), 'library originals')
  ctx.effect(() => store.registerOwnerScope('library_upload', id => ProjectIdSchema.safeParse(id).data), 'library workspace')
  await Promise.all([prepare(home), gc.recover()])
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
  ctx.effect(() => {
    const stop = new AbortController()
    const scan = async () => {
      await recover(ctx.huaDb, home, cutoff, checks, config.gcBatchSize, stop.signal,
        sha256 => { logger.warn('Isolated orphaned media original', { sha256 }) })
      if (!stop.signal.aborted) await derivatives.recover()
    }
    let work: Promise<void> | undefined
    let timer: NodeJS.Timeout | undefined
    const schedule = () => {
      timer = setTimeout(() => {
        work = scan().catch((error: unknown) => {
          if (!stop.signal.aborted) logger.warn('Media recovery interrupted, will resume on next startup', error)
        })
      }, config.gcIdleMs).unref()
    }
    const ready = ctx.get('appReady')
    const cancel = ready?.onReady(schedule)
    if (!ready) schedule()
    return async () => {
      cancel?.()
      clearTimeout(timer)
      stop.abort()
      await Promise.all([work, checks.dispose(), derivatives.dispose()])
    }
  }, 'media recovery and derivatives')
  const warn = () => { logger.warn('Background media derivation failed, will retry on demand') }
  ctx.on('hua/media/imported', object => { void derivatives.prewarm(object).catch(warn) })
  ctx.effect(() => gc.start(), 'media garbage collection')
  ctx.provide('mediaStore', store)
  ctx.provide('mediaDerive', derivatives)
  ctx.inject(['webServer'], scope => {
    const server = scope.webServer
    scope.effect(() => server.register(mediaRoute(server.host, store, derivatives)), 'local media route')
  })
}
