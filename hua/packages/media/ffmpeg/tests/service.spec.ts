import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as FFmpeg from '../src/index.ts'

async function fixture() {
  const ctx = new Context()
  const root = await mkdtemp(join(await realpath(tmpdir()), 'hua ffmpeg-'))
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await ctx.plugin(LocalSubprocessRuntime).await()
  await mkdir(join(root, 'bin'))
  const ffmpeg = join(root, 'bin', 'ffmpeg')
  const ffprobe = join(root, 'bin', 'ffprobe')
  async function digest(file: string) {
    return createHash('sha256').update(await readFile(file)).digest('hex')
  }
  async function mount(version: string, overrides: Partial<FFmpeg.Config> = {}) {
    await ctx.plugin(FFmpeg, {
      resourceRoot: root, version, ffmpegSha256: await digest(ffmpeg), ffprobeSha256: await digest(ffprobe),
      ...overrides,
    }).await()
    return ctx.ffmpeg
  }
  return { ctx, root, ffmpeg, ffprobe, mount }
}

async function scripts() {
  const files = await fixture()
  for (const tool of ['ffmpeg', 'ffprobe'] as const) {
    await writeFile(files[tool], `#!/bin/sh
if [ "$1" = "-version" ]; then echo "${tool} version 7.1 test"; exit; fi
case "$*" in
  *ready*) for arg do last="$arg"; done; echo ready > "$last"; exec /bin/sleep 30 ;;
  *wait*) exec /bin/sleep 30 ;;
  *sample.mp4*) echo 'Error writing trailer of private.mp4: No space left on device' >&2; exit 1 ;;
  *metadata*) echo '    title: No space left on device' >&2; exit 228 ;;
  *fail*) exit 1 ;;
  *) echo "$PATH $LD_LIBRARY_PATH $*" ;;
esac
`, { mode: 0o755 })
  }
  return files
}

