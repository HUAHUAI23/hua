import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as FFmpeg from '@hua/ffmpeg'

/** Pinned Chinese caption font filename expected by `@hua/ffmpeg`. */
export const PINNED_CAPTION_FONT_NAME = 'NotoSansCJK-Regular.ttc'

/** Pinned SHA-256 digest of `NotoSansCJK-Regular.ttc` verified by `@hua/ffmpeg`. */
export const PINNED_CAPTION_FONT_SHA256 = 'b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a'

const SYSTEM_FONT_CANDIDATES = [
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
] as const

export interface ManagedFfmpegHandle {
  readonly ctx: Context
  readonly ffmpeg: FFmpeg.Ffmpeg
  readonly resourceRoot: string
  readonly fontConfigFile: string
  readonly version: string
  dispose(): Promise<void>
}

export interface ManagedFfmpegOptions {
  /** Override per-command timeout in milliseconds (defaults to 60000 for 1080p fixture encoding). */
  timeoutMs?: number
  /** Override thread cap passed to `@hua/ffmpeg` (defaults to 2). */
  threads?: number
}

async function sha256File(filePath: string): Promise<string> {
  return createHash('sha256').update(await readFile(filePath)).digest('hex')
}

async function findCaptionFontSource(): Promise<string> {
  const fromEnv = process.env.HUA_FFMPEG_ROOT
    ? join(process.env.HUA_FFMPEG_ROOT, 'fonts', PINNED_CAPTION_FONT_NAME)
    : undefined
  const candidates = fromEnv ? [fromEnv, ...SYSTEM_FONT_CANDIDATES] : [...SYSTEM_FONT_CANDIDATES]
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.R_OK)
      return candidate
    } catch {
      // Try next known location.
    }
  }
  throw new Error(`Pinned caption font ${PINNED_CAPTION_FONT_NAME} not found in managed root or system paths`)
}

/**
 * Escape a local subtitle path for FFmpeg's `subtitles=filename=...` filter option inside a filtergraph.
 * Matches `@hua/ffmpeg/src/captions.ts` without invoking a shell.
 */
export function escapeSubtitlesFilterPath(filePath: string): string {
  return filePath.replace(/[\\':]/g, '\\$&').replace(/[\\'[\],;]/g, '\\$&')
}

/**
 * Mount an isolated `@hua/ffmpeg` Host service backed by `LocalSubprocessRuntime`, verified SHA-256
 * binaries, and the pinned Chinese caption font with a private Fontconfig file.
 */
export async function createManagedFfmpeg(options: ManagedFfmpegOptions = {}): Promise<ManagedFfmpegHandle> {
  const ctx = new Context()
  const baseTmp = await realpath(tmpdir())
  const resourceRoot = await mkdtemp(join(baseTmp, 'hua-compose-fixture-bin-'))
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
    const fontsDir = join(resourceRoot, 'fonts')
    await mkdir(binDir, { recursive: true })
    await mkdir(fontsDir, { recursive: true })

    const ext = process.platform === 'win32' ? '.exe' : ''
    const sourceBinRoot = process.env.HUA_FFMPEG_ROOT ? join(process.env.HUA_FFMPEG_ROOT, 'bin') : '/usr/bin'

    const installBinary = async (tool: 'ffmpeg' | 'ffprobe') => {
      const target = join(binDir, `${tool}${ext}`)
      await copyFile(join(sourceBinRoot, `${tool}${ext}`), target)
      return { path: target, sha256: await sha256File(target) }
    }

    const ffmpegBin = await installBinary('ffmpeg')
    const ffprobeBin = await installBinary('ffprobe')

    const fontSource = await findCaptionFontSource()
    const fontTarget = join(fontsDir, PINNED_CAPTION_FONT_NAME)
    await copyFile(fontSource, fontTarget)
    const fontDigest = await sha256File(fontTarget)
    if (fontDigest !== PINNED_CAPTION_FONT_SHA256) {
      throw new Error(`Caption font SHA-256 mismatch: expected ${PINNED_CAPTION_FONT_SHA256}, got ${fontDigest}`)
    }

    const fontConfigFile = join(resourceRoot, 'fonts.conf')
    await writeFile(fontConfigFile, '<fontconfig></fontconfig>', 'utf8')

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

    return {
      ctx,
      ffmpeg: ctx.ffmpeg,
      resourceRoot,
      fontConfigFile,
      version,
      dispose,
    }
  } catch (error) {
    await dispose()
    throw error
  }
}
