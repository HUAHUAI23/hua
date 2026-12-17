/** Explicit opt-in so missing release resources fail the check on a packaging runner. */
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { expect, it, onTestFinished } from 'vitest'
import * as FFmpeg from '../src/index.ts'

it.runIf(process.env.HUA_FFMPEG_TEST_BUNDLE === '1')('checks the configured release with and without captions', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LocalSubprocessRuntime).await()
  await ctx.plugin(FFmpeg, {
    resourceRoot: process.env.HUA_FFMPEG_ROOT ?? '',
    version: process.env.HUA_FFMPEG_VERSION ?? '',
    ffmpegSha256: process.env.HUA_FFMPEG_SHA256 ?? '',
    ffprobeSha256: process.env.HUA_FFPROBE_SHA256 ?? '',
  }).await()
  const signal = AbortSignal.timeout(30000)
  const check = (captions: boolean) => FFmpeg.checkComposeCapabilities(ctx.ffmpeg, { dissolve: true, captions }, signal)
  await check(false)
  if (process.env.HUA_FFMPEG_TEST_NO_FONT === '1') {
    await expect(check(true)).rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED', cause: { code: 'ENOENT' } })
  } else {
    await check(true)
  }
}, 35000)
