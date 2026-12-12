// 检查事实与流程动作分离；AI和创作建议永不触发自动修复。
import { type ScriptCheckResult,type ScriptValidationDecision } from '@mina/contracts/modules/screenwriting';

export const decideScriptValidation = (input: {
  results: ScriptCheckResult[]
}): ScriptValidationDecision => {
  const required = input.results.filter(result => result.origin === 'system' && result.effect === 'required' && (result.status === 'fail' || result.status === 'error'))
  return required.length
    ? { action: 'needs_edit', findingIds: required.map(result => result.checkId), reason: required.some(result => result.errorKind === 'dependency') ? 'dependency_changed' : 'required_validation' }
    : { action: 'ready', findingIds: [], reason: 'clean' }
}
