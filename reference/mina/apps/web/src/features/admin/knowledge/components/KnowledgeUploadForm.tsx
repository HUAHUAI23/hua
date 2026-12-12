import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { KnowledgeUploadMetadataSchema, KnowledgeSourceMetadataSchema, type KnowledgeBase, type KnowledgeJobDetail, type KnowledgeDocumentDetail, type KnowledgeDocumentVersion } from '@mina/contracts/modules/knowledge'
import { DOCUMENT_ACCEPT, DOCUMENT_MAX_BYTES } from '@mina/contracts/modules/media/document-text'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'
import { ApiClientError } from '../../../../lib/http'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'
import { KnowledgeUploadMatches } from './KnowledgeUploadMatches'

export function KnowledgeUploadForm({ bases, initial, onClose, onSaved }: { bases: KnowledgeBase[]; initial?: { document: KnowledgeDocumentDetail; version: KnowledgeDocumentVersion }; onClose(): void; onSaved(job: KnowledgeJobDetail): void }) {
  const m = useMessages(), [selection, setSelection] = useState<{ file: File; key: string }>(), [closing, setClosing] = useState(false), [error, setError] = useState<unknown>(), [page, setPage] = useState(1), [conflicted, setConflicted] = useState(false)
  const [target, setTarget] = useState<{ id: string; title: string; revision: number; baseId: string; baseName: string } | undefined>(() => initial ? { ...initial.document, baseName: bases.find(base => base.id === initial.document.baseId)?.content.name ?? '' } : undefined)
  const file = selection?.file
  // A unique file selection key and consumed AbortSignal keep late preview
  // responses from replacing the matches for a different selected file.
  const preview = useKnowledgeQuery(['upload-preview', selection?.key, page], signal => knowledgeApi.uploadPreview(file!, page, signal), Boolean(file))
  const latest = useKnowledgeQuery(['upload-target', target?.id, target?.revision], async signal => {
    const document = await knowledgeApi.documentDetail(target!.id, signal)
    const [version, base] = await Promise.all([knowledgeApi.document(document.id, document.headVersionId, signal), knowledgeApi.base(document.baseId, signal)])
    return { document, version, base }
  }, Boolean(target && conflicted))
  const defaults = { baseId: initial?.document.baseId ?? bases[0]?.id ?? '', title: initial?.version.title ?? '', sourceMetadata: initial?.version.sourceMetadata ?? KnowledgeSourceMetadataSchema.parse({ usageNotes: '' }) }
  const blocked = !file || !preview.data || preview.isFetching || Boolean(preview.error) || conflicted
  const mutation = useKnowledgeMutation(async (metadata: typeof defaults) => { if (!file || file.size > DOCUMENT_MAX_BYTES || !file.size) throw new Error(m.knowledge_upload_limits()); return knowledgeApi.upload(KnowledgeUploadMetadataSchema.parse({ ...metadata, documentId: target?.id ?? null, expectedRevision: target?.revision ?? null }), file) })
  const form = useForm({ defaultValues: defaults, onSubmit: async ({ value, formApi }) => { setError(undefined); try { const job = await mutation.mutateAsync(value); formApi.reset(value); setSelection(undefined); onSaved(job) } catch (error) { setError(error); if (target && error instanceof ApiClientError && error.status === 409) setConflicted(true); throw error } } })
  const save = async () => { if (blocked) return false; try { await form.handleSubmit(); return form.state.isSubmitSuccessful } catch { return false } }
  return <form aria-label={m.knowledge_upload_source()} className="grid min-w-0 gap-4 rounded-md border p-4" onSubmit={event => { event.preventDefault(); void save() }}><form.Subscribe selector={state => ({ value: state.values, dirty: state.isDirty, busy: state.isSubmitting })}>{({ value, dirty, busy }) => <>
    <h2 className="m-0 text-base font-medium">{m.knowledge_upload_source()}</h2>
    <UnsavedKnowledgeGuard dirty={(dirty || Boolean(file)) && !busy} save={save} closing={closing} discard={onClose} discardOnNavigation={onClose} stay={() => setClosing(false)} />
    <p className="m-0 text-sm text-muted-foreground">{m.knowledge_upload_limits()}</p>
    <fieldset disabled={busy} className="grid min-w-0 gap-3">
      <KnowledgeField label={m.knowledge_source_file()}><Input type="file" required accept={DOCUMENT_ACCEPT} onChange={event => { const selected = event.target.files?.[0]; setSelection(selected ? { file: selected, key: crypto.randomUUID() } : undefined); setPage(1); setError(undefined); if (!initial) { setTarget(undefined); setConflicted(false) }; if (selected && !value.title) form.setFieldValue('title', selected.name.replace(/\.[^.]+$/, '').slice(0, 240)) }} /></KnowledgeField>
      {file ? <>{preview.isFetching ? <p role="status" className="m-0 text-sm">{m.knowledge_upload_checking()}</p> : null}<KnowledgeError error={preview.error} retry={() => { void preview.refetch() }} />{preview.data && !preview.isFetching && !preview.error ? <KnowledgeUploadMatches preview={preview.data} canSelect={!initial} onPage={setPage} onSelect={match => { setTarget({ ...match.document, baseName: match.base.name }); setConflicted(false); setError(undefined); form.setFieldValue('baseId', match.document.baseId) }} /> : null}</> : null}
      <section aria-label={m.knowledge_upload_destination()} className="grid min-w-0 gap-2 rounded-md border p-3 text-sm"><h3 className="m-0 text-sm font-medium">{m.knowledge_upload_destination()}</h3><p className="m-0 break-words">{target ? m.knowledge_upload_selected_target({ title: target.title, revision: target.revision }) : m.knowledge_upload_new_document()}</p>{target && !initial ? <Button className="w-fit" type="button" variant="outline" onClick={() => { setTarget(undefined); setConflicted(false); setError(undefined) }}>{m.knowledge_upload_keep_separate()}</Button> : null}</section>
      <KnowledgeField label={m.knowledge_base()}><KnowledgeSelect value={value.baseId} disabled={Boolean(target)} onValueChange={picked => form.setFieldValue('baseId', picked)}>{target && !bases.some(base => base.id === target.baseId) ? <KnowledgeOption value={target.baseId}>{target.baseName}</KnowledgeOption> : null}{bases.map(base => <KnowledgeOption key={base.id} value={base.id}>{base.content.name}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
      <KnowledgeField label={m.knowledge_source_title()}><Input required maxLength={240} value={value.title} onChange={event => form.setFieldValue('title', event.target.value)} /></KnowledgeField>
      <div className="grid gap-3 sm:grid-cols-2"><KnowledgeField label={m.knowledge_author()}><Input maxLength={240} value={value.sourceMetadata.author} onChange={event => form.setFieldValue('sourceMetadata.author', event.target.value)} /></KnowledgeField><KnowledgeField label={m.knowledge_source_origin()}><Input maxLength={2000} value={value.sourceMetadata.source} onChange={event => form.setFieldValue('sourceMetadata.source', event.target.value)} /></KnowledgeField><KnowledgeField label={m.knowledge_declared_date()}><Input type="date" value={value.sourceMetadata.declaredDate ?? ''} onChange={event => form.setFieldValue('sourceMetadata.declaredDate', event.target.value || null)} /></KnowledgeField><KnowledgeField label={m.knowledge_language()}><KnowledgeSelect value={value.sourceMetadata.language} onValueChange={picked => form.setFieldValue('sourceMetadata.language', picked as 'en' | 'zh-Hans')}><KnowledgeOption value="zh-Hans">简体中文</KnowledgeOption><KnowledgeOption value="en">English</KnowledgeOption></KnowledgeSelect></KnowledgeField></div>
      <KnowledgeField label={m.knowledge_usage_notes()}><Textarea maxLength={4000} value={value.sourceMetadata.usageNotes} onChange={event => form.setFieldValue('sourceMetadata.usageNotes', event.target.value)} /></KnowledgeField>
      <KnowledgeField label={m.knowledge_missing_sections()}><Textarea value={value.sourceMetadata.missingSections.join('\n')} onChange={event => form.setFieldValue('sourceMetadata.missingSections', event.target.value.split('\n'))} /></KnowledgeField>
    </fieldset><KnowledgeError error={error} />
    {conflicted ? <section aria-label={m.knowledge_upload_changed_target()} className="grid min-w-0 gap-2 rounded-md border p-3"><h3 className="m-0 text-sm font-medium">{m.knowledge_upload_changed_target()}</h3><p className="m-0 text-sm">{m.knowledge_conflict_hint()}</p><KnowledgeError error={latest.error} retry={() => { void latest.refetch() }} />{latest.isFetching ? <p>{m.knowledge_loading()}</p> : latest.data && !latest.error ? <><h4 className="m-0 text-sm font-medium">{latest.data.version.title} · {m.knowledge_version_label({ version: latest.data.version.version })}</h4><pre className="m-0 max-h-80 overflow-auto whitespace-pre-wrap break-words text-sm">{latest.data.version.text}</pre><p className="m-0 break-words text-sm">{latest.data.version.sourceMetadata.author} · {latest.data.version.sourceMetadata.source}</p><p className="m-0 whitespace-pre-wrap break-words text-sm">{latest.data.version.sourceMetadata.usageNotes}</p>{latest.data.document.archivedAt || latest.data.base.archivedAt ? <p>{m.knowledge_archived()}</p> : <Button type="button" className="h-auto min-h-8 w-fit whitespace-normal" variant="outline" onClick={() => { setTarget({ ...latest.data!.document, baseName: latest.data!.base.content.name }); setConflicted(false); setError(undefined) }}>{m.knowledge_confirm_merge()}</Button>}</> : null}</section> : null}
    <p className="m-0 text-sm text-muted-foreground">{m.knowledge_upload_parsing_only()}</p>
    <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => dirty || file ? setClosing(true) : onClose()}>{m.knowledge_cancel()}</Button><Button type="submit" disabled={busy || blocked}>{busy ? m.knowledge_saving() : m.knowledge_upload_and_parse()}</Button></div>
  </>}</form.Subscribe></form>
}
