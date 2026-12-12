import { describe,expect,test } from 'bun:test'
import { normalizeScriptStage, scriptWorkflowReadinessIssues, validateWorkflowStructure, type PlaybookStage } from '@mina/contracts/modules/screenwriting'

import { playbookIssueLabel, stepIssues } from './playbook-validation'

const stage = normalizeScriptStage({
  stage: 2, title: '大纲', locale: 'zh-Hans', instruction: '', source: 'override',
  deliverable: [{ docType: 'outline', id: 'sec_body', title: '大纲', placeholder: '' }],
  steps: [
    { no: 1, title: '分析', modules: [], mayActivate: ['X_a'], writes: [], checkpoint: 'required', context: { includeInitialInput: true, sources: [{ kind: 'stage_final', stage: 9 }] } },
    { no: 2, title: '整合', modules: [], mayActivate: [], writes: [], checkpoint: 'required' },
  ],
} satisfies PlaybookStage)

describe('playbook issues', () => {
  test('an incomplete method is still well formed: its issues hold back running, not saving', () => {
    expect(validateWorkflowStructure([stage])).toEqual([])
    const issues = scriptWorkflowReadinessIssues([stage], [{ key: 'X_a', activateWhen: [] }])
    expect(issues).toEqual(['context_source_missing:2:1:9', 'on_demand_condition_missing:2:1:X_a'])
    expect(stepIssues(issues, 2, 1)).toHaveLength(2)
    expect(stepIssues(issues, 2, 2)).toEqual([])
  })

  test('issues read as sentences that name the module', () => {
    expect(playbookIssueLabel('on_demand_condition_missing:2:1:X_a', 'zh-Hans', () => '换皮言情')).toContain('换皮言情')
    expect(playbookIssueLabel('on_demand_condition_missing:2:1:X_a', 'en', () => 'Reskin')).toContain('Reskin')
  })
})
