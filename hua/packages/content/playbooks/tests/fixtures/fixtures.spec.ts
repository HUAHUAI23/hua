import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import type { ProgressionFixtureSet, StalenessFixtureSet } from './schema.ts'
import {
  validateMethodDefinition,
  validateProgressionFixtureSet,
  validateStalenessFixtureSet,
} from './validate.ts'

const readJsonText = (filename: string): string =>
  readFileSync(fileURLToPath(new URL(`./${filename}`, import.meta.url)), 'utf8')

const progressionFixtures = JSON.parse(readJsonText('progression.fixtures.json')) as ProgressionFixtureSet
const stalenessFixtures = JSON.parse(readJsonText('staleness.fixtures.json')) as StalenessFixtureSet

describe('PLY-0 progression fixtures', () => {
  it('loads independently and passes full reference-integrity validation', () => {
    expect(progressionFixtures.schemaVersion).toBe(1)
    expect(progressionFixtures.cases.length).toBeGreaterThanOrEqual(6)
    expect(validateProgressionFixtureSet(progressionFixtures)).toEqual([])
  })

  it('covers first/tail batch, same-episode wait, and continuity 0 and 5', () => {
    const allTags = new Set(progressionFixtures.cases.flatMap(item => item.tags))
    for (const required of ['first-batch', 'tail-batch', 'same-episode-wait', 'continuity-0', 'continuity-5']) {
      expect(allTags.has(required)).toBe(true)
    }

    const tailCase = progressionFixtures.cases.find(item => item.id === 'tail-batch-truncated')
    expect(tailCase?.expectedBatches).toEqual([
      { index: 1, from: 1, to: 5 },
      { index: 2, from: 6, to: 7 },
    ])

    const cont5Case = progressionFixtures.cases.find(item => item.id === 'continuity-five-window-and-gap-block')
    const ep7Obs = cont5Case?.observations.find(obs => obs.label === 'ep7-continuity-window-is-exact-episodes-2-to-6')
    expect(ep7Obs?.expectedContinuityEpisodes).toEqual([2, 3, 4, 5, 6])

    const gapObs = cont5Case?.observations.find(obs => obs.label === 'ep7-blocked-when-ep5-only-has-unapproved-pending-candidate')
    expect(gapObs?.expectedWaiting?.[0]?.kind).toBe('continuity_gap')
    expect(gapObs?.expectedWaiting?.[0]?.requiredPosition.episode).toBe(5)
  })

  it('validates method-publish acceptance and rejection fixtures', () => {
    const validCases = progressionFixtures.methodValidationCases.filter(item => item.expectedValid)
    const invalidCases = progressionFixtures.methodValidationCases.filter(item => !item.expectedValid)
    expect(validCases.length).toBeGreaterThanOrEqual(1)
    expect(invalidCases.length).toBeGreaterThanOrEqual(3)

    for (const item of validCases) {
      expect(validateMethodDefinition(item.method, item.id)).toEqual([])
    }
    for (const item of invalidCases) {
      expect(item.expectedErrorCode).toBe('HUA_PLY_INVALID_METHOD')
      expect(validateMethodDefinition(item.method, item.id).length).toBeGreaterThan(0)
    }
  })

  it('rejects corrupted progression fixture references', () => {
    const broken: ProgressionFixtureSet = {
      ...progressionFixtures,
      cases: [
        {
          ...progressionFixtures.cases[0]!,
          observations: [
            {
              ...progressionFixtures.cases[0]!.observations[0]!,
              expectedNextPosition: { stageId: 'missing-stage', stepId: 'draft', episode: 99 },
            },
          ],
        },
      ],
    }
    const issues = validateProgressionFixtureSet(broken)
    expect(issues.some(issue => issue.message.includes('missing-stage/draft'))).toBe(true)
  })
})

