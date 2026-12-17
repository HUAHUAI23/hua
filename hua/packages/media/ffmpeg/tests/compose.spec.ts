import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { checkCaptionFrames } from '../src/captions.ts'
import { checkComposeCapabilities, type Ffmpeg } from '../src/index.ts'

function fixture() {
  const resolve = () => ({ ffmpeg: join('/bundle', 'bin', 'ffmpeg'), ffprobe: join('/bundle', 'bin', 'ffprobe'), version: 'test' })
  const run = vi.fn<Ffmpeg['run']>().mockResolvedValue('')
  const probe = vi.fn<Ffmpeg['probe']>().mockResolvedValue({ streams: [{ codec_name: 'h264' }, { codec_name: 'aac' }] })
  return { resolve, run, probe }
}

const signal = new AbortController().signal

it.each([true, false])('checks MP4 streams and cleans up with dissolve=%s', async dissolve => {
  const service = fixture()
  await checkComposeCapabilities(service, { dissolve, captions: false }, signal)
  const args = service.run.mock.calls[0]![0]
  expect(args.join(' ').includes('xfade=transition=fade')).toBe(dissolve)
  expect(args.join(' ').includes('acrossfade=')).toBe(dissolve)
  expect(service.probe).toHaveBeenCalledWith(args.at(-1), signal)
  expect(existsSync(dirname(args.at(-1)!))).toBe(false)
})

it.each([null, {}, { streams: [{ codec_name: 'aac' }] }, { streams: [{ codec_name: 'h264' }, { codec_name: 'mp3' }] }])(
  'rejects incomplete or incorrect output %j', async result => {
    const service = fixture()
    service.probe.mockResolvedValue(result)
    await expect(checkComposeCapabilities(service, { dissolve: false, captions: false }, signal)).rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED' })
  })

it('stops on encoder or filter failure and propagates cancellation', async () => {
  const service = fixture()
  service.run.mockRejectedValue(new Error('missing encoder'))
  await expect(checkComposeCapabilities(service, { dissolve: true, captions: false }, signal)).rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED' })
  expect(service.probe).not.toHaveBeenCalled()
  const controller = new AbortController()
  const reason = new Error('cancelled')
  service.run.mockImplementation(async () => {
    controller.abort(reason)
    throw controller.signal.reason
  })
  const check = checkComposeCapabilities(service, { dissolve: false, captions: false }, controller.signal)
  await expect(check).rejects.toBe(reason)
})

it('preserves deadline and space failures', async () => {
  const service = fixture()
  const timeout = new DOMException('probe deadline', 'TimeoutError')
  service.run.mockRejectedValueOnce(timeout).mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }))
  const needs = { captions: false, dissolve: false }
  await expect(checkComposeCapabilities(service, needs, signal)).rejects.toBe(timeout)
  await expect(checkComposeCapabilities(service, needs, signal)).rejects.toMatchObject({ code: 'HUA_COMPOSE_NO_SPACE' })
})

it.each(['aab', 'aaa', 'ab', 'abc'])('checks the two glyph frames and blank frame for %s', async labels => {
  const service = fixture()
  const dir = await mkdtemp(join(tmpdir(), "hua-ffmpeg space,[x]'"))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  service.run.mockResolvedValue(Array.from(labels, (value, i) => '0, ' + i + ', ' + value.repeat(64)).join('\n'))
  const check = checkCaptionFrames(service, dir, signal)
  if (labels === 'abc') await expect(check).resolves.toBeUndefined()
  else await expect(check).rejects.toThrow('Missing or indistinguishable Chinese glyphs')
  const [args, options] = service.run.mock.calls[0]!
  expect(args.join(' ')).toContain('subtitles=filename=')
  expect(options?.fontConfigFile).toBe(join(dir, 'fonts.conf'))
})