describe.skipIf(process.platform === 'win32')('managed media commands', { timeout: 20000 }, () => {
  it.each(['relative', 'missing', 'permission', 'digest', 'version'])('disables both tools on %s failure', async failure => {
    const { ctx, mount, root, ffprobe } = await scripts()
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    if (failure === 'permission') await chmod(ffprobe, 0o644)
    const service = await mount(failure === 'version' ? '7' : '7.1', {
      resourceRoot: failure === 'relative' ? '.' : failure === 'missing' ? join(root, 'missing') : root,
      ...(failure === 'digest' ? { ffprobeSha256: '0'.repeat(64) } : {}),
    })
    const unavailable = { code: 'HUA_FFMPEG_UNAVAILABLE' }
    expect(() => service.resolve()).toThrow(expect.objectContaining(unavailable))
    await expect(service.run([])).rejects.toMatchObject(unavailable)
    await expect(service.probe(ffprobe, new AbortController().signal)).rejects.toMatchObject(unavailable)
    await expect(FFmpeg.checkComposeCapabilities(service, { dissolve: true, captions: false }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED', cause: unavailable })
    expect(spawn).toHaveBeenCalledTimes(failure === 'version' ? 1 : 0)
  })

  it('requires the pinned font before spawning a caption probe', async () => {
    const { ctx, mount, root } = await scripts()
    const service = await mount('7.1')
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    const check = () => FFmpeg.checkComposeCapabilities(service, { dissolve: false, captions: true }, new AbortController().signal)
    await expect(check()).rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED', cause: { code: 'ENOENT' } })
    await mkdir(join(root, 'fonts'))
    await writeFile(join(root, 'fonts', 'NotoSansCJK-Regular.ttc'), 'invalid')
    const invalidFont = check()
    await expect(invalidFont).rejects.toHaveProperty('code', 'HUA_COMPOSE_UNSUPPORTED')
    await expect(invalidFont).rejects.toHaveProperty('cause.message', expect.stringContaining('SHA-256'))
    expect(spawn).not.toHaveBeenCalled()
  })

  it('uses absolute paths, restricts library lookup and limits decoding, filtering and encoding', async () => {
    const { ctx, mount, ffmpeg, ffprobe, root } = await scripts()
    const service = await mount('7.1', { threads: 3 })
    expect(service.resolve()).toEqual({ ffmpeg, ffprobe, version: '7.1' })
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    const text = await service.run(['-i', '/tmp/input', 'out'], { niceness: 7 })
    expect(text).toContain(join(root, 'bin') + ' ' + join(root, 'lib'))
    expect(text).toContain('-filter_threads 3 -filter_complex_threads 3 -threads 3 -i /tmp/input -threads 3 out')
    expect(spawn.mock.calls[0]?.[0].argv.slice(0, 4)).toEqual(['/usr/bin/nice', '-n', '7', ffmpeg])
    await expect(service.run(['-threads:v', '0'])).rejects.toThrow(RangeError)
    await expect(service.run([], { timeoutMs: 2147483648 })).rejects.toThrow(RangeError)
    await expect(service.run([], { niceness: -1 })).rejects.toThrow(RangeError)
    await expect(service.run(['fail'])).rejects.toMatchObject({ code: 'HUA_FFMPEG_FAILED' })
  })

  it.each(['pipe', 'lease'])('stops a running command on loss of its %s', async loss => {
    const { ctx, root, mount } = await scripts()
    const service = await mount('7.1')
    const path = join(root, 'lease')
    await writeFile(path, '', { flag: 'wx' })
    const ready = join(root, 'ready')
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    const run = FFmpeg.withFfmpegLease(path, () => service.run([ready])).catch((error: unknown) => error)
    const child = spawn.mock.results[0]
    if (child?.type !== 'return') throw new Error('Expected a managed child process')
    try {
      await vi.waitFor(() => { expect(existsSync(ready)).toBe(true) }, { timeout: 5000 })
      if (loss === 'pipe') child.value.stdin!.end()
      else await rm(path)
      expect(await child.value.waitForExit(AbortSignal.timeout(5000))).toBe(true)
      expect(await run).toMatchObject({ code: 'HUA_FFMPEG_FAILED' })
    } finally {
      child.value.terminate()
      await run
    }
  })

  it('distinguishes a full sample output from an exit code or input metadata', async () => {
    const { mount } = await scripts()
    const service = await mount('7.1')
    await expect(service.run(['metadata'])).rejects.toMatchObject({ code: 'HUA_FFMPEG_FAILED' })
    const check = FFmpeg.checkComposeCapabilities(service, { dissolve: false, captions: false }, new AbortController().signal)
    await expect(check).rejects.toMatchObject({
      code: 'HUA_COMPOSE_NO_SPACE',
      cause: { code: 'HUA_FFMPEG_NO_SPACE' },
    })
    await expect(check).rejects.toHaveProperty('cause.message', expect.not.stringContaining('private.mp4'))
  })

  it('rejects truncated output instead of returning a partial result', async () => {
    const { mount } = await scripts()
    const service = await mount('7.1', { maxOutputBytes: 32 })
    await expect(service.run(['echo'])).rejects.toMatchObject({ code: 'HUA_FFMPEG_FAILED' })
  })

  it('preserves cancellation and deadline reasons after managed termination', async () => {
    const { mount, ctx } = await scripts()
    const service = await mount('7.1')
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    const caller = new AbortController()
    const run = service.run(['wait'], { signal: caller.signal })
    caller.abort(new Error('cancelled by caller'))
    await expect(run).rejects.toBe(caller.signal.reason)
    await expect(service.run(['wait'], { timeoutMs: 100 })).rejects.toMatchObject({ name: 'TimeoutError' })
    await expect(service.run([], { signal: caller.signal })).rejects.toBe(caller.signal.reason)
    expect(spawn).toHaveBeenCalledTimes(2)
    for (const result of spawn.mock.results) {
      if (result.type !== 'return') throw new Error('Expected a managed subprocess handle')
      expect(await result.value.waitForExit(AbortSignal.timeout(1000))).toBe(true)
    }
  })
})

// Only the test fixture uses these explicit Linux tools. The plugin receives a private resource tree.
it.runIf(existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe'))('probes a synthetic MP4 with an audio track', async () => {
  const { ctx, root, mount, ffmpeg, ffprobe } = await fixture()
  await copyFile('/usr/bin/ffmpeg', ffmpeg)
  await copyFile('/usr/bin/ffprobe', ffprobe)
  const check = ctx.subprocess.spawn({
    argv: [ffmpeg, '-version'], cwd: root, graceMs: 1000, signal: AbortSignal.timeout(5000),
    stdio: { stdin: 'ignore', stdout: { maxBytes: 16384 }, stderr: { maxBytes: 4096 } },
  })
  expect((await check.done).exitCode).toBe(0)
  const version = check.collected.stdout?.readFrom(0).text.split(/\s+/)[2]
  if (!version) throw new Error('Missing fixture version')
  const service = await mount(version)
  const path = join(root, 'sample.mp4')
  await service.run([
    '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=25:duration=1',
    '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'mpeg4', '-c:a', 'aac', path,
  ])
  expect(await service.probe(path, new AbortController().signal)).toMatchObject({
    format: { duration: '1.000000' },
    streams: [{ codec_type: 'video', width: 160, height: 90, avg_frame_rate: '25/1' }, { codec_type: 'audio' }],
  })
}, 15000)
