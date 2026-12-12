import { expect,test } from 'bun:test'
import type { ScriptLlmTraceCall,ScriptRunEvent,ScriptStepRun } from '@mina/contracts/modules/screenwriting'

import { collectScriptStepAttempts,filterScriptRunEvents,scriptWorkProcessCopyText,scriptCastPhaseLabel } from './ScriptWorkProcess'

const run: ScriptStepRun = {
  detailsVisible: true,
  accountId: 'account_1',
  attempt: 0,
  cursorFrom: 0,
  cursorTo: 0,
  id: 'script_step_run_1',
  moduleFingerprints: { M01: 'sha' },
  moduleKeys: ['M01'],
  stage: 1,
  stageRunId: 'script_stage_run_1',
  startedAt: '2026-09-03T13:00:00.000Z',
  status: 'succeeded',
  step: 1,
  violations: [],
}

test('restricted character progress ends with an explicit completed, failed or obsolete label', () => {
  for (const zh of [true, false]) {
    const started = scriptCastPhaseLabel('cast_started', zh)
    for (const phase of ['cast_completed', 'cast_failed', 'cast_obsolete']) {
      expect(scriptCastPhaseLabel(phase, zh)).not.toBeUndefined()
      expect(scriptCastPhaseLabel(phase, zh)).not.toBe(started)
    }
    expect(scriptCastPhaseLabel(undefined, zh)).toBeUndefined()
  }
  expect(scriptCastPhaseLabel('cast_failed', true)).toContain('稿件已保留')
  expect(scriptCastPhaseLabel('cast_completed', true)).toBe('人物整理已完成')
})

const events: ScriptRunEvent[] = [
  {
    createdAt: '2026-09-03T13:00:01.000Z',
    id: 'script_event_2',
    payload: { stepRunId: 'script_step_run_2' },
    scriptId: 'script_1',
    sequence: 2,
    type: 'step.started',
  },
  {
    createdAt: '2026-09-03T13:00:00.000Z',
    id: 'script_event_1',
    payload: { stepRunId: run.id },
    scriptId: 'script_1',
    sequence: 1,
    type: 'step.started',
  },
]

test('keeps only ordered events for one durable step run', () => {
  expect(filterScriptRunEvents(events, run.id).map((event) => event.id)).toEqual(['script_event_1'])
})

test('groups only the contiguous automatic-repair attempts for one request', () => {
  const repair = {
    ...run,
    attempt: 1,
    id: 'script_step_run_repair',
    startedAt: '2026-09-03T13:00:02.000Z',
  }
  expect(collectScriptStepAttempts([repair, run], repair).map((item) => item.id))
    .toEqual([run.id, repair.id])
  expect(collectScriptStepAttempts([run], run)).toEqual([run])
})

test('copies the persisted prompts, response and runtime events as one debug record', () => {
  const call: ScriptLlmTraceCall = {
    attempt: 1,
    credentialSource: 'system',
    durationMs: 900,
    finishedAt: '2026-09-03T13:00:01.000Z',
    id: 'script_llm_call_1',
    modelTier: 'fast',
    providerName: 'test',
    purpose: 'step',
    requestMessages: [{ content: 'volatile prompt', role: 'user' }],
    requestSystem: 'stable system prompt',
    responseText: '{"report":{}}',
    startedAt: '2026-09-03T13:00:00.000Z',
    stepRunId: run.id,
  }
  const copied = JSON.parse(scriptWorkProcessCopyText({
    calls: [call],
    events: filterScriptRunEvents(events, run.id),
    runs: [run],
    scriptId: 'script_1',
  }))
  expect(copied.type).toBe('mina.script_workbench.work_log')
  expect(copied.version).toBe(1)
  expect(copied.llmCalls[0].requestSystem).toBe('stable system prompt')
  expect(copied.llmCalls[0].responseText).toBe('{"report":{}}')
  expect(copied.events[0].id).toBe('script_event_1')
})


test('restricted copying ignores all supplied details and includes only display titles', () => {
  const titles = ['创作梗概 · 开始', '创作梗概 · 生成完成']
  expect(scriptWorkProcessCopyText({ calls: [], events: [{ ...events[0]!, payload: { stepTitle: '创作梗概', secret: 'SYSTEM SECRET' } }],
    runs: [{ ...run, detailsVisible: false, errorMessage: 'SYSTEM SECRET' }], scriptId: 'script_1', titles })).toBe(titles.join('\n'))
})
