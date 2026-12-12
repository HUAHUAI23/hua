import { useState, type ReactNode } from 'react'
import { useForm } from '@tanstack/react-form'
import { KnowledgeRelationCandidatePayloadSchema, KnowledgeRelationTypeSchema, type KnowledgeCandidatePayload, type KnowledgeDocumentVersion, type KnowledgeCondition } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'
import { ApplicabilityBuilder } from './ApplicabilityBuilder'
import { KnowledgeCandidateEvidence } from './KnowledgeCandidateEvidence'
import { KnowledgeCandidatePicker } from './KnowledgeCandidatePicker'
import { KnowledgeError, KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'
type Proposal = Extract<KnowledgeCandidatePayload, { kind: 'relation' }>
export function KnowledgeCandidateRelationForm({ importId, initial, source, onSave, onClose, conflict, blocked }: { importId: string; initial: Proposal; source: KnowledgeDocumentVersion; onSave(proposal: Proposal): Promise<unknown>; onClose(): void; conflict: ReactNode; blocked: boolean }) {
  const m = useMessages(), [closing, setClosing] = useState(false), [error, setError] = useState<unknown>()
  const defaults: Omit<Proposal, 'condition'> & { condition: unknown } = initial
  const form = useForm({ defaultValues: defaults, onSubmit: async ({ value, formApi }) => { setError(undefined); try { await onSave(KnowledgeRelationCandidatePayloadSchema.parse(value)); formApi.reset(value) } catch (cause) { setError(cause); throw cause } } })
  const save = async () => { if (blocked) return false; try { await form.handleSubmit(); return form.state.isSubmitSuccessful } catch { return false } }
  return <form className="grid gap-3" onSubmit={event => { event.preventDefault(); void save() }}><form.Subscribe selector={state => ({ value: state.values, dirty: state.isDirty, busy: state.isSubmitting })}>{({ value, dirty, busy }) => <>
    <UnsavedKnowledgeGuard dirty={dirty && !busy} closing={closing} save={save} discard={onClose} discardOnNavigation={onClose} stay={() => setClosing(false)} />
    <fieldset className="grid min-w-0 gap-3" disabled={busy}><KnowledgeCandidatePicker importId={importId} label={m.knowledge_from_entry()} selectedKey={value.fromKey} onChange={candidate => form.setFieldValue('fromKey', candidate.temporaryKey)} /><KnowledgeCandidatePicker importId={importId} label={m.knowledge_to_entry()} selectedKey={value.toKey} onChange={candidate => form.setFieldValue('toKey', candidate.temporaryKey)} />
      <KnowledgeField label={m.knowledge_relation_type()}><KnowledgeSelect value={value.relationType} onValueChange={picked => form.setFieldValue('relationType', picked as Proposal['relationType'])}>{KnowledgeRelationTypeSchema.options.map(type => <KnowledgeOption key={type} value={type}>{knowledgeLabel(m, type)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
      <ApplicabilityBuilder value={value.condition as KnowledgeCondition | null} onChange={value => form.setFieldValue('condition', value)} />
      <KnowledgeField label={m.knowledge_relation_origin()}><KnowledgeSelect value={value.origin} onValueChange={picked => form.setFieldValue('origin', picked as Proposal['origin'])}>{(['documented', 'inferred', 'curator_assertion'] as const).map(origin => <KnowledgeOption key={origin} value={origin}>{knowledgeLabel(m, origin)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
      <KnowledgeField label={m.knowledge_relation_rationale()}><Textarea required maxLength={4000} value={value.rationale} onChange={event => form.setFieldValue('rationale', event.target.value)} /></KnowledgeField>
      <KnowledgeCandidateEvidence value={value.evidence} spans={source.spans} onChange={value => form.setFieldValue('evidence', value)} />
      <KnowledgeField label={m.knowledge_candidate_notes()}><Textarea maxLength={4000} value={value.notes} onChange={event => form.setFieldValue('notes', event.target.value)} /></KnowledgeField>
    </fieldset><KnowledgeError error={error} />{conflict}<div className="sticky bottom-0 flex justify-end gap-2 border-t bg-background py-3"><Button type="button" variant="outline" disabled={busy} onClick={() => dirty ? setClosing(true) : onClose()}>{m.knowledge_cancel()}</Button><Button disabled={busy || blocked}>{busy ? m.knowledge_saving() : m.knowledge_save_draft()}</Button></div>
  </>}</form.Subscribe></form>
}
