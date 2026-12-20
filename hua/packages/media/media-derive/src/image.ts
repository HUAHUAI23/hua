/** Desktop runs native image decoding in a disposable, subprocess-owned address space. */
import { dirname } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { z } from 'zod'

type Launcher = Pick<SubprocessRuntime, 'spawn'>
interface ThumbnailOptions { edge: number; quality: number; seconds: number }
type Operation = 'metadata' | 'frame' | ThumbnailOptions
const metadata = z.object({
  format: z.string(), width: z.int().positive(), height: z.int().positive(),
  pageHeight: z.int().positive().optional(), delay: z.array(z.int().nonnegative()).optional(),
})

/** Decode in ordinary Node or the isolated child only. */
export async function decodeImage(input: string | Uint8Array, operation: Operation) {
  const { default: sharp } = await import('sharp')
  if (typeof operation === 'object') {
    const { edge, quality } = operation
    return sharp(input).autoOrient().resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality }).timeout({ seconds: operation.seconds }).toBuffer()
  }
  const info = metadata.parse(await sharp(input).metadata())
  if (operation === 'frame') await sharp(input, { failOn: 'warning' }).stats()
  return info
}

const worker = `
  import { readFileSync } from 'node:fs'
  const { decodeImage } = await import(process.argv[1])
  const { path, bytes, operation } = JSON.parse(readFileSync(0, 'utf8'))
  const result = await decodeImage(path ?? Buffer.from(bytes, 'base64'), operation)
  process.stdout.write(Buffer.isBuffer(result) ? result.toString('base64') : JSON.stringify(result))
`

/** Caller supplies the import or derivation deadline. Never load libvips in the Electron Host. */
export function processImage(runtime: ImageRuntime | undefined, input: string | Uint8Array,
  operation: ThumbnailOptions, signal: AbortSignal): Promise<Buffer>
export function processImage(runtime: ImageRuntime | undefined, input: string | Uint8Array,
  operation: 'metadata' | 'frame', signal: AbortSignal): Promise<z.infer<typeof metadata>>
export async function processImage(runtime: ImageRuntime | undefined, input: string | Uint8Array,
  operation: Operation, signal: AbortSignal): Promise<Buffer | z.infer<typeof metadata>> {
  signal.throwIfAborted()
  if (!runtime) {
    if (process.versions.electron) throw new Error('Image subprocess unavailable')
    return decodeImage(input, operation)
  }
  const source = typeof input === 'string' ? { path: input } : { bytes: Buffer.from(input).toString('base64') }
  const output = await runtime.run({
    worker, moduleUrl: import.meta.url, input: { ...source, operation }, maxBytes: 2 * 1024 * 1024,
  }, signal)
  return typeof operation === 'object' ? Buffer.from(output, 'base64') : metadata.parse(JSON.parse(output))
}

interface ImageJob {
  worker: string
  moduleUrl: string
  input: object
  maxBytes: number
}

/** One queue per media store. A cancelled child keeps its slot until it exits. */
export class ImageRuntime {
  private readonly lifetime = new AbortController()
  private readonly queue = new Set<() => void>()
  private readonly pending = new Set<Promise<string>>()
  private busy = false

  private readonly launcher: Launcher

  constructor(launcher: Launcher) {
    this.launcher = launcher
  }

  /** Resolves after all queued and running image jobs have settled. */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    await Promise.allSettled(this.pending)
  }

  async run(job: ImageJob, caller: AbortSignal): Promise<string> {
    const signal = AbortSignal.any([caller, this.lifetime.signal])
    signal.throwIfAborted()
    const task = this.execute(job, signal)
    this.pending.add(task)
    try {
      return await task
    } finally {
      this.pending.delete(task)
    }
  }

  private async execute(job: ImageJob, signal: AbortSignal) {
    if (this.busy) {
      const ready = Promise.withResolvers<void>()
      const cancel = () => {
        if (this.queue.delete(ready.resolve)) ready.reject(signal.reason)
      }
      this.queue.add(ready.resolve)
      signal.addEventListener('abort', cancel, { once: true })
      try {
        await ready.promise
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }
    this.busy = true
    try {
      signal.throwIfAborted()
      return await runDecoder(this.launcher, job, signal)
    } finally {
      const next = this.queue.values().next().value
      if (next) {
        this.queue.delete(next)
        next()
      } else {
        this.busy = false
      }
    }
  }
}

async function runDecoder(runtime: Launcher, job: ImageJob, signal: AbortSignal) {
  // Development launchers supply plain Node. Packaged macOS/Windows ship only Electron's Node mode.
  const node = process.env.HUA_IMAGE_NODE
  const bundled = !node && process.platform !== 'linux' && !!process.versions.electron
  const child = runtime.spawn({
    argv: [node || (bundled || !process.versions.electron ? process.execPath : 'node'),
      '--input-type=module', '-e', job.worker, job.moduleUrl],
    // The module URL can point inside app.asar, but the OS needs a real directory.
    cwd: dirname(process.execPath), signal, graceMs: 1000,
    env: { ELECTRON_RUN_AS_NODE: bundled ? '1' : undefined, NODE_OPTIONS: undefined },
    stdio: { stdin: { data: JSON.stringify(job.input) },
      stdout: { maxBytes: job.maxBytes }, stderr: { maxBytes: 4096 } },
  })
  const result = await child.done
  signal.throwIfAborted()
  const output = child.collected.stdout?.readFrom(0)
  if (result.exitCode !== 0 || !output || output.lossy) throw new Error('Image subprocess failed')
  return output.text
}
