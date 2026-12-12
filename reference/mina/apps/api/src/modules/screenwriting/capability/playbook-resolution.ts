import type { PromptSource } from '@mina/contracts/modules/market'
import { createHash } from 'node:crypto'

import type {
PlaybookStage,
ScriptPlaybookModule,
} from '@mina/contracts/modules/screenwriting'
import type { MinaLocale } from '@mina/i18n'
import { normalizeScriptStage, scriptStageDocumentSlots, scriptStepIdentity, scriptWorkflowReadinessIssues, validateWorkflowStructure } from '@mina/contracts/modules/screenwriting'

import { defaultMethodStages } from '../method-pack/free-creation'
import { freeCreationModules, isBuiltinScriptModuleKey } from '../method-pack/free-creation-modules'

export interface ResolvedScriptPlaybook {
  playbookId?: string | undefined
  promptSource?: PromptSource | undefined
  schemaVersion: 4
  fingerprint: string
  locale: MinaLocale
  modules: ScriptPlaybookModule[]
  stages: PlaybookStage[]
}

export interface ScriptPlaybookOverrides {
  includeBuiltins?: boolean
  stageOrder?: number[] | undefined
  modules?: ScriptPlaybookModule[]
  stages?: PlaybookStage[]
}

const fingerprint = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

export const resolveScriptPlaybook = (
  locale: MinaLocale,
  overrides: ScriptPlaybookOverrides = {},
): ResolvedScriptPlaybook => {
  const stageOverrides = new Map(overrides.stages?.map((stage) => [stage.stage, stage]) ?? [])
  const moduleOverrides = new Map(overrides.modules?.map((module) => [module.key, module]) ?? [])
  const defaults = overrides.includeBuiltins === false ? [] : defaultMethodStages(locale)
  const order = overrides.stageOrder ?? defaults.map(stage => stage.stage)
  const stages = order.map(id => {
    const stage = stageOverrides.get(id) ?? defaults.find(item => item.stage === id)
    if (!stage) throw new Error(`Unknown workflow stage: ${id}`)
    return normalizeScriptStage({ ...stage, locale, source: stageOverrides.has(id) ? 'override' as const : 'builtin' as const })
  })
  const modules = (overrides.includeBuiltins === false ? [] : freeCreationModules(locale))
    .map((module) => {
      const override = moduleOverrides.get(module.key)
      moduleOverrides.delete(module.key)
      return override ? { ...override, locale, source: 'override' as const } : module
    })
    .concat([...moduleOverrides.values()].map((module) => ({ ...module, locale, source: isBuiltinScriptModuleKey(module.key) ? 'override' as const : 'custom' as const })))
    .filter((module) => module.isEnabled)
    .map((module) => ({ ...module, fingerprint: fingerprint(module) }))
    .sort((left, right) => left.key.localeCompare(right.key))
  const resolved = { locale, modules, stages, schemaVersion: 4 as const }
  return { ...resolved, fingerprint: fingerprint(resolved) }
}

/**
 * The structure a stored method must keep. Incomplete but well-formed
 * choices (a stale reference, an on-demand module without conditions) are
 * readiness issues: they hold the run back, never the save.
 */
export const validateResolvedPlaybook = (
  playbook: Pick<ResolvedScriptPlaybook, 'modules' | 'stages'>,
): string[] => {
  const errors: string[] = validateWorkflowStructure(playbook.stages)
  const moduleKeys = new Set(playbook.modules.map((module) => module.key))
  for (const stage of playbook.stages) {
    if (new Set(stage.steps.map(step => scriptStepIdentity(stage.stage, step))).size !== stage.steps.length) errors.push(`duplicate_step_identity:${stage.stage}`)
    const sectionKeys = new Set(scriptStageDocumentSlots(stage).map((item) => `${item.docType}:${item.id}`))
    const expectedSteps = Array.from({ length: stage.steps.length }, (_, index) => index + 1)
    if (stage.steps.some((step, index) => step.no !== expectedSteps[index])) {
      errors.push(`non_contiguous_steps:${stage.stage}`)
    }
    for (const step of stage.steps) {
      for (const key of [...step.modules, ...step.mayActivate]) {
        if (!moduleKeys.has(key)) errors.push(`unknown_module:${stage.stage}:${step.no}:${key}`)
      }
      for (const output of step.writes) {
        const target = `${output.docType}:${output.sectionId}`
        if (!sectionKeys.has(target)) errors.push(`unknown_output_section:${stage.stage}:${step.no}:${target}`)
      }
    }
  }
  return [...new Set(errors)]
}

/** Why a stage of this method cannot run yet; empty when it can. */
export const stageReadinessIssues = (
  playbook: Pick<ResolvedScriptPlaybook, 'modules' | 'stages'>,
  stageNumber: number,
): string[] => scriptWorkflowReadinessIssues(playbook.stages, playbook.modules)
  .filter(issue => issue.split(':')[1] === String(stageNumber))
