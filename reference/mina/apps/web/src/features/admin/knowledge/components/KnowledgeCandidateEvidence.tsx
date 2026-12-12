import type { KnowledgeCandidatePayload, KnowledgeDocumentVersion } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'
import { KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'

type Evidence = KnowledgeCandidatePayload['evidence']
export function KnowledgeCandidateEvidence({ value, spans, onChange }: { value: Evidence; spans: KnowledgeDocumentVersion['spans']; onChange(value: Evidence): void }) {
  const m = useMessages()
  return <section className="grid min-w-0 gap-3"><h3 className="m-0 text-sm font-medium">{m.knowledge_candidate_evidence()}</h3><p className="m-0 text-xs text-muted-foreground">{m.knowledge_candidate_evidence_hint()}</p>
    <KnowledgeField label={m.knowledge_candidate_add_span()}><KnowledgeSelect value="" disabled={value.length >= 100} onValueChange={picked => { const span = spans.find(span => span.id === picked); if (span) onChange([...value, { spanId: span.id, quote: span.quote, role: 'support' }]) }}><KnowledgeOption value="">{m.knowledge_select_source()}</KnowledgeOption>{spans.filter(span => !value.some(item => item.spanId === span.id)).map(span => <KnowledgeOption key={span.id} value={span.id}>{span.charStart}–{span.charEnd} · {span.quote.slice(0, 100)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
    {value.map((evidence, i) => <div className="grid min-w-0 gap-2 rounded-md border p-3" key={`${evidence.spanId}:${i}`}><blockquote className="m-0 whitespace-pre-wrap break-words border-l-2 pl-3 text-sm">{spans.find(span => span.id === evidence.spanId)?.quote ?? m.knowledge_candidate_unknown_span()}</blockquote><KnowledgeField label={m.knowledge_candidate_quote()}><Textarea required value={evidence.quote} onChange={event => onChange(value.map((item, index) => index === i ? { ...item, quote: event.target.value } : item))} /></KnowledgeField><KnowledgeField label={m.knowledge_candidate_evidence_role()}><KnowledgeSelect value={evidence.role} onValueChange={picked => onChange(value.map((item, index) => index === i ? { ...item, role: picked as Evidence[number]['role'] } : item))}>{(['support', 'counterexample', 'supplement'] as const).map(role => <KnowledgeOption key={role} value={role}>{knowledgeLabel(m, role)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField><Button type="button" className="w-fit" variant="outline" onClick={() => onChange(value.filter((_, index) => index !== i))}>{m.knowledge_remove()}</Button></div>)}
  </section>
}
