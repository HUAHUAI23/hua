/** 供媒体集成测试使用的本地 FFmpeg 实例。 */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { expect, onTestFinished } from 'vitest'
import * as FFmpeg from '../src/index.ts'

/**
 * 加载经摘要与版本核对的测试二进制，测试结束时释放。
 * @param home - 隔离的测试目录。
 * @returns 实际执行探测、生成和抽帧的服务。
 */
export async function managed(home: string) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime).await()
  const bin = join(home, 'bin')
  await mkdir(bin)
  async function install(tool: string) {
    const path = join(bin, tool)
    await copyFile(join('/usr/bin', tool), path)
    return createHash('sha256').update(await readFile(path)).digest('hex')
  }
  const ffmpegSha256 = await install('ffmpeg')
  const ffprobeSha256 = await install('ffprobe')
  const check = ctx.subprocess.spawn({
    argv: [join(bin, 'ffmpeg'), '-version'], cwd: home, signal: AbortSignal.timeout(5000), graceMs: 1000,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 16384 }, stderr: { maxBytes: 4096 } },
  })
  expect((await check.done).exitCode).toBe(0)
  const version = check.collected.stdout?.readFrom(0).text.split(/\s+/)[2]
  if (!version) throw new Error('Missing fixture version')
  await ctx.plugin(FFmpeg, { resourceRoot: home, version, ffmpegSha256, ffprobeSha256 }).await()
  return ctx.ffmpeg
}
