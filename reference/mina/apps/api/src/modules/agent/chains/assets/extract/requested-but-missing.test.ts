import { describe, expect, test } from 'bun:test'

import { requestedButMissing } from './chain'

describe('what an image-only run leaves undone', () => {
  test('a new identity and a new state the request asked for are said back; existing ones and image requests are not', () => {
    const assets = [{ refKey: 'char_voice-cursor', variants: [{ stateKey: 'base' }] }]
    expect(requestedButMissing([
      { kind: 'state', title: 'window', assetRef: 'char_voice-cursor', stateKey: 'window-outfit' },
      { kind: 'state', title: 'base', assetRef: 'char_voice-cursor', stateKey: 'base' },
      { kind: 'identity', title: '普通男性同事' },
      { kind: 'identity', title: 'Voice Cursor 主讲人', assetRef: 'char_voice-cursor' },
      { kind: 'reference', title: 'phone image', assetRef: 'prop_1', stateKey: 'base' },
    ], assets)).toEqual([
      'not made here: the new state "window-outfit" of char_voice-cursor (this run only planned images for what exists; creating it is an asset revision)',
      'not made here: the new identity "普通男性同事" (this run only planned images for what exists; creating it is an asset revision)',
    ])
  })
})

describe('who a place says is present', () => {
  test('named subjects of a place\'s states and views are read as used by the episode', async () => {
    const { presentSubjects } = await import('./chain')
    expect(presentSubjects([
      { variants: [{ productionContext: { population: { subjects: [{ assetRef: 'char_voice-cursor' }] }, references: [{ population: { subjects: [{ assetRef: 'char_1' }] } }] } }] },
      { variants: [{ productionContext: { population: { subjects: [{ assetRef: 'char_voice-cursor' }] } } }, {}] },
    ])).toEqual(['char_voice-cursor', 'char_1'])
  })
})
