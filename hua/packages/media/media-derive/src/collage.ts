/** Full-resolution image placement and lossless composition in the Host image worker. */
import type { OverlayOptions } from 'sharp'
import type { ImageRuntime } from './image.ts'

export interface CollageOptions {
  layout: 'horizontal' | 'vertical' | 'grid'
  gap: number
  background: string
  showNames: boolean
}

interface ImageSize { width: number; height: number }
interface Tile extends ImageSize { left: number; top: number; caption: string }
export interface CollagePlan extends ImageSize { tiles: Tile[]; captionHeight: number }

/**
 * Center each oriented image in its column and row without resampling.
 * @param sources - Images in reading order.
 * @param options - Layout, spacing and caption settings.
 * @returns Integer pixel coordinates used by both preview and encoder.
 */
export function planCollage(sources: (ImageSize & { name: string })[], options: CollageOptions): CollagePlan {
  const columns = options.layout === 'horizontal' ? sources.length
    : options.layout === 'vertical' ? 1 : Math.ceil(Math.sqrt(sources.length))
  const rows = Math.ceil(sources.length / columns)
  const captionHeight = options.showNames ? 40 : 0
  const widths = Array<number>(columns).fill(0)
  const heights = Array<number>(rows).fill(0)
  sources.forEach(({ width, height }, index) => {
    const col = index % columns
    const row = Math.floor(index / columns)
    widths[col] = Math.max((widths[col] ?? 0), width, options.showNames ? 120 : 0)
    heights[row] = Math.max((heights[row] ?? 0), height)
  })
  function offsets(sizes: number[], extra: number) {
    let total = 0
    const starts = sizes.map(size => {
      const start = total
      total += size + extra + options.gap
      return start
    })
    return { starts, total: total - options.gap }
  }
  const x = offsets(widths, 0)
  const y = offsets(heights, captionHeight)
  const tiles = sources.map(({ width, height, name }, index) => {
    const col = index % columns
    const row = Math.floor(index / columns)
    const limit = Math.floor(Math.max(width, 120) / 22)
    const chars = Array.from(name.replace(/\p{Cc}/gu, ' '))
    const caption = chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('')
    return {
      width, height,
      left: (x.starts[col] ?? 0) + Math.floor(((widths[col] ?? 0) - width) / 2),
      top: (y.starts[row] ?? 0) + Math.floor(((heights[row] ?? 0) - height) / 2),
      caption: options.showNames ? caption : '',
    }
  })
  return { width: x.total, height: y.total, tiles, captionHeight }
}

interface Job {
  inputs: string[]
  output: string
  plan: CollagePlan
  background: string
  timeoutSeconds: number
}

/**
 * Render the preflighted plan in ordinary Node or an isolated desktop worker.
 * @param job - Local files and bounded pixel geometry.
 */
export async function executeCollage(job: Job): Promise<void> {
  const { default: sharp } = await import('sharp')
  const { width, height, tiles, captionHeight } = job.plan
  const layers: OverlayOptions[] = []
  tiles.forEach(({ left, top, width, height, caption }, i) => {
    const inputPath = job.inputs[i]
    if (!inputPath) throw new Error('Missing collage input')
    layers.push({ input: inputPath, left, top, autoOrient: true })
    if (!caption) return
    const text = caption.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const labelWidth = Math.max(width, 120)
    const input = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${labelWidth}" height="${captionHeight}">
      <text x="50%" y="27" text-anchor="middle" font-family="sans-serif" font-size="20" fill="black"
        stroke="white" stroke-width="2" paint-order="stroke">${text}</text></svg>`)
    layers.push({ input, top: top + height, left: left - Math.floor((labelWidth - width) / 2) })
  })
  await sharp({ create: { width, height, channels: 4, background: job.background } })
    .composite(layers).timeout({ seconds: job.timeoutSeconds }).png().toFile(job.output)
}

const worker = `
  import { readFileSync } from 'node:fs'
  const { executeCollage } = await import(process.argv[1])
  await executeCollage(JSON.parse(readFileSync(0, 'utf8')))
  process.stdout.write('ok')
`

/**
 * Dispatch through the same cancellable queue as crop operations.
 * @param runtime - Desktop image subprocess queue.
 * @param job - Validated layout and local file paths.
 * @param signal - Derivation deadline and caller cancellation.
 */
export async function runCollage(runtime: ImageRuntime | undefined, job: Job, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  if (runtime) {
    await runtime.run({ worker, moduleUrl: import.meta.url, input: job, maxBytes: 64 }, signal)
  } else {
    if (process.versions.electron) throw new Error('Image subprocess unavailable')
    await executeCollage(job)
  }
  signal.throwIfAborted()
}
