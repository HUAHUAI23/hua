import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { VideoFiles, videoRecipe, type VideoOutput, type VideoRequest } from '@hua/media-derive'
import { checkLocation } from './files.ts'
import type { Store } from './store.ts'
import { cached, generate, paramsHash, type Thumbnail } from './thumbnail.ts'
import { MediaError, THUMB_REV, type MediaObject } from './types.ts'

export type DeriveRequest = { kind: 'thumb' } | VideoRequest
export type Output = ({ kind: 'thumb' } & Thumbnail) | VideoOutput

export interface Recipe {
  kind: DeriveRequest['kind']
  paramsHash: string
  generatorVersion: string
  timesMs?: number[]
  cached(hash: string, signal: AbortSignal): Promise<Output | undefined>
  generate(signal: AbortSignal): Promise<Output>
}

/** Only normalized requests enter the shared scheduler and the durable index. A video thumbnail is scaled from `poster`. */
export function resolveRecipe(store: Store, object: MediaObject, request: DeriveRequest, poster?: Uint8Array): Recipe {
  if (request.kind === 'thumb') {
    return {
      kind: 'thumb', paramsHash, generatorVersion: THUMB_REV,
      async cached(hash, signal) {
        const hit = await cached(store, object, hash, signal)
        return hit && { kind: 'thumb', ...hit }
      },
      async generate(signal) {
        return { kind: 'thumb', ...await generate(store, object, signal, poster) }
      },
    }
  }
  const { width, height, durationMs } = object
  if (!object.mime.startsWith('video/')) throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
  if (!width || !height || !durationMs) throw new MediaError('HUA_MEDIA_DERIVE_FAILED')
  const recipe = videoRecipe(request, durationMs, store.config)
  const directory = join(store.home, 'media-derived', object.sha256)
  const files = new VideoFiles(directory, { width, height, durationMs }, recipe, store.config.maxFrameBytes, store.imageRuntime)
  async function prepare() {
    await mkdir(directory, { recursive: true })
    checkLocation(store.home, directory)
  }
  return {
    ...recipe,
    async cached(hash, signal) {
      await prepare()
      return files.cached(hash, signal)
    },
    async generate(signal) {
      const ffmpeg = store.ffmpeg
      if (!ffmpeg?.run) throw new MediaError('HUA_MEDIA_UNAVAILABLE', 'FFMPEG_UNAVAILABLE')
      await prepare()
      try {
        return await files.generate({ run: ffmpeg.run.bind(ffmpeg), probe: ffmpeg.probe.bind(ffmpeg) }, store.pathFor(object.id), signal)
      } catch (error) {
        if (error instanceof HarnessError && error.code === 'HUA_FFMPEG_UNAVAILABLE') {
          throw new MediaError('HUA_MEDIA_UNAVAILABLE', 'FFMPEG_UNAVAILABLE')
        }
        throw error
      }
    },
  }
}
