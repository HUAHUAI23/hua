import { describe, expect, test } from 'bun:test'

import { canvasSurface, sectionSurface, stageSurface } from './chat-surface'

describe('agent chat surfaces', () => {
  test('keeps the general canvas controls', () => {
    expect(canvasSurface()).toEqual({ attachments: 'any', kind: 'canvas', showChainPicker: true, showThreadHistory: true })
  })

  test('keeps stage chat fixed and private from thread controls', () => {
    expect(stageSurface()).toEqual({ attachments: 'any', kind: 'stage', showChainPicker: false, showThreadHistory: false })
  })

  test('maps section kind to its fixed chain and attachment policy', () => {
    expect(sectionSurface('episode_assets')).toEqual({
      attachments: 'images', chainKey: 'assets.extract', kind: 'section', showChainPicker: false, showThreadHistory: false,
      transcriptChainKeys: ['assets.extract', 'assets.curation'],
    })
    expect(sectionSurface('episode_shots')).toEqual({
      attachments: 'images', chainKey: 'production.storyboard_to_video', kind: 'section', showChainPicker: false, showThreadHistory: false,
      transcriptChainKeys: ['production.storyboard_to_video', 'writing.storyboard'],
    })
  })
})