describe('PLY-0 staleness and revision-basis fixtures', () => {
  it('loads independently and passes full reference-integrity validation', () => {
    expect(stalenessFixtures.schemaVersion).toBe(1)
    expect(stalenessFixtures.cases.length).toBeGreaterThanOrEqual(5)
    expect(validateStalenessFixtureSet(stalenessFixtures)).toEqual([])
  })

  it('covers the PLY §3.2 three-episode revision example end to end', () => {
    const threeEp = stalenessFixtures.cases.find(item => item.id === 'three-episode-outline-amend-and-ep2-redo')
    expect(threeEp).toBeDefined()
    expect(threeEp!.phases).toHaveLength(2)

    const phase1 = threeEp!.phases[0]!
    const p1Ep1 = phase1.expectedTargets.find(t => t.position.episode === 1)!
    const p1Ep2 = phase1.expectedTargets.find(t => t.position.episode === 2)!
    const p1Ep3 = phase1.expectedTargets.find(t => t.position.episode === 3)!

    expect(p1Ep1).toMatchObject({ stale: false, handoffAllowed: true, versionPaths: [] })
    expect(p1Ep2).toMatchObject({
      stale: true,
      handoffAllowed: false,
      earliestRedoPosition: { stageId: 'screenplay', stepId: 'final', episode: 2 },
    })
    expect(p1Ep2.versionPaths[0]?.[0]).toMatchObject({
      documentId: 'doc-outline-2',
      expectedVersion: 1,
      currentVersion: 2,
      reason: 'version_changed',
    })
    expect(p1Ep3).toMatchObject({
      stale: true,
      handoffAllowed: false,
      earliestRedoPosition: { stageId: 'screenplay', stepId: 'final', episode: 2 },
    })
    expect(p1Ep3.versionPaths[0]?.map(hop => hop.documentId)).toEqual(['doc-script-2', 'doc-outline-2'])

    const phase2 = threeEp!.phases[1]!
    const p2Ep1 = phase2.expectedTargets.find(t => t.position.episode === 1)!
    const p2Ep2 = phase2.expectedTargets.find(t => t.position.episode === 2)!
    const p2Ep3 = phase2.expectedTargets.find(t => t.position.episode === 3)!

    expect(p2Ep1).toMatchObject({ stale: false, handoffAllowed: true })
    expect(p2Ep2).toMatchObject({ adoptedVersion: 4, stale: false, handoffAllowed: true })
    expect(p2Ep3).toMatchObject({
      stale: true,
      handoffAllowed: false,
      earliestRedoPosition: { stageId: 'screenplay', stepId: 'final', episode: 3 },
    })
    expect(p2Ep3.versionPaths[0]?.[0]).toMatchObject({
      documentId: 'doc-script-2',
      expectedVersion: 3,
      currentVersion: 4,
      reason: 'version_changed',
    })
    expect(phase2.preservedHistoryChecks?.[0]?.checkpointId).toBe('cp-s2-3')
  })

  it('covers unrelated-episode isolation, continuity 0 and 5, and handoff guards', () => {
    const allTags = new Set(stalenessFixtures.cases.flatMap(item => item.tags))
    for (const required of [
      'three-episode-example',
      'unrelated-episode-fresh',
      'continuity-0',
      'continuity-5',
      'cross-stage-staleness',
      'unconfirmed-draft',
      'missing-document',
      'cycle-detected',
      'diamond-dedup',
    ]) {
      expect(allTags.has(required)).toBe(true)
    }
  })

  it('rejects dangling document or checkpoint references in staleness fixtures', () => {
    const baseCase = stalenessFixtures.cases[0]!
    const basePhase = baseCase.phases[0]!
    const broken: StalenessFixtureSet = {
      ...stalenessFixtures,
      cases: [
        {
          ...baseCase,
          phases: [
            {
              ...basePhase,
              checkpoints: [
                {
                  ...basePhase.checkpoints[0]!,
                  parentId: 'cp-nonexistent',
                  documentId: 'doc-nonexistent',
                },
              ],
            },
          ],
        },
      ],
    }
    const issues = validateStalenessFixtureSet(broken)
    expect(issues.some(issue => issue.message.includes('doc-nonexistent'))).toBe(true)
    expect(issues.some(issue => issue.message.includes('cp-nonexistent'))).toBe(true)
  })

  it('rejects broken input refs, cross-position or non-earlier parentId, and mismatched versionPaths or directBasis', () => {
    const threeEp = stalenessFixtures.cases[0]!
    const withPhase0 = (
      baseCase: StalenessFixtureSet['cases'][number],
      patch: Partial<StalenessFixtureSet['cases'][number]['phases'][number]>,
    ): StalenessFixtureSet => ({
      ...stalenessFixtures,
      cases: [
        {
          ...baseCase,
          phases: [{ ...baseCase.phases[0]!, ...patch }, ...baseCase.phases.slice(1)],
        },
      ],
    })

    const basePhase = threeEp.phases[0]!
    const s2 = basePhase.checkpoints.find(cp => cp.id === 'cp-s2-3')!

    const ghostDocSet = withPhase0(threeEp, {
      checkpoints: basePhase.checkpoints.map(cp =>
        cp.id === 'cp-s2-3'
          ? { ...cp, inputs: [{ ...s2.inputs[0]!, documentId: 'doc-ghost' }, ...cp.inputs.slice(1)] }
          : cp,
      ),
    })
    expect(validateStalenessFixtureSet(ghostDocSet).some(i => i.message.includes('doc-ghost'))).toBe(true)

    const badSeqSet = withPhase0(threeEp, {
      checkpoints: basePhase.checkpoints.map(cp =>
        cp.id === 'cp-s2-3'
          ? { ...cp, inputs: [{ ...s2.inputs[0]!, sourceSeq: 999 }, ...cp.inputs.slice(1)] }
          : cp,
      ),
    })
    expect(validateStalenessFixtureSet(badSeqSet).some(i => i.message.includes('999'))).toBe(true)

    const crossPosParentSet = withPhase0(threeEp, {
      checkpoints: basePhase.checkpoints.map(cp =>
        cp.id === 'cp-o2-2' ? { ...cp, parentId: 'cp-o1-1' } : cp,
      ),
    })
    expect(validateStalenessFixtureSet(crossPosParentSet).some(i => i.message.includes('different position'))).toBe(true)

    const nonEarlierParentSet = withPhase0(threeEp, {
      checkpoints: basePhase.checkpoints.map(cp =>
        cp.id === 'cp-o2-1' ? { ...cp, parentId: 'cp-o2-2' } : cp,
      ),
    })
    expect(validateStalenessFixtureSet(nonEarlierParentSet).some(i => i.message.includes('must precede'))).toBe(true)

    const badExpectedVerSet = withPhase0(threeEp, {
      expectedTargets: basePhase.expectedTargets.map(target =>
        target.position.episode === 2
          ? {
              ...target,
              versionPaths: [[{ ...target.versionPaths[0]![0]!, expectedVersion: 999 }]],
            }
          : target,
      ),
    })
    expect(validateStalenessFixtureSet(badExpectedVerSet).some(i => i.message.includes('expectedVersion=999'))).toBe(true)

    const isolatedCase = stalenessFixtures.cases.find(item => item.id === 'unrelated-episode-isolation-and-continuity-zero')!
    const badBasisSet = withPhase0(isolatedCase, {
      expectedTargets: isolatedCase.phases[0]!.expectedTargets.map(target =>
        target.position.episode === 1
          ? { ...target, directBasisDocumentIds: ['doc-outline-2'] }
          : target,
      ),
    })
    expect(validateStalenessFixtureSet(badBasisSet).some(i => i.message.includes('directBasisDocumentIds'))).toBe(true)
  })
})
