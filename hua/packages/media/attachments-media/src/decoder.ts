/** 桌面附件与媒体库共享解码队列，图片字节只通过子进程管道传递。 */
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AttachmentError, AttachmentId, ImageVariantId, isAttachmentError } from '@deepseek-ai/dsh-attachment'
import type { ImageRuntime } from '@hua/media-derive'
import { z } from 'zod'

const worker = `
  import { readFileSync } from 'node:fs'
  const { method, args, bytes, source } = JSON.parse(readFileSync(0, 'utf8'))
  if (source) {
    process.env.TSX_TSCONFIG_PATH = source.config
    await import(source.loader)
  }
  const local = await import(process.argv[1])
  if (bytes !== undefined) args[method === 'prepareImageFile' ? 0 : 1].data = Buffer.from(bytes, 'base64')
  try {
    const result = await local[method](...args)
    process.stdout.write(JSON.stringify({ ...result, data: Buffer.from(result.data).toString('base64') }))
  } catch (error) {
    if (error.name !== 'AttachmentError') throw error
    process.stdout.write(JSON.stringify({ name: error.name, code: error.code, message: error.message }))
  }
`

const id = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const dimensions = z.object({ width: z.int().positive(), height: z.int().positive() })
const image = dimensions.extend({
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  bytes: z.int().positive(),
})
const ref = image.extend({
  attachmentId: id.transform(AttachmentId),
  name: z.string().optional(),
  originalDimensions: dimensions.optional(),
}).transform(({ name, originalDimensions, ...required }) => ({
  ...required, ...(name === undefined ? {} : { name }), ...(originalDimensions ? { originalDimensions } : {}),
}))
const data = z.base64().transform(value => Buffer.from(value, 'base64'))
const stored = z.object({ ref, data }).refine(value => value.ref.bytes === value.data.length)
const request = image.extend({
  attachment: ref, variantId: id.transform(ImageVariantId), data,
  depth: z.literal('uchar'), space: z.literal('srgb'), hasAlpha: z.boolean(),
}).refine(value => value.bytes === value.data.length)
const failure = z.object({ name: z.literal('AttachmentError'), code: z.string(), message: z.string() })

export interface Job {
  method: 'prepareImageFile' | 'readImageFile' | 'readRequestImageFile'
  args: readonly unknown[]
  data?: Uint8Array
  maxBytes: number
  signal?: AbortSignal | undefined
}

/** 只在普通 Node 中允许直接调用本机 provider。 */
export function attachmentDecoder(runtime: ImageRuntime | undefined, timeoutMs: number, lifetime: AbortSignal) {
  if (!runtime) {
    if (process.versions.electron) throw new AttachmentError('图片子进程不可用。', 'ATTACHMENT_READ_FAILED')
    return undefined
  }
  // 源码启动时子进程没有继承 Host 的 tsx 钩子，安装包直接加载编译后的入口。
  const resolve = createRequire(import.meta.url).resolve
  const source = import.meta.url.endsWith('.ts') ? {
    config: fileURLToPath(new URL('../../../../../tsconfig.json', import.meta.url)),
    loader: pathToFileURL(resolve('tsx/esm')).href,
  } : undefined
  const moduleUrl = pathToFileURL(resolve(source
    ? '@deepseek-ai/dsh-attachment-local/src/index.ts'
    : '@deepseek-ai/dsh-attachment-local')).href
  return async function decode<T>(job: Job, schema: z.ZodType<T>): Promise<T> {
    const deadline = AbortSignal.timeout(timeoutMs)
    const signal = AbortSignal.any(job.signal ? [job.signal, deadline, lifetime] : [deadline, lifetime])
    try {
      const output = await runtime.run({
        worker, moduleUrl,
        input: { source, method: job.method, args: job.args, bytes: job.data && Buffer.from(job.data).toString('base64') },
        maxBytes: 4 * Math.ceil(job.maxBytes / 3) + 65536,
      }, signal)
      const result: unknown = JSON.parse(output)
      const error = failure.safeParse(result)
      if (error.success) {
        const cause = Object.assign(new Error(error.data.message), error.data)
        if (isAttachmentError(cause)) throw new AttachmentError(cause.message, cause.code)
      }
      return schema.parse(result)
    } catch (error) {
      job.signal?.throwIfAborted()
      if (isAttachmentError(error)) throw error
      const code = job.method === 'prepareImageFile' ? 'ATTACHMENT_WRITE_FAILED' : 'ATTACHMENT_READ_FAILED'
      throw new AttachmentError('图片子进程处理失败。', code, { cause: error })
    }
  }
}

export const results = { stored, request }
