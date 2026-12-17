import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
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
  await checkComposeCapabilities(service, { dissolve }, signal)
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
    await expect(checkComposeCapabilities(service, { dissolve: false }, signal)).rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED' })
  })

it('stops on encoder or filter failure and propagates cancellation', async () => {
  const service = fixture()
  service.run.mockRejectedValue(new Error('missing encoder'))
  await expect(checkComposeCapabilities(service, { dissolve: true }, signal)).rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED' })
  expect(service.probe).not.toHaveBeenCalled()
  const controller = new AbortController()
  service.run.mockImplementation(async () => {
    controller.abort(new Error('cancelled'))
    throw controller.signal.reason
  })
  const check = checkComposeCapabilities(service, { dissolve: false }, controller.signal)
  await expect(check).rejects.toThrow('cancelled')
})
