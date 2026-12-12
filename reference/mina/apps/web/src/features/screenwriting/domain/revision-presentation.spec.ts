import { expect, test } from 'bun:test'
import type { ScriptDocumentSummary, ScriptRevisionDocumentState } from '@mina/contracts/modules/screenwriting'
import { byEpisodeOrder, documentInStage, revisionDependents, staleInStage } from './revision-presentation'

const document = (id: string, docType: string, extra: Partial<ScriptDocumentSummary> = {}) => ({ id, docType, title: id, ...extra }) as ScriptDocumentSummary
const state = (id: string, basis: Record<string, number>, stale = 0) => ({ id, adoptedVersion: 1, version: 1, workingChanges: false, basis,
  stale: Array.from({ length: stale }, () => ({ documentId: 'outline', title: 'Outline', fromVersion: 1, toVersion: 2 })) }) as ScriptRevisionDocumentState

test('a stage owns its deliverables and only its own step results', () => {
  const beats = { number: 3, docTypes: ['episode_beatsheet'] }
  expect(documentInStage(document('a', 'episode_beatsheet'), beats)).toBe(true)
  expect(documentInStage(document('b', 'step_result', { ownerStage: 3 }), beats)).toBe(true)
  expect(documentInStage(document('c', 'step_result', { ownerStage: 4 }), beats)).toBe(false)
  expect(documentInStage(document('d', 'episode_screenplay'), beats)).toBe(false)
})

test('dependents are the manuscripts written from a document; staleness is counted per stage', () => {
  const documents = [document('outline', 'outline_package'), document('ep1', 'episode_beatsheet'), document('ep2', 'episode_beatsheet'), document('sp1', 'episode_screenplay')]
  const states = [state('ep1', { outline: 1 }, 1), state('ep2', { outline: 1 }), state('sp1', { ep1: 1 }, 1)]
  expect(revisionDependents('outline', states, documents).map(item => item.id)).toEqual(['ep1', 'ep2'])
  expect(staleInStage(states, documents, { number: 3, docTypes: ['episode_beatsheet'] }).map(item => item.id)).toEqual(['ep1'])
})

test('lists read in episode order, then by title', () => {
  const episodes = [{ id: 'e1', number: 1 }, { id: 'e2', number: 2 }]
  const items = [document('b', 'x', { episodeId: 'e2' }), document('z', 'x', { episodeId: 'e1' }), document('a', 'x', { episodeId: 'e1' })]
  expect(items.sort(byEpisodeOrder(episodes)).map(item => item.id)).toEqual(['a', 'z', 'b'])
})

test('outlines are read for their stated total, not for episode references', async () => {
  const { statedEpisodeCount } = await import('./revision-presentation')
  expect(statedEpisodeCount('本剧共 50 集，节奏紧凑。第 3 集出现反转。')).toBe(50)
  expect(statedEpisodeCount('一部 80 集的竖屏剧')).toBe(80)
  expect(statedEpisodeCount('A 40-episode series about a reunion.')).toBe(40)
  expect(statedEpisodeCount('The story runs 24 episodes in total.')).toBe(24)
  expect(statedEpisodeCount('第 3 集：重逢。Episode 12 ends on a cliffhanger.')).toBeUndefined()
})

test('episode previews drop the label the row already shows', async () => {
  const { episodePreview } = await import('./revision-presentation')
  expect(episodePreview('## 第 3 集：雨夜重逢\n更多')).toBe('雨夜重逢')
  expect(episodePreview('\nEpisode 4 — The letter')).toBe('The letter')
})
