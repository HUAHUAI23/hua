import { describe,expect,test } from 'bun:test'

import { resolveScriptPlaybook } from '../capability/playbook-resolution'
import {
assertScriptStepRunnable,
confirmScriptCheckpoint,
finishScriptStep,
markScriptStageNeedsRebase,
reopenScriptStage,
reviseScriptCheckpoint,
ScriptStageMachineError,
startScriptStage,
submitScriptStageGate,
} from './stage-machine'

const playbook = resolveScriptPlaybook('zh-Hans')
const stage = (number: 1 | 2 | 3 | 4) => {
  const found = playbook.stages.find((item) => item.stage === number)
  if (!found) throw new Error(`Missing stage ${number}`)
  return found
}

const approveCurrentStep = (state: ReturnType<typeof startScriptStage>, definition: ReturnType<typeof stage>) =>
  confirmScriptCheckpoint(finishScriptStep({
    checkpoint: 'required',
    pendingStepRunId: `run-${state.cursorFrom ?? 0}-${state.step}`,
    state,
    violations: [],
  }), definition)

describe('screenwriting stage machine', () => {
  test('S3 cannot run before its hard episode-count gate is answered', () => {
    const waiting = startScriptStage({ stage: stage(3), upstreamReady: true })
    expect(waiting.status).toBe('awaiting_gate')
    expect(() => assertScriptStepRunnable(waiting)).toThrow(ScriptStageMachineError)
    const running = submitScriptStageGate({
      stage: stage(3),
      state: waiting,
      totalEpisodes: 40,
    })
    // Episodes are written one at a time whatever the method's batch size (docs/design/script-episode-serial §2).
    expect(running).toMatchObject({ cursorFrom: 1, cursorTo: 1, status: 'running', step: 1 })
    const partial = submitScriptStageGate({ stage: stage(3), state: waiting, totalEpisodes: 41 })
    expect(partial).toMatchObject({ totalEpisodes: 41, cursorFrom: 1, cursorTo: 1 })
    // A legacy five-episode cursor moves on to a single episode once it is done.
    let tail = { ...partial, cursorFrom: 36, cursorTo: 40, step: 6 }
    tail = approveCurrentStep(tail, stage(3)) as typeof tail
    expect(tail).toMatchObject({ cursorFrom: 41, cursorTo: 41, step: 1 })
  })

  test('S3 runs one episode through six checkpoints at a time for 40 episodes', () => {
    let state = submitScriptStageGate({
      stage: stage(3),
      state: startScriptStage({ stage: stage(3), upstreamReady: true }),
      totalEpisodes: 40,
    })
    const checkpoints: Array<[number, number]> = []
    while (state.status !== 'stage_done') {
      checkpoints.push([state.cursorFrom ?? 0, state.step])
      state = approveCurrentStep(state, stage(3))
    }
    expect(checkpoints).toHaveLength(240)
    expect(checkpoints.filter(([, step]) => step === 1).map(([cursor]) => cursor))
      .toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
    expect(checkpoints.filter(([cursor]) => cursor === 36).map(([, step]) => step))
      .toEqual([1, 2, 3, 4, 5, 6])
  })

  test('S4 runs one episode through six checkpoints before moving to the next', () => {
    let state = startScriptStage({ stage: stage(4), totalEpisodes: 40, upstreamReady: true })
    const checkpoints: Array<[number, number]> = []
    while (state.status !== 'stage_done') {
      checkpoints.push([state.cursorFrom ?? 0, state.step])
      state = approveCurrentStep(state, stage(4))
    }
    expect(checkpoints).toHaveLength(240)
    expect(checkpoints.slice(0, 7)).toEqual([[1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [2, 1]])
    expect(checkpoints.at(-1)).toEqual([40, 6])
  })

  test('a failed delivery waits for an explicit edit without automatic creative retries', () => {
    const state = finishScriptStep({ checkpoint: 'required', pendingStepRunId: 'draft', violations: [],
      decision: { action: 'needs_edit', reason: 'required_validation', findingIds: ['missing-document'] },
      state: startScriptStage({ stage: stage(1), upstreamReady: true }) })
    expect(state).toMatchObject({ attempt: 0, status: 'awaiting_checkpoint', pauseReason: 'required_validation' })
    expect(reviseScriptCheckpoint(state, '补充交付')).toMatchObject({ attempt: 0, status: 'running', pendingStepRunId: 'draft' })
  })

  test('allows a resolved blocked checkpoint to be explicitly confirmed', () => {
    const waiting = finishScriptStep({
      checkpoint: 'required',
      pendingStepRunId: 'legacy-run',
      state: startScriptStage({ stage: stage(1), upstreamReady: true }),
      violations: [],
    })
    const advanced = confirmScriptCheckpoint({ ...waiting, status: 'blocked' }, stage(1))
    expect(advanced).toMatchObject({ pendingStepRunId: undefined, status: 'running', step: 2 })
  })

  test('an overridden final S4 checkpoint advances to the next episode', () => {
    const advanced = confirmScriptCheckpoint({
      attempt: 2,
      cursorFrom: 1,
      cursorTo: 1,
      pendingStepRunId: 'final-candidate',
      stage: 4,
      status: 'awaiting_checkpoint',
      step: 6,
      totalEpisodes: 2,
      violations: [],
    }, stage(4))

    expect(advanced).toMatchObject({
      attempt: 0,
      cursorFrom: 2,
      cursorTo: 2,
      pendingStepRunId: undefined,
      status: 'running',
      step: 1,
    })
  })

  test('upstream refinalization preserves downstream work behind needs_rebase and explicit reopen', () => {
    let state = startScriptStage({ stage: stage(4), totalEpisodes: 2, upstreamReady: true })
    for (let count = 0; count < 12; count += 1) state = approveCurrentStep(state, stage(4))
    expect(state.status).toBe('stage_done')
    state = markScriptStageNeedsRebase(state)
    expect(state.status).toBe('needs_rebase')
    state = reopenScriptStage({ state, toStep: 3, toVersion: 7, userNotes: 'Rebase against revised beatsheet.' })
    expect(state).toMatchObject({ reopenedFromVersion: 7, status: 'running', step: 3 })
  })

  test('execution-only reopen does not claim a historical document version', () => {
    const state = reopenScriptStage({
      state: {
        attempt: 0,
        reopenedFromVersion: 7,
        stage: 3,
        status: 'needs_rebase',
        step: 6,
        totalEpisodes: 20,
        violations: [],
      },
      toStep: 1,
    })

    expect(state).toMatchObject({ status: 'running', step: 1 })
    expect(state.reopenedFromVersion).toBeUndefined()
  })
})
