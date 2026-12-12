import { describe,expect,test } from 'bun:test'
import type { ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'
import { bindMessages } from '../../../lib/i18n-messages'

import { scriptDocumentName } from './document-presentation'
import {
canSendRevision,
isCheckpointConfirmation,
primaryActionFor,
rebaseBlockingStage,
shouldShowStageOutputs,
stepRailItems,
systemMessageText,
} from './session-presentation'

const m = bindMessages('en')

describe('session presentation', () => {
  test('system records render from their code, not the server sentence', () => {
    expect(systemMessageText(m, { code: 'SCRIPT_STAGE_STARTED', text: '阶段 2 已开始。' }))
      .toBe('Stage 2 started.')
    expect(systemMessageText(m, { code: 'SCRIPT_STEP_INTERRUPTED', text: '上一步中断。' }))
      .toBe('The previous step was interrupted and can be run again.')
  })

  test('an unknown code still shows the server sentence rather than the code', () => {
    expect(systemMessageText(m, { code: 'SCRIPT_FUTURE_CODE', text: 'Something happened.' }))
      .toBe('Something happened.')
  })

  test('the rail names each checkpoint and marks the one in hand', () => {
    const items = stepRailItems({
      status: 'awaiting_checkpoint',
      step: 2,
      steps: [
        { no: 1, title: 'Idea audit' },
        { no: 2, title: 'Archetype' },
        { no: 3, title: 'Protagonist' },
      ],
    }, 5, m)
    expect(items.map((item) => item.state)).toEqual(['done', 'current', 'pending'])
    expect(items[1]?.title).toBe('Archetype')
  })

  test('a completed stage marks every checkpoint done', () => {
    const items = stepRailItems({
      status: 'stage_done',
      step: 3,
      steps: [{ no: 1, title: 'One' }, { no: 2, title: 'Two' }, { no: 3, title: 'Three' }],
    }, 5, m)
    expect(items.every((item) => item.state === 'done')).toBe(true)
  })

  test('earlier episodes remain fully readable while a later episode executes step one', () => {
    const summary = { status: 'running' as const, step: 1, steps: [1, 2, 3, 4, 5, 6].map(no => ({ no, title: `Step ${no}`,
      outputDocumentIds: [`ep1-step${no}`, `ep3-step${no}`] })) }
    const documents = summary.steps.flatMap(step => [1, 3].map(ep => ({ id: `ep${ep}-step${step.no}`, episodeId: `ep${ep}`,
      hasContent: ep === 1, excerpt: ep === 1 ? `Saved step ${step.no}` : '' } as ScriptDocumentSummary)))
    const earlier = stepRailItems(summary, 6, m, { documents, episodeId: 'ep1', inExecutionCursor: false })
    expect(earlier.map(item => item.state)).toEqual(Array(6).fill('done'))
    expect(earlier.every(item => item.readable)).toBe(true)
    const current = stepRailItems(summary, 6, m, { documents, episodeId: 'ep3', inExecutionCursor: true })
    expect(current.map(item => item.readable)).toEqual([true, false, false, false, false, false])
    const invalidated = stepRailItems({ ...summary, status: 'needs_rebase' }, 6, m, { documents, episodeId: 'ep1', inExecutionCursor: true })
    expect(invalidated.every(item => item.readable)).toBe(true)
    expect(invalidated.every(item => item.state === 'pending')).toBe(true)
  })

  test('invalidated downstream steps are pending even when the saved cursor was the final step', () => {
    const items = stepRailItems({ status: 'needs_rebase', step: 3,
      steps: [{ no: 1, title: 'One' }, { no: 2, title: 'Two' }, { no: 3, title: 'Three' }],
    }, 3, m)
    expect(items.map(item => item.state)).toEqual(['pending', 'pending', 'pending'])
  })

  test('rebase readiness follows workflow order and ignores skipped preparation stages', () => {
    const stage = (number: number, status: 'idle' | 'running' | 'stage_done' | 'needs_rebase') => ({ stage: number, title: `Stage ${number}`, status, step: 1, totalSteps: 1, steps: [{ no: 1, title: 'Draft' }] })
    const stages = [stage(87, 'idle'), stage(9, 'running'), stage(3, 'needs_rebase'), stage(4, 'needs_rebase')]
    expect(rebaseBlockingStage(stages, 3)?.stage).toBe(9)
    stages[1]!.status = 'stage_done'
    expect(rebaseBlockingStage(stages, 3)).toBeUndefined()
    expect(rebaseBlockingStage(stages, 4)?.stage).toBe(3)
    expect(rebaseBlockingStage(stages, 9)).toBeUndefined()
  })

  test('every status resolves to exactly one forward action', () => {
    expect(primaryActionFor('idle')).toBe('start')
    expect(primaryActionFor('awaiting_gate')).toBe('gate')
    expect(primaryActionFor('running')).toBe('run')
    expect(primaryActionFor('awaiting_checkpoint')).toBe('confirm')
    expect(primaryActionFor('blocked')).toBe('confirm')
    expect(primaryActionFor('stage_done')).toBe('reopen')
  })

  test('a note needs a step to attach to', () => {
    expect(canSendRevision('idle')).toBe(false)
    expect(canSendRevision('awaiting_gate')).toBe(false)
    expect(canSendRevision('running')).toBe(true)
    expect(canSendRevision('awaiting_checkpoint')).toBe(true)
  })

  test('stage outputs replace the document panel instead of floating beside it', () => {
    expect(shouldShowStageOutputs({ hasDocument: true, panelClosed: false })).toBe(false)
    expect(shouldShowStageOutputs({ hasDocument: true, panelClosed: true })).toBe(true)
    expect(shouldShowStageOutputs({ hasDocument: false, panelClosed: false })).toBe(true)
  })

  test('unambiguous checkpoint confirmation bypasses another AI revision', () => {
    expect(isCheckpointConfirmation('确认')).toBe(true)
    expect(isCheckpointConfirmation('确认并继续。')).toBe(true)
    expect(isCheckpointConfirmation('以当前 M01/M02 设定及粗胚梗概为基线，进入第 2 步')).toBe(true)
    expect(isCheckpointConfirmation('Use this draft as the baseline and proceed to the next step.')).toBe(true)
  })

  test('actual checkpoint feedback stays on the AI revision path', () => {
    expect(isCheckpointConfirmation('不要进入下一步，先把主角动机改清楚')).toBe(false)
    expect(isCheckpointConfirmation('方案 A 可以，但把失败代价改成失去客户')).toBe(false)
  })

  test('documents are named from their type, never from the stored machine title', () => {
    expect(scriptDocumentName(m, 'synopsis_package')).toBe('Synopsis package')
    expect(scriptDocumentName(m, 'episode_screenplay', 7)).toBe('Episode 7 screenplay')
  })
})

test('an automatically adopted step reads in the reader’s language from its code and params', () => {
  const body = { code: 'SCRIPT_STEP_AUTO_ADOPTED', text: 'Step 2, “Archetype”, was adopted automatically.', params: { step: 2, title: '原型' } }
  expect(systemMessageText(bindMessages('zh-Hans'), body)).toBe('第 2 步「原型」已自动采用。')
  expect(systemMessageText(bindMessages('en'), body)).toBe('Step 2, “原型”, was adopted automatically.')
})
