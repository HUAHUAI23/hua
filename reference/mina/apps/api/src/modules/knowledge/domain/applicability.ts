import { knowledgeFactCatalog, type KnowledgeApplicability, type KnowledgeCondition, type KnowledgeFactField, type KnowledgeFactValue, type KnowledgeTaskFacts } from '@mina/contracts/modules/knowledge'

export type Truth = true | false | 'unknown'
export type FactValues = Partial<Record<KnowledgeFactField, KnowledgeFactValue | null>>
const all = (values: Truth[]): Truth => values.includes(false) ? false : values.includes('unknown') ? 'unknown' : true
const any = (values: Truth[]): Truth => values.includes(true) ? true : values.includes('unknown') ? 'unknown' : false

export function evaluateCondition(condition: KnowledgeCondition | null, facts: FactValues): Truth {
  if (!condition) return true
  if ('all' in condition) return all(condition.all.map(child => evaluateCondition(child, facts)))
  if ('any' in condition) return any(condition.any.map(child => evaluateCondition(child, facts)))
  if ('not' in condition) {
    const result = evaluateCondition(condition.not, facts)
    return result === 'unknown' ? result : !result
  }
  const actual = facts[condition.field]
  if (condition.op === 'exists') return (actual !== null && actual !== undefined) === condition.value
  if (actual === null || actual === undefined) return 'unknown'
  // Treat malformed internal facts as unknown; never coerce "false" or "8".
  const spec = knowledgeFactCatalog[condition.field]
  if (spec.type === 'strings' ? !Array.isArray(actual) || actual.some(item => typeof item !== 'string')
    : spec.type === 'enum' ? !(spec.values as readonly unknown[]).includes(actual)
    : typeof actual !== spec.type || (typeof actual === 'number' && !Number.isFinite(actual))) return 'unknown'
  switch (condition.op) {
    case 'eq': return actual === condition.value
    case 'in': return Array.isArray(condition.value) && (condition.value as unknown[]).includes(actual)
    case 'containsAny': return Array.isArray(actual) && Array.isArray(condition.value) && actual.some(item => (condition.value as unknown[]).includes(item))
    case 'gte': return typeof actual === 'number' && typeof condition.value === 'number' && actual >= condition.value
    case 'lte': return typeof actual === 'number' && typeof condition.value === 'number' && actual <= condition.value
  }
}

export function factsForConditions(facts: KnowledgeTaskFacts): FactValues {
  return {
    stage: facts.stage, 'model.id': facts.modelId.value, 'style.keys': facts.styleKeys.value,
    'scene.concepts': facts.sceneConcepts.value, 'scene.actorCount': facts.actorIds.value?.length ?? null,
    'shot.durationSeconds': facts.durationSeconds.value, 'shot.mode': facts.shotMode.value,
    'speech.mode': facts.speechMode.value, 'speech.hasDialogue': facts.dialogue.value === null ? null : facts.dialogue.value.trim().length > 0,
    'assets.referenceAvailable': facts.referenceAvailable.value, 'revision.allowedFields': facts.allowedFields.value,
  }
}
export function evaluateApplicability(applicability: KnowledgeApplicability, facts: FactValues): Truth {
  if (!applicability.stages.includes(facts.stage as KnowledgeTaskFacts['stage'])) return false
  if (applicability.modelIds.length) {
    if (facts['model.id'] === undefined || facts['model.id'] === null) return 'unknown'
    if (!applicability.modelIds.includes(facts['model.id'] as string)) return false
  }
  const required = evaluateCondition(applicability.when, facts)
  const excluded = applicability.unless === null ? false : evaluateCondition(applicability.unless, facts)
  return all([required, excluded === 'unknown' ? 'unknown' : !excluded])
}

export interface ScopeBinding { targetKey?: string; sourceRange?: { start: number; end: number }; actorIds: string[] | null; interval: { start: number; end: number } | null }
/** Only server-computed actor/time facts may be used for conditional conflicts. */
export function pairBindingFacts(left: ScopeBinding, right: ScopeBinding): FactValues {
  return {
    'binding.sameActor': left.actorIds === null || right.actorIds === null ? null : left.actorIds.some(id => right.actorIds!.includes(id)),
    'binding.timeOverlaps': left.interval === null || right.interval === null ? null : Math.max(left.interval.start, right.interval.start) < Math.min(left.interval.end, right.interval.end),
  }
}
