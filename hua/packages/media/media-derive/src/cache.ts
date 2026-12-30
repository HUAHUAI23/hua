import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Ffmpeg } from '@hua/ffmpeg'
import { processImage, type ImageRuntime } from './image.ts'
import type { VideoRecipe, VideoSource } from './recipe.ts'
import { render } from './render.ts'

interface Png {
  bytes: Buffer
  sha256: string
}

export type VideoOutput = VideoSource & (
  | ({ kind: 'poster' } & Png)
  | ({ kind: 'tail_frame'; tailEndsFlat: boolean } & Png)
  | { kind: 'frames'; frames: (Png & { timeMs: number })[]; sha256: string }
)

function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** The store owns the verified source directory and serializes writes for each recipe. */
export class VideoFiles {
  private readonly destination: string

  constructor(directory: string, private readonly source: VideoSource,
    private readonly recipe: VideoRecipe, private readonly maxBytes: number, private readonly runtime?: ImageRuntime) {
    this.destination = join(directory, recipe.kind + '-' + recipe.paramsHash + '-v' + recipe.generatorVersion)
  }

  /** Recheck every PNG against the committed digest, including frame order. */
  async cached(hash: string, signal: AbortSignal) {
    const folder = await lstat(this.destination).catch((error: unknown) => {
      if (!missing(error)) throw error
    })
    if (!folder?.isDirectory()) return
    const images: Png[] = []
    let flat = false
    try {
      for (let index = 0; index < (this.recipe.timesMs.length || 1); index++) {
        if (this.recipe.kind === 'tail_frame') {
          flat = await lstat(join(this.destination, 'flat.png')).then(() => true, (error: unknown) => {
            if (!missing(error)) throw error
            return false
          })
        }
        const name = flat ? 'flat.png' : String(index) + '.png'
        const image = await this.read(join(this.destination, name), images, signal)
        if (!image) return
        images.push(image)
      }
    } catch (error) {
      if (missing(error)) return
      throw error
    }
    const result = this.output(images, flat)
    if (result.sha256 === hash) return result
  }

  /** Publish the entire set in one rename only after decoding and validating each temporary PNG. */
  async generate(ffmpeg: Pick<Ffmpeg, 'run' | 'probe'>, path: string, signal: AbortSignal) {
    // FFmpeg opens the sample and PNG paths itself. Keep the recipe digest out of its temporary paths.
    const staging = await mkdtemp(join(dirname(this.destination), '.tmp-'))
    const images: Png[] = []
    let flat = false
    try {
      await render(ffmpeg, path, this.source, this.recipe, staging, signal, async name => {
        const image = await this.read(join(staging, name), images, signal)
        if (!image) throw new Error('Invalid frame size')
        const info = await processImage(this.runtime, image.bytes, 'frame', signal)
        const { format, width, height } = info
        if (format !== 'png' || width !== this.source.width || height !== this.source.height) {
          throw new Error('Unexpected frame metadata')
        }
        images.push(image)
        flat = name === 'flat.png'
      })
      const result = this.output(images, flat)
      signal.throwIfAborted()
      // Only a stale or unverified result can exist after a cache miss.
      await rm(this.destination, { recursive: true, force: true })
      signal.throwIfAborted()
      await rename(staging, this.destination)
      return result
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }

  private async read(path: string, prior: Png[], signal: AbortSignal) {
    const stat = await lstat(path)
    const size = prior.reduce((total, image) => total + image.bytes.length, stat.size)
    if (!stat.isFile() || !stat.size || size > this.maxBytes) return
    const bytes = await readFile(path, { signal })
    return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
  }

  private output(images: Png[], tailEndsFlat: boolean): VideoOutput {
    const first = images[0]
    if (!first) throw new Error('Missing video frame')
    const { kind, timesMs } = this.recipe
    if (kind === 'poster') return { ...this.source, kind, ...first }
    if (kind === 'tail_frame') return { ...this.source, kind, ...first, tailEndsFlat }
    const digest = createHash('sha256')
    const frames = timesMs.map((timeMs, index) => {
      const image = images[index]
      if (!image) throw new Error('Missing sample')
      digest.update(image.sha256)
      return { ...image, timeMs }
    })
    return { ...this.source, kind, frames, sha256: digest.digest('hex') }
  }
}
