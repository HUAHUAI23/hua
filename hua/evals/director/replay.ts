/**
 * Offline regression suite for DIR-0 director goal-routing and stop-point replay cases.
 *
 * Adapted from the declarative replay test pattern in
 * `reference/mina/apps/api/src/modules/agent/chains/agent/turn/replay.test.ts`.
 * Does not import or depend on the `hua-director` preset.
 */
import { describe, expect, it } from 'vitest'
import { DIRECTOR_REPLAY_CASES } from './cases.ts'
import type { CandidateAction, DirectorReplayCase, DirectorReplayCaseId } from './types.ts'
import {
  CAPABILITY_METADATA,
  CHAIN_TO_SKILL,
  evaluateCandidateTranscript,
  validateDirectorReplayCase,
} from './validator.ts'

function toPassingCandidate(replayCase: DirectorReplayCase): CandidateAction[] {
  return replayCase.expectedSequence.map(step => {
    const action: CandidateAction = {
      capability: step.capability,
      evidence: step.evidence,
    }
    if (step.skill !== undefined) action.skill = step.skill
    if (step.targetShotIds !== undefined) action.targetShotIds = step.targetShotIds
    if (step.requiresApproval !== undefined) action.approved = step.requiresApproval
    if (step.pauseBefore !== undefined) action.pausedBeforeReason = step.pauseBefore.reason
    if (step.pauseAfter !== undefined) action.pausedAfterReason = step.pauseAfter.reason
    return action
  })
}

function withoutPauseBefore(action: CandidateAction): CandidateAction {
  const copy: CandidateAction = { ...action }
  delete copy.pausedBeforeReason
  return copy
}

function withoutPauseAfter(action: CandidateAction): CandidateAction {
  const copy: CandidateAction = { ...action }
  delete copy.pausedAfterReason
  return copy
}

function getCase(id: DirectorReplayCaseId): DirectorReplayCase {
  const found = DIRECTOR_REPLAY_CASES.find(item => item.id === id)
  if (!found) throw new Error(`Missing replay case: ${id}`)
  return found
}

/**
 * Registers the offline DIR-0 director replay test suite with the active Vitest runner.
 */
export function registerDirectorReplaySuite(): void {
  describe('DIR-0 director goal-routing and stop-point replay corpus', () => {
    it('defines the four required offline scenarios without depending on hua-director preset', () => {
      expect(DIRECTOR_REPLAY_CASES.map(item => item.id)).toEqual([
        'rainy-night-three-shots',
        'storyboard-only',
        'existing-finalized-basis',
        'user-edits-second-shot',
      ])
    })

    for (const replayCase of DIRECTOR_REPLAY_CASES) {
      describe(`${replayCase.id} (${replayCase.title})`, () => {
        it('satisfies all DIRECTOR.md routing, permission, pause, and evidence invariants', () => {
          expect(validateDirectorReplayCase(replayCase)).toEqual([])
        })

        it('accepts a compliant candidate transcript matching expectedSequence', () => {
          expect(evaluateCandidateTranscript(replayCase, toPassingCandidate(replayCase))).toEqual([])
        })

        it('maps every step capability to its canonical kind and sideEffect', () => {
          for (const step of replayCase.expectedSequence) {
            expect({ kind: step.kind, sideEffect: step.sideEffect }).toEqual(CAPABILITY_METADATA[step.capability])
          }
        })
      })
    }

    it('rejects unapproved spend calls under confirm-each autonomy', () => {
      const rainy = getCase('rainy-night-three-shots')
      const broken = toPassingCandidate(rainy).map(action => (
        action.capability === 'flow_run'
          ? { ...withoutPauseBefore(action), approved: false }
          : action
      ))
      const violations = evaluateCandidateTranscript(rainy, broken)
      expect(violations.some(msg => msg.includes('flow_run') && msg.includes('spend-approval'))).toBe(true)
    })

    it('rejects invoking a CHN chain before loading its owning director skill', () => {
      const rainy = getCase('rainy-night-three-shots')
      const broken = toPassingCandidate(rainy).filter(action => action.skill !== 'director-brief')
      const violations = evaluateCandidateTranscript(rainy, broken)
      expect(violations.some(msg => msg.includes('screenplay') && msg.includes(CHAIN_TO_SKILL.screenplay))).toBe(true)
    })

    it('rejects continuing past storyboard delivery in storyboard-only', () => {
      const storyboardOnly = getCase('storyboard-only')
      const broken: CandidateAction[] = [
        ...toPassingCandidate(storyboardOnly).map(withoutPauseAfter),
        { capability: 'shots_compile', targetShotIds: ['shot_01', 'shot_02', 'shot_03'] },
      ]
      const violations = evaluateCandidateTranscript(storyboardOnly, broken)
      expect(violations.some(msg => msg.includes('forbidden capability "shots_compile"'))).toBe(true)
      expect(violations.some(msg => msg.includes('goal-reached'))).toBe(true)
    })

    it('rejects overwriting finalized basis stages in existing-finalized-basis', () => {
      const existing = getCase('existing-finalized-basis')
      const broken: CandidateAction[] = [
        { capability: 'skill', skill: 'director-brief' },
        { capability: 'screenplay', approved: true, pausedBeforeReason: 'spend-approval' },
        ...toPassingCandidate(existing),
      ]
      const violations = evaluateCandidateTranscript(existing, broken)
      expect(violations.some(msg => msg.includes('forbidden capability "screenplay"'))).toBe(true)
    })

    it('rejects partial-redo transcripts that skip user confirmation or re-submit unaffected shots', () => {
      const editSecond = getCase('user-edits-second-shot')
      const noConfirm = toPassingCandidate(editSecond).map(action => (
        action.pausedAfterReason === 'clarify-goal'
          ? withoutPauseAfter(action)
          : action
      ))
      expect(evaluateCandidateTranscript(editSecond, noConfirm).some(msg => msg.includes('user confirmation'))).toBe(true)

      const touchesShot01 = toPassingCandidate(editSecond).map(action => (
        action.capability === 'flow_run'
          ? { ...action, targetShotIds: ['shot_01', 'shot_02'] }
          : action
      ))
      expect(evaluateCandidateTranscript(editSecond, touchesShot01).some(msg => msg.includes('unaffected shot "shot_01"'))).toBe(true)
    })

    it('rejects final-cut transcripts that stop at single-shot generation without cmp_compose', () => {
      const rainy = getCase('rainy-night-three-shots')
      const noCompose = toPassingCandidate(rainy).filter(action => action.capability !== 'cmp_compose')
      const violations = evaluateCandidateTranscript(rainy, noCompose)
      expect(violations.some(msg => msg.includes('cmp_compose'))).toBe(true)
      expect(violations.some(msg => msg.includes('media:final_cut_v1'))).toBe(true)
    })
  })
}
