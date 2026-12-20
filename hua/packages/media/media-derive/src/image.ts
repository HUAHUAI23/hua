/** Desktop runs native image decoding in a disposable, subprocess-owned address space. */
import { dirname } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { z } from 'zod'

export type ImageRuntime = Pick<SubprocessRuntime, 'spawn'> & { readonly host?: object }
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

// Keep one native decoder active per Host runtime, including while a cancelled child exits.
const queues = new WeakMap<object, Set<() => void>>()

async function acquireDecoder(host: object, signal: AbortSignal) {
  const queue = queues.get(host)
  if (!queue) {
    queues.set(host, new Set())
    return
  }
  const ready = Promise.withResolvers<void>()
  const cancel = () => {
    if (queue.delete(ready.resolve)) ready.reject(signal.reason)
  }
  queue.add(ready.resolve)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await ready.promise
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

function releaseDecoder(host: object) {
  const queue = queues.get(host)
  const next = queue?.values().next().value
  if (queue && next) {
    queue.delete(next)
    next()
  } else {
    queues.delete(host)
  }
}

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
  const output = await runImageWorker(runtime, {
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

/** Serialize native image jobs through child exit, including cancellation and failure. */
export async function runImageWorker(runtime: ImageRuntime, job: ImageJob, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const host = runtime.host ?? runtime
  await acquireDecoder(host, signal)
  try {
    signal.throwIfAborted()
    return await runDecoder(runtime, job, signal)
  } finally {
    releaseDecoder(host)
  }
}

async function runDecoder(runtime: ImageRuntime, job: ImageJob, signal: AbortSignal) {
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
