import type { KnowledgeCondition, KnowledgeFactField } from '@mina/contracts/modules/knowledge'
import { useMessages } from '../../../../app/i18n-provider'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { knowledgeLabel } from './KnowledgeShared'

export const knowledgeFactLabel = (m: WebMessages, field: KnowledgeFactField) => ({ stage: m.knowledge_stage(), 'model.id': m.knowledge_model(), 'style.keys': m.knowledge_styles(), 'scene.concepts': m.knowledge_concepts(), 'scene.actorCount': m.knowledge_actor_count(), 'shot.durationSeconds': m.knowledge_duration(), 'shot.mode': m.knowledge_shot_mode(), 'speech.mode': m.knowledge_speech_mode(), 'speech.hasDialogue': m.knowledge_has_dialogue(), 'assets.referenceAvailable': m.knowledge_reference_available(), 'revision.allowedFields': m.knowledge_allowed_fields(), 'binding.sameActor': m.knowledge_same_actor(), 'binding.timeOverlaps': m.knowledge_time_overlaps() })[field]
export function KnowledgeConditionView({ value }: { value: KnowledgeCondition | null }) {
  const m = useMessages()
  if (!value) return <span className="text-sm text-muted-foreground">{m.knowledge_none()}</span>
  if ('field' in value) {
    const labels = { eq: m.knowledge_equals(), in: m.knowledge_one_of(), containsAny: m.knowledge_contains_any(), gte: m.knowledge_at_least(), lte: m.knowledge_at_most(), exists: m.knowledge_is_known() }
    const show = (item: string | number | boolean) => typeof item === 'boolean' ? item ? m.knowledge_yes() : m.knowledge_no() : knowledgeLabel(m, String(item))
    return <span className="text-sm">{knowledgeFactLabel(m, value.field)} · {labels[value.op]} · {Array.isArray(value.value) ? value.value.map(show).join(', ') : show(value.value)}</span>
  }
  const children = 'not' in value ? [value.not] : 'all' in value ? value.all : value.any
  return <div className="grid gap-1 border-l-2 pl-3"><span className="text-xs text-muted-foreground">{'not' in value ? m.knowledge_condition_not() : 'all' in value ? m.knowledge_condition_all() : m.knowledge_condition_any()}</span>{children.map((child, index) => <KnowledgeConditionView key={index} value={child} />)}</div>
}
