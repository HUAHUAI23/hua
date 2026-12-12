import { describe,expect,test } from 'bun:test'

import {
checkpointConfirmTarget,
confirmedCursorSelection,
configForStage,
maxUnlockedStage,
nextActionFor,
reopenEpisodeSelection,
reopenedCursorSelection,
scriptCanHandoff,
scriptDeliveryReady,
stageOutputDocuments,
scopedOpenDocument,
storyBibleInteraction,
} from './stage-config'

/** Stages as the overview reports them: capabilities, never roles. */
const summary = (stage: number, input: { title: string; docTypes: string[]; batchSize?: number }, status: 'idle' | 'stage_done' = 'idle') =>
  ({ stage, status, step: 1, steps: [{ no: 1, title: 'Step one' }], totalSteps: 6, ...input })
const workflow = [
  summary(1, { title: '梗概', docTypes: ['synopsis_package'] }),
  summary(3, { title: '分集细纲', docTypes: ['episode_beatsheet'], batchSize: 5 }),
  summary(4, { title: '分集正文', docTypes: ['episode_screenplay'], batchSize: 1 }),
]

describe('screenwriting workbench projections', () => {
  test('stage configs follow the overview: numbers identify stages and batch size marks episode advance', () => {
    const outline = configForStage('stage_3', workflow)
    expect([outline.number, outline.title, outline.batchSize, outline.docType]).toEqual([3, '分集细纲', 5, 'episode_beatsheet'])
    expect(configForStage(4, workflow).batchSize).toBe(1)
    expect(configForStage(1, workflow).batchSize).toBeUndefined()
    expect(configForStage('missing', workflow).number).toBe(1)
    expect(nextActionFor('awaiting_checkpoint')).toBe('confirm')
    expect(nextActionFor('blocked')).toBe('confirm')
  })

  test('the last checkpoint names the real next unit instead of finishing early', () => {
    // Every episodic stage moves one episode at a time, whatever its default auto-write count.
    expect(checkpointConfirmTarget({ cursorTo: 5, batchSize: 5, step: 6, totalEpisodes: 10, totalSteps: 6 })).toBe('next_episode')
    expect(checkpointConfirmTarget({ cursorTo: 5, batchSize: 1, step: 6, totalEpisodes: 10, totalSteps: 6 })).toBe('next_episode')
    expect(checkpointConfirmTarget({ cursorTo: 10, batchSize: 1, step: 6, totalEpisodes: 10, totalSteps: 6 })).toBe('stage')
    // A whole-work stage finishes at its last step, however many episodes the work has.
    expect(checkpointConfirmTarget({ step: 6, totalEpisodes: 10, totalSteps: 6 })).toBe('stage')
    expect(checkpointConfirmTarget({ step: 4, totalSteps: 6 })).toBe('next_step')
  })

  test('confirmed cursor transitions select the next episode', () => {
    expect(confirmedCursorSelection({ batchSize: 5, cursorFrom: 6, target: 'next_episode' })).toEqual({ episode: 6 })
    expect(confirmedCursorSelection({ batchSize: 1, cursorFrom: 2, target: 'next_episode' })).toEqual({ episode: 2 })
    expect(confirmedCursorSelection({ batchSize: 5, cursorFrom: 6, target: 'next_step' })).toBeUndefined()
  })

  test('stage reopen sends the viewed cursor only for episodic stages', () => {
    expect(reopenEpisodeSelection({}, 7)).toEqual({})
    expect(reopenEpisodeSelection({ batchSize: 5 }, 7)).toEqual({ episodeNumber: 7 })
    expect(reopenEpisodeSelection({ batchSize: 1 }, 7)).toEqual({ episodeNumber: 7 })
  })

  test('reopen completion replaces stale URL selection with the server cursor', () => {
    expect(reopenedCursorSelection({ batchSize: 5, cursorFrom: 6 })).toEqual({ episode: 6 })
    expect(reopenedCursorSelection({ batchSize: 1, cursorFrom: 1 })).toEqual({ episode: 1 })
    expect(reopenedCursorSelection({ cursorFrom: 1 })).toBeUndefined()
  })

  test('earlier stage progress never locks navigation', () => {
    expect(maxUnlockedStage(workflow)).toBe(4)
    expect(maxUnlockedStage(workflow.map(stage => ({ ...stage, status: 'stage_done' as const })))).toBe(4)
  })

  test('the delivery is the last stage: per episode when it is episodic, otherwise one document', () => {
    const episodes = [{ id: 'ep_1' }, { id: 'ep_2' }] as never[]
    const adopted = (id: string, docType: string, episodeId?: string) => ({ id, docType, version: 2, finalizedVersion: 2, ...(episodeId ? { episodeId } : {}) }) as never
    const scripts = [adopted('s1', 'episode_screenplay', 'ep_1'), adopted('s2', 'episode_screenplay', 'ep_2')]
    expect(scriptDeliveryReady({ stages: workflow, episodes, documents: scripts.slice(0, 1) })).toBe(false)
    expect(scriptDeliveryReady({ stages: workflow, episodes, documents: scripts })).toBe(true)
    expect(scriptCanHandoff({ stages: workflow, episodes, documents: scripts })).toBe(true)
    const adCopy = [summary(1, { title: '广告文案', docTypes: ['ad_copy'] })]
    expect(scriptDeliveryReady({ stages: adCopy, episodes: [], documents: [adopted('copy', 'ad_copy')] })).toBe(true)
    // A single document is exported, not imported into production.
    expect(scriptCanHandoff({ stages: adCopy, episodes: [], documents: [adopted('copy', 'ad_copy')] })).toBe(false)
  })

  test('shared story bible stays out of a stage output list', () => {
    const documents = [
      { docType: 'story_bible' as const, id: 'bible' },
      { docType: 'synopsis_package' as const, id: 'synopsis' },
      { docType: 'outline_package' as const, id: 'outline' },
    ]
    expect(stageOutputDocuments(configForStage(1, workflow), documents, []).map((item) => item.id))
      .toEqual(['synopsis'])
  })

  test('story bible entry follows its document while diagnostics follow episode materialization', () => {
    expect(storyBibleInteraction([], [])).toEqual({ showDiagnostics: false, showEntry: false })
    expect(storyBibleInteraction([{ hasContent: true, docType: 'story_bible' }], [])).toEqual({
      showDiagnostics: false,
      showEntry: true,
    })
    expect(storyBibleInteraction([{ hasContent: true, docType: 'story_bible' }], [])).toEqual({
      showDiagnostics: false,
      showEntry: true,
    })
    expect(storyBibleInteraction([{ hasContent: true, docType: 'story_bible' }], [{ id: 'ep_1' }])).toEqual({
      showDiagnostics: true,
      showEntry: true,
    })
  })

  test('episode documents outside the visible cursor stay out of the outputs list', () => {
    const documents = [
      { docType: 'episode_beatsheet' as const, episodeId: 'ep_6', id: 'beats_6' },
      { docType: 'episode_beatsheet' as const, episodeId: 'ep_20', id: 'beats_20' },
      { docType: 'episode_plan' as const, id: 'plan' },
    ]
    expect(stageOutputDocuments(configForStage(3, workflow), documents, ['ep_6']).map((item) => item.id))
      .toEqual(['beats_6'])
  })

  test('switching episodes drops a stale explicit card and follows the route episode', () => {
    const documents = [
      { docType: 'episode_beatsheet' as const, episodeId: 'ep_1', id: 'beats_1' },
      { docType: 'episode_beatsheet' as const, episodeId: 'ep_2', id: 'beats_2' },
      { docType: 'episode_plan' as const, id: 'plan' },
    ]
    expect(scopedOpenDocument({
      documents, explicitDocumentId: 'beats_1', primaryDocType: 'episode_beatsheet', selectedEpisodeId: 'ep_2',
    })?.id).toBe('beats_2')
    expect(scopedOpenDocument({
      documents, explicitDocumentId: 'plan', primaryDocType: 'episode_beatsheet', selectedEpisodeId: 'ep_2',
    })?.id).toBe('plan')
  })


})
test('custom stage numbers navigate by their own batch size', () => {
  const custom = [summary(42, { title: 'Shots', docTypes: ['shot_list'], batchSize: 3 })]
  expect(reopenEpisodeSelection(configForStage(42, custom), 7)).toEqual({ episodeNumber: 7 })
  expect(reopenedCursorSelection({ cursorFrom: 7, batchSize: 3 })).toEqual({ episode: 7 })
  expect(checkpointConfirmTarget({ batchSize: 1, step: 2, totalSteps: 2, cursorTo: 3, totalEpisodes: 4 })).toBe('next_episode')
})
