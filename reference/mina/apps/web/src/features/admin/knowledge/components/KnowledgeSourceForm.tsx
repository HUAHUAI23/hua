import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { CreateKnowledgeDocumentSchema, KnowledgeSourceMetadataSchema, type KnowledgeBase, type KnowledgeDocumentDetail, type KnowledgeDocumentVersion } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'
import { ApiClientError } from '../../../../lib/http'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'

export function KnowledgeSourceForm({ bases, initial, onClose, onSaved }: { bases: KnowledgeBase[]; initial?: { document: KnowledgeDocumentDetail; version: KnowledgeDocumentVersion }; onClose(): void; onSaved(version: KnowledgeDocumentVersion): void }) {
  const m = useMessages(), [closing, setClosing] = useState(false), [error, setError] = useState<unknown>()
  const [revision, setRevision] = useState(initial?.document.revision), [latest, setLatest] = useState<{ document: KnowledgeDocumentDetail; version: KnowledgeDocumentVersion }>()
  const defaults = initial ? { baseId: initial.document.baseId, title: initial.version.title, text: initial.version.text, sourceMetadata: initial.version.sourceMetadata } : { baseId: bases[0]?.id ?? '', title: '', text: '', sourceMetadata: KnowledgeSourceMetadataSchema.parse({ usageNotes: '' }) }
  const mutation = useKnowledgeMutation(async (value: typeof defaults) => initial ? knowledgeApi.saveDocument(initial.document.id, { expectedRevision: revision!, title: value.title, text: value.text, sourceMetadata: value.sourceMetadata }) : knowledgeApi.createDocument(value))
  const form = useForm({ defaultValues: defaults, onSubmit: async ({ value, formApi }) => {
    setError(undefined)
    try { const saved = await mutation.mutateAsync(CreateKnowledgeDocumentSchema.parse(value)); formApi.reset(value); onSaved(saved) }
    catch (cause) { setError(cause); if (initial && cause instanceof ApiClientError && cause.status === 409) { const signal = new AbortController().signal; const document = await knowledgeApi.documentDetail(initial.document.id, signal); const version = await knowledgeApi.document(document.id, document.headVersionId, signal); setLatest({ document, version }) }; throw cause }
  } })
  const save = async () => { try { await form.handleSubmit(); return form.state.isSubmitSuccessful } catch { return false } }
  return <form className="grid gap-4 rounded-md border p-4" onSubmit={event => { event.preventDefault(); void save() }}><form.Subscribe selector={state => ({ value: state.values, dirty: state.isDirty, busy: state.isSubmitting })}>{({ value, dirty, busy }) => <>
    <UnsavedKnowledgeGuard dirty={dirty && !busy} save={save} closing={closing} discard={onClose} stay={() => setClosing(false)} />
    <fieldset disabled={busy} className="grid gap-3"><KnowledgeField label={m.knowledge_base()}><KnowledgeSelect disabled={Boolean(initial)} value={value.baseId} onValueChange={picked => form.setFieldValue('baseId', picked)}>{bases.map(base => <KnowledgeOption key={base.id} value={base.id}>{base.content.name}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
      <KnowledgeField label={m.knowledge_source_title()}><Input required maxLength={240} value={value.title} onChange={event => form.setFieldValue('title', event.target.value)} /></KnowledgeField>
      <KnowledgeField label={m.knowledge_source_text()}><Textarea required rows={12} maxLength={120000} value={value.text} onChange={event => form.setFieldValue('text', event.target.value)} /></KnowledgeField>
      <div className="grid gap-3 sm:grid-cols-2"><KnowledgeField label={m.knowledge_author()}><Input maxLength={240} value={value.sourceMetadata.author} onChange={event => form.setFieldValue('sourceMetadata.author', event.target.value)} /></KnowledgeField><KnowledgeField label={m.knowledge_source_origin()}><Input maxLength={2000} value={value.sourceMetadata.source} onChange={event => form.setFieldValue('sourceMetadata.source', event.target.value)} /></KnowledgeField><KnowledgeField label={m.knowledge_declared_date()}><Input type="date" value={value.sourceMetadata.declaredDate ?? ''} onChange={event => form.setFieldValue('sourceMetadata.declaredDate', event.target.value || null)} /></KnowledgeField><KnowledgeField label={m.knowledge_language()}><KnowledgeSelect value={value.sourceMetadata.language} onValueChange={picked => form.setFieldValue('sourceMetadata.language', picked as 'en' | 'zh-Hans')}><KnowledgeOption value="zh-Hans">简体中文</KnowledgeOption><KnowledgeOption value="en">English</KnowledgeOption></KnowledgeSelect></KnowledgeField></div>
      <KnowledgeField label={m.knowledge_usage_notes()}><Textarea maxLength={4000} value={value.sourceMetadata.usageNotes} onChange={event => form.setFieldValue('sourceMetadata.usageNotes', event.target.value)} /></KnowledgeField>
      <KnowledgeField label={m.knowledge_missing_sections()}><Textarea value={value.sourceMetadata.missingSections.join('\n')} onChange={event => form.setFieldValue('sourceMetadata.missingSections', event.target.value.split('\n'))} /></KnowledgeField>
    </fieldset><KnowledgeError error={error} />
    {latest ? <div className="grid gap-2 rounded-md border p-3"><p className="text-sm">{m.knowledge_conflict_hint()}</p><h3 className="text-sm font-medium">{latest.version.title}</h3><pre className="max-h-80 overflow-auto whitespace-pre-wrap text-sm">{latest.version.text}</pre><p className="text-sm">{latest.version.sourceMetadata.author} · {latest.version.sourceMetadata.source}</p><p className="text-sm">{latest.version.sourceMetadata.usageNotes}</p><Button type="button" variant="outline" onClick={() => { setRevision(latest.document.revision); setLatest(undefined); setError(undefined) }}>{m.knowledge_confirm_merge()}</Button></div> : null}
    <div className="flex justify-end gap-2"><Button type="button" disabled={busy} variant="outline" onClick={() => dirty ? setClosing(true) : onClose()}>{m.knowledge_cancel()}</Button><Button type="submit" disabled={busy || Boolean(latest)}>{busy ? m.knowledge_saving() : m.knowledge_save_draft()}</Button></div>
  </>}</form.Subscribe></form>
}
