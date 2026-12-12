import type { PlaybookStage, ScriptPlaybookModule, ScriptPlaybookModuleSummary } from '@mina/contracts/modules/screenwriting'

/**
 * Modules are one library shared by the whole method; steps refer to them by
 * key and decide whether each one always joins or joins on demand. Where a
 * module is used is derived from the steps, never stored.
 */

export type ModuleParticipation = 'always' | 'on_demand'

export interface ModuleUse {
  stage: number
  stageTitle: string
  step: number
  stepTitle: string
  participation: ModuleParticipation
}

/** A module as lists show it, computed from a full module the editor already holds. */
export const moduleSummaryOf = (module: ScriptPlaybookModule): ScriptPlaybookModuleSummary => ({
  key: module.key, stage: module.stage, locale: module.locale, name: module.name, activateWhen: module.activateWhen,
  isEnabled: module.isEnabled, completeness: module.completeness, source: module.source, bodyLength: module.body.length,
})

const keysOf = (stage: PlaybookStage) => stage.steps.flatMap(step => [...step.modules, ...step.mayActivate])

/** Module keys some step of the method uses. */
export const usedModuleKeys = (stages: readonly PlaybookStage[]): Set<string> => new Set(stages.flatMap(keysOf))

/** Every step that uses a module, in workflow order. */
export const moduleUses = (key: string, stages: readonly PlaybookStage[]): ModuleUse[] => stages.flatMap(stage => stage.steps.flatMap(step => {
  const participation: ModuleParticipation | undefined = step.modules.includes(key) ? 'always' : step.mayActivate.includes(key) ? 'on_demand' : undefined
  return participation ? [{ stage: stage.stage, stageTitle: stage.title, step: step.no, stepTitle: step.title, participation }] : []
}))

/** A step's modules in the order the author added them, with how each one joins. */
export const stepModules = (step: PlaybookStage['steps'][number], modules: readonly ScriptPlaybookModuleSummary[]) => {
  const byKey = new Map(modules.map(module => [module.key, module]))
  return [
    ...step.modules.map(key => ({ key, participation: 'always' as const, module: byKey.get(key) })),
    ...step.mayActivate.filter(key => !step.modules.includes(key)).map(key => ({ key, participation: 'on_demand' as const, module: byKey.get(key) })),
  ]
}

/** Adds, moves between fixed and on-demand, or removes one module of one step. */
export function setStepModuleParticipation(stage: PlaybookStage, stepIndex: number, moduleKey: string, participation: ModuleParticipation | 'off'): PlaybookStage {
  return { ...stage, steps: stage.steps.map((step, index) => index !== stepIndex ? step : {
    ...step,
    mayActivate: participation === 'on_demand'
      ? step.mayActivate.includes(moduleKey) ? step.mayActivate : [...step.mayActivate, moduleKey]
      : step.mayActivate.filter((key) => key !== moduleKey),
    modules: participation === 'always'
      ? step.modules.includes(moduleKey) ? step.modules : [...step.modules, moduleKey]
      : step.modules.filter((key) => key !== moduleKey),
  }) }
}

/** Library search: by name, and by key for authors who still remember one. */
export const matchesModule = (module: Pick<ScriptPlaybookModuleSummary, 'key' | 'name'>, needle: string): boolean => {
  const query = needle.trim().toLowerCase()
  return !query || module.name.toLowerCase().includes(query) || module.key.toLowerCase().includes(query)
}
