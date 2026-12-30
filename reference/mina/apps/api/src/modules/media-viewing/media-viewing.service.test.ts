import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { ScratchSpace } from '../../lib/process/scratch'
import { describe, expect, test } from 'bun:test'
import type { MediaObservation } from '@mina/contracts/modules/production/edit-protocol'
import { MediaViewingService, type ViewingModel } from './media-viewing.service'
import type { ViewingKey, ViewingRecord, ViewingRepository } from './viewing.repository'

const result: MediaObservation = { picture: [], defects: [], usable: [], sound: { speech: [], pauses: [], recognized: false }, summary: 'seen', cuts: [3, 5] }

describe('viewing cache', () => {
  test('the whole material is found again when a later probe measured it a few milliseconds longer', async () => {
    const asked: ViewingKey[] = []
    const repository: ViewingRepository = {
      find: async key => { asked.push(key); return key.whole && key.method === 'video' ? { ...key, rangeToMs: 9_056, result } as ViewingRecord : undefined },
      save: async () => { throw new Error('nothing is saved') },
      exclusive: async () => { throw new Error('nothing is watched') },
    }
    const service = new MediaViewingService({ repository, scratch: {} as never,
      media: { getReadyMediaObject: async () => ({ kind: 'video', durationSeconds: 9.088 }) } as never })
    const model = { key: 'm', video: true, vision: true, observe: async () => { throw new Error('not called') }, rejectVideo: () => {} } satisfies ViewingModel
    const viewed = await service.watch('acct', 'media_1', undefined, model)
    expect(viewed.cached).toBe(true)
    expect(viewed.range).toEqual([0, 9_056])
    expect(viewed.result.cuts).toEqual([3, 5])
    expect(asked[0]).toMatchObject({ whole: true, rangeFromMs: 0 })
  })

  test('a range is looked up by both of its ends', async () => {
    const asked: ViewingKey[] = []
    const repository: ViewingRepository = {
      find: async key => { asked.push(key); return { ...key, result } as ViewingRecord },
      save: async () => undefined, exclusive: async () => { throw new Error('nothing is watched') },
    }
    const service = new MediaViewingService({ repository, scratch: {} as never,
      media: { getReadyMediaObject: async () => ({ kind: 'video', durationSeconds: 9.088 }) } as never })
    const model = { key: 'm', video: true, vision: true, observe: async () => { throw new Error('not called') }, rejectVideo: () => {} } satisfies ViewingModel
    await service.watch('acct', 'media_1', [1_000, 2_000], model)
    expect(asked[0]?.whole).toBeUndefined()
    expect(asked[0]).toMatchObject({ rangeFromMs: 1_000, rangeToMs: 2_000 })
  })
})

test('audio-only bin material supports bounded listening and measured fallback', async () => {
  const bytes = execFileSync('ffmpeg', ['-loglevel','error','-f','lavfi','-i','sine=frequency=440:duration=2','-f','mp3','pipe:1'])
  const service = new MediaViewingService({ scratch: new ScratchSpace(tmpdir(), 8 * 1024 ** 2, true),
    repository: {} as never, media: {
      getReadyMediaObject: async () => ({ kind: 'audio', byteSize: bytes.length }),
      readObjectStream: async () => new Response(bytes).body,
    } as never })
  const model: ViewingModel = { key: 'a', video: false, vision: false, rejectVideo() {}, observe: async () => { throw new Error('no picture') } }
  const fallback = await service.watch('a', 'tone', [500, 1000], model)
  expect(fallback.method).toBe('waveform')
  expect(fallback.result.summary).toContain('Normalized peaks')
  model.listen = async (clip, at) => ({ summary: 'test ' + at, tokens: clip.length })
  const heard = await service.watch('a', 'tone', [500, 1000], model)
  expect(heard.method).toBe('audio')
  expect(heard.result.summary).toContain('test 500')
  expect(heard.tokens).toBeGreaterThan(0)
  model.listen = async () => { throw new Error('quota exceeded') }
  await expect(service.watch('a', 'tone', [500, 1000], model)).rejects.toThrow('quota exceeded')
  model.listen = async () => { throw new Error('unsupported') }
  expect((await service.watch('a', 'tone', [500, 1000], model)).method).toBe('waveform')
})
