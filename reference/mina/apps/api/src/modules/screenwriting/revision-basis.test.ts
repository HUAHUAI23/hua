import { expect, test } from 'bun:test'
import { scriptBasisByTarget, staleReferences } from './revision-basis'

const doc = (id: string, input: { ownerStage?: number; episodeId?: string; docType?: string; version?: number; basisRefs?: Record<string, number> } = {}) =>
  ({ id, docType: input.docType ?? 'result', version: input.version ?? 1, ownerStage: input.ownerStage, episodeId: input.episodeId, basisRefs: input.basisRefs })

test('a stage result inherits the outside basis of the earlier steps it read, so upstream edits always reach it', () => {
  // Step one of stage 2 read the stage-1 synopsis; the final step read only step one.
  const documents = [doc('synopsis', { ownerStage: 1, version: 4 }), doc('plan', { ownerStage: 2, docType: 'step_result', version: 2, basisRefs: { synopsis: 4 } }),
    doc('outline', { ownerStage: 2 })]
  const basis = scriptBasisByTarget({ stage: { stage: 2, continuity: 0 }, episodeNumbers: new Map(), documents,
    targets: [{ documentId: 'outline' }], readSections: [{ documentId: 'plan' }], upstream: {} })
  expect(basis.outline).toEqual({ plan: 2, synopsis: 4 })
  // When the synopsis is amended, the outline reports it even though it never read the synopsis directly.
  const upstream = new Map([['synopsis', { version: 5, finalizedVersion: 5 }], ['plan', { version: 2 }]])
  const hashes = new Map([['synopsis:4', 'a'], ['synopsis:5', 'b'], ['plan:2', 'p']])
  expect(staleReferences(basis.outline, upstream, hashes)).toEqual([{ documentId: 'synopsis', fromVersion: 4, toVersion: 5 }])
})

test('an episode keeps its own episode and the episodes its stage continues from, not batch neighbours', () => {
  const episodeNumbers = new Map([['e1', 1], ['e2', 2], ['e3', 3], ['e4', 4]])
  const documents = [
    doc('outline-3', { ownerStage: 3, episodeId: 'e3' }), doc('outline-4', { ownerStage: 3, episodeId: 'e4' }),
    doc('script-1', { ownerStage: 4, episodeId: 'e1' }), doc('script-2', { ownerStage: 4, episodeId: 'e2' }),
    doc('script-3', { ownerStage: 4, episodeId: 'e3' }), doc('script-4', { ownerStage: 4, episodeId: 'e4' }), doc('bible', { ownerStage: 1 }),
  ]
  const readSections = ['outline-3', 'outline-4', 'script-1', 'script-2', 'bible'].map(documentId => ({ documentId }))
  const basis = scriptBasisByTarget({ stage: { stage: 4, continuity: 2 }, episodeNumbers, documents,
    targets: [{ documentId: 'script-3', episodeId: 'e3' }, { documentId: 'script-4', episodeId: 'e4' }], readSections, upstream: {} })
  expect(Object.keys(basis['script-3']!).sort()).toEqual(['bible', 'outline-3', 'script-1', 'script-2'])
  expect(Object.keys(basis['script-4']!).sort()).toEqual(['bible', 'outline-4', 'script-2'])
  const without = scriptBasisByTarget({ stage: { stage: 4, continuity: 0 }, episodeNumbers, documents,
    targets: [{ documentId: 'script-3', episodeId: 'e3' }], readSections, upstream: {} })
  expect(Object.keys(without['script-3']!).sort()).toEqual(['bible', 'outline-3'])
})

test('a batch neighbour being written beside an episode is never part of its basis', () => {
  // The step's input references list every target's current text; the empty neighbour slot was not read.
  const episodeNumbers = new Map([['e2', 2], ['e3', 3]])
  const documents = [doc('outline'), doc('beat-2', { ownerStage: 3, episodeId: 'e2' }), doc('beat-3', { ownerStage: 3, episodeId: 'e3' })]
  const basis = scriptBasisByTarget({ stage: { stage: 3, continuity: 3 }, episodeNumbers, documents,
    targets: [{ documentId: 'beat-2', episodeId: 'e2' }, { documentId: 'beat-3', episodeId: 'e3' }],
    readSections: [{ documentId: 'outline' }], upstream: { outline: 1, 'beat-2': 1, 'beat-3': 1 } })
  expect(basis['beat-3']).toEqual({ outline: 1 })
  expect(basis['beat-2']).toEqual({ outline: 1 })
})
