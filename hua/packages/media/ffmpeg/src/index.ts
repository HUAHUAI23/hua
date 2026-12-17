import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import Schema from '@deepseek-ai/schemastery'
import { execute, limitedArgs } from './process.ts'

export { checkComposeCapabilities } from './compose.ts'

export const name = 'hua-ffmpeg'
export const inject = ['subprocess']

/** The Host supplies the platform-specific resource root and pinned build identity. */
export const Config = Schema.object({
  resourceRoot: Schema.string().default(''),
  version: Schema.string().default(''),
  ffmpegSha256: Schema.string().default(''),
  ffprobeSha256: Schema.string().default(''),
  threads: Schema.natural().min(1).max(64).default(2),
  niceness: Schema.natural().max(19).default(5),
  timeoutMs: Schema.natural().min(1).max(2147483647).default(30_000),
  graceMs: Schema.natural().min(1).max(2147483647).default(1000),
  maxOutputBytes: Schema.natural().min(1).max(2147483647).default(1024 * 1024),
})
export type Config = ReturnType<typeof Config>

export interface RunOptions {
  signal?: AbortSignal
  timeoutMs?: number
  niceness?: number
}

export interface Ffmpeg {
  /** Verified absolute paths and common version. Throws HUA_FFMPEG_UNAVAILABLE on startup failure. */
  resolve(): Readonly<{ ffmpeg: string; ffprobe: string; version: string }>
  /** Run trusted Host arguments for local processing and return complete UTF-8 stdout. */
  run(args: readonly string[], options?: RunOptions): Promise<string>
  /** Read import metadata or timing for the first non-cover video stream of an absolute local file. */
  probe(path: string, signal: AbortSignal, stream?: 'V:0'): Promise<unknown>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    ffmpeg: Ffmpeg
  }
}

async function binary(root: string, tool: string, expected: string) {
  const path = join(root, 'bin', process.platform === 'win32' ? tool + '.exe' : tool)
  if (await realpath(path) !== path || !(await stat(path)).isFile()) throw new Error('Invalid binary: ' + tool)
  await access(path, constants.X_OK)
  const digest = createHash('sha256')
  const stream: AsyncIterable<Uint8Array> = createReadStream(path)
  for await (const chunk of stream) digest.update(chunk)
  if (digest.digest('hex') !== expected.toLowerCase()) throw new Error('SHA-256 mismatch: ' + tool)
  return path
}

async function verify(ctx: Context, config: Config, stop: AbortSignal) {
  if (!isAbsolute(config.resourceRoot) || !/^\S+$/.test(config.version)) throw new Error('Missing FFmpeg configuration')
  const root = await realpath(config.resourceRoot)
  const ffmpeg = await binary(root, 'ffmpeg', config.ffmpegSha256)
  const ffprobe = await binary(root, 'ffprobe', config.ffprobeSha256)
  for (const [tool, file] of Object.entries({ ffmpeg, ffprobe })) {
    const output = await execute(ctx.subprocess, config, stop, file, ['-version'], { niceness: 0 })
    const [program, label, version] = output.split(/\s+/, 3)
    if (program !== tool || label !== 'version' || version !== config.version) throw new Error('Version mismatch: ' + tool)
  }
  return Object.freeze({ ffmpeg, ffprobe, version: config.version })
}

/** Keep image imports available even on hosts without the media bundle. */
export async function apply(ctx: Context, config: Config) {
  const stop = new AbortController()
  ctx.effect(() => () => { stop.abort() }, 'FFmpeg processes')
  const paths = await verify(ctx, config, stop.signal).catch((cause: unknown) => {
    const error = new HarnessError(
      `FFmpeg unavailable at ${config.resourceRoot || '(unset)'} (expected ${config.version || '(unset)'})`,
      'HUA_FFMPEG_UNAVAILABLE', { cause })
    ctx.logger.warn(error.code, { error })
    return error
  })
  function resolve() {
    if (paths instanceof HarnessError) throw paths
    return paths
  }
  ctx.provide('ffmpeg', {
    resolve,
    async run(args, options = {}) {
      return execute(ctx.subprocess, config, stop.signal, resolve().ffmpeg, limitedArgs(args, config.threads), options)
    },
    async probe(path, signal, stream) {
      if (!isAbsolute(path)) throw new RangeError('Expected an absolute media path')
      const output = await execute(ctx.subprocess, config, stop.signal, resolve().ffprobe, [
        '-v', 'error', '-protocol_whitelist', 'file', '-threads', String(config.threads),
        ...(stream ? ['-select_streams', stream] : []),
        '-show_entries', stream
          ? 'format=start_time:stream=start_time,duration:stream_tags=DURATION'
          : 'format=duration,format_name:stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate:stream_disposition=attached_pic',
        '-of', 'json', '-i', path,
      ], { signal })
      const result: unknown = JSON.parse(output)
      return result
    },
  } satisfies Ffmpeg)
}
