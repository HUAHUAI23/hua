import { describe, expect, test } from 'bun:test'
import type { WatchObservation } from '@mina/contracts/modules/production/edit-protocol'
import { renderObservation, watchStatistics, watchSummary } from './watch-result'

const watched = (id: string): WatchObservation => ({ id, mediaObjectId: `media_${id}`, range: [0, 1], method: 'frames', cached: false, tokens: 12, result: {
  picture: [], defects: [], usable: [], sound: { speech: [], pauses: [], recognized: false }, summary: 'observed',
} })

describe('watch job results', () => {
  test('waveform measurements do not imply listening or checking defects', () => {
    const item = watched('audio')
    if ('error' in item) throw new Error('Expected a measurement')
    const audio = { ...item, method: 'waveform' as const }
    expect(watchSummary([audio], 'zh-Hans')).toContain('仅测量了波形')
    expect(renderObservation(audio, 'en')).not.toContain('Defects: none')
    expect(renderObservation(audio, 'en')).not.toContain('no speech')
  })

  test('all failed materials are a failure with a truthful count', () => {
    const observations: WatchObservation[] = [{ id: 'a', error: 'could not observe', failure: { code: 'MEDIA_VIEWING_FAILED', stage: 'observe', message: 'Could not observe.' } }]
    expect(watchStatistics(observations)).toMatchObject({ status: 'failed', failedCount: 1, watched: [] })
    expect(watchSummary(observations, 'en')).toBe('Observed 0/1 materials; 1 failed.')
  })

  test('partial failure keeps successful timelines and accounts only for successful model usage', () => {
    const observations: WatchObservation[] = [watched('a'), { id: 'b', error: 'could not observe', failure: { code: 'MEDIA_VIEWING_FAILED', stage: 'observe', message: 'Could not observe.' } }]
    expect(watchStatistics(observations)).toMatchObject({ status: 'partial', failedCount: 1, watchTokens: 12, watchFrameCount: 1 })
    expect(watchSummary(observations, 'zh-Hans')).toBe('已观看 1/2 个素材，1 个失败。')
  })

  test('a failed comparison leaves its observation available and reports the distinction', () => {
    const observation: WatchObservation = { ...watched('a'), comparisonFailure: { code: 'MEDIA_VIEWING_COMPARISON_FAILED', stage: 'compare', message: 'Comparison failed.' } }
    expect(watchStatistics([observation])).toMatchObject({ status: 'partial', failedCount: 0, comparisonFailures: 1, watched: [observation] })
    expect(watchSummary([observation], 'en')).toContain('1 comparisons failed; their observations are retained.')
  })

  test('measured hard cuts are reported, and their absence on an old observation says nothing', () => {
    const cut = watched('a')
    if ('error' in cut) throw new Error('unexpected')
    expect(renderObservation({ ...cut, result: { ...cut.result, cuts: [3, 5.04] } }, 'en')).toContain('Hard cuts (measured): 3s, 5.04s')
    expect(renderObservation({ ...cut, result: { ...cut.result, cuts: [] } }, 'zh-Hans')).toContain('硬切（实测）: 无')
    expect(renderObservation(cut, 'en')).not.toContain('Hard cuts')
  })
})
