import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as FFmpeg from '@hua/ffmpeg'

export interface ManagedFfmpegHandle {
  readonly ctx: Context
  readonly ffmpeg: FFmpeg.Ffmpeg
  readonly resourceRoot: string
  readonly version: string
  /** Read per-frame displayed presentation timestamps (integer ms) via the verified ffprobe binary. */
  probeFramePtsMs(filePath: string, signal?: AbortSignal): Promise<number[]>
  dispose(): Promise<void>
}

export interface ManagedFfmpegOptions {
  /** Override per-command timeout in milliseconds (defaults to 60000). */
  timeoutMs?: number
  /** Override thread cap passed to `@hua/ffmpeg` (defaults to 2). */
  threads?: number
}

async function sha256File(filePath: string): Promise<string> {
  return createHash('sha256').update(await readFile(filePath)).digest('hex')
}

/**
 * Mount an isolated `@hua/ffmpeg` Host service backed by `LocalSubprocessRuntime` and verified
 * SHA-256 `ffmpeg` / `ffprobe` binaries, without spawning unverified `PATH` binaries.
 */
export async function createManagedFfmpeg(options: ManagedFfmpegOptions = {}): Promise<ManagedFfmpegHandle> {
  const ctx = new Context()
  const baseTmp = await realpath(tmpdir())
  const resourceRoot = await mkdtemp(join(baseTmp, 'hua-ref-fixture-bin-'))
  let disposed = false

  const dispose = async () => {
    if (disposed) return
    disposed = true
    await ctx.fiber.dispose()
    await rm(resourceRoot, { recursive: true, force: true })
  }

  try {
    await ctx.plugin(LocalSubprocessRuntime).await()

    const binDir = join(resourceRoot, 'bin')
    await mkdir(binDir, { recursive: true })

    const ext = process.platform === 'win32' ? '.exe' : ''
    const sourceBinRoot = process.env.HUA_FFMPEG_ROOT ? join(process.env.HUA_FFMPEG_ROOT, 'bin') : '/usr/bin'

    const installBinary = async (tool: 'ffmpeg' | 'ffprobe') => {
      const target = join(binDir, `${tool}${ext}`)
      await copyFile(join(sourceBinRoot, `${tool}${ext}`), target)
      return { path: target, sha256: await sha256File(target) }
    }

    const ffmpegBin = await installBinary('ffmpeg')
    const ffprobeBin = await installBinary('ffprobe')

    const versionCheck = ctx.subprocess.spawn({
      argv: [ffmpegBin.path, '-version'],
      cwd: resourceRoot,
      signal: AbortSignal.timeout(5000),
      graceMs: 1000,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 16384 }, stderr: { maxBytes: 4096 } },
    })
    const versionExit = await versionCheck.done
    if (versionExit.exitCode !== 0) {
      throw new Error(`Failed to read managed ffmpeg version (exit ${String(versionExit.exitCode)})`)
    }
    const version = versionCheck.collected.stdout?.readFrom(0).text.split(/\s+/)[2]
    if (!version) throw new Error('Missing managed ffmpeg version token')

    await ctx.plugin(FFmpeg, {
      resourceRoot,
      version,
      ffmpegSha256: ffmpegBin.sha256,
      ffprobeSha256: ffprobeBin.sha256,
      threads: options.threads ?? 2,
      timeoutMs: options.timeoutMs ?? 60_000,
    }).await()

    const probeFramePtsMs = async (filePath: string, signal?: AbortSignal): Promise<number[]> => {
      if (!isAbsolute(filePath)) throw new RangeError('Expected an absolute media path')
      const resolved = ctx.ffmpeg.resolve()
      const handle = ctx.subprocess.spawn({
        argv: [
          resolved.ffprobe,
          '-v', 'error',
          '-protocol_whitelist', 'file',
          '-select_streams', 'v:0',
          '-show_entries', 'frame=best_effort_timestamp_time',
          '-of', 'csv=p=0',
          '-i', filePath,
        ],
        cwd: resourceRoot,
        signal: signal ?? AbortSignal.timeout(options.timeoutMs ?? 60_000),
        graceMs: 1000,
        stdio: { stdin: 'ignore', stdout: { maxBytes: 1024 * 1024 }, stderr: { maxBytes: 65536 } },
      })
      const exit = await handle.done
      if (exit.exitCode !== 0) {
        const stderr = handle.collected.stderr?.readFrom(0).text.trim() ?? ''
        throw new Error(`ffprobe frame PTS failed (exit ${String(exit.exitCode)}): ${stderr}`)
      }
      const raw = handle.collected.stdout?.readFrom(0).text ?? ''
      const ptsMs: number[] = []
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.replace(/,+$/, '').trim()
        if (!trimmed) continue
        const seconds = Number(trimmed)
        if (!Number.isFinite(seconds)) {
          throw new Error(`Unexpected ffprobe timestamp line: ${line}`)
        }
        ptsMs.push(Math.round(seconds * 1000))
      }
      return ptsMs
    }

    return {
      ctx,
      ffmpeg: ctx.ffmpeg,
      resourceRoot,
      version,
      probeFramePtsMs,
      dispose,
    }
  } catch (error) {
    await dispose()
    throw error
  }
}
