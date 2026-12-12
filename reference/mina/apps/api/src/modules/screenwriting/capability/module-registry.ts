import type {
PlaybookStage,
PlaybookStep,
ScriptPlaybookModule,
} from '@mina/contracts/modules/screenwriting'

import type { ResolvedScriptPlaybook } from './playbook-resolution'

export interface ResolvedStepModules {
  manifests: ScriptPlaybookModule[]
  stage: PlaybookStage
  step: PlaybookStep
}
export class ScriptModuleRegistry {
  resolveStep(playbook: ResolvedScriptPlaybook, stageNo: number, stepNo: number): ResolvedStepModules {
    const stage = playbook.stages.find((item) => item.stage === stageNo)
    if (!stage) throw new Error(`SCRIPT_STAGE_UNKNOWN:${stageNo}`)
    const step = stage.steps.find((item) => item.no === stepNo)
    if (!step) throw new Error(`SCRIPT_STEP_UNKNOWN:${stageNo}:${stepNo}`)
    const byKey = new Map(playbook.modules.map((module) => [module.key, module]))
    const manifests = step.modules.map((key) => {
      const module = byKey.get(key)
      if (!module) throw new Error(`SCRIPT_MODULE_UNKNOWN:${key}`)
      return module
    }).sort((left, right) => left.key.localeCompare(right.key))
    return { manifests, stage, step }
  }

  activateDynamic(
    playbook: ResolvedScriptPlaybook,
    step: PlaybookStep,
    requestedKeys: string[],
  ): ScriptPlaybookModule[] {
    const allowed = new Set(step.mayActivate)
    const requested = new Set(requestedKeys.filter((key) => allowed.has(key)))
    return playbook.modules
      .filter((module) => requested.has(module.key))
      .sort((left, right) => left.key.localeCompare(right.key))
  }
}
