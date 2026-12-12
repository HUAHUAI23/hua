import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { CreateKnowledgeBaseSchema, KnowledgeStageSchema, type KnowledgeBaseDetail } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'
import { ApiClientError } from '../../../../lib/http'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, knowledgeLabel } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'
import { Checkbox } from '@mina/ui/components/checkbox'

export function KnowledgeBaseForm({ initial, onClose }: { initial?: KnowledgeBaseDetail; onClose(): void }) {
  const m = useMessages(), [closing, setClosing] = useState(false), [error, setError] = useState<unknown>()
  const [revision, setRevision] = useState(initial?.revision), [latest, setLatest] = useState<KnowledgeBaseDetail>()
  const defaults = initial ? { key: initial.key, content: initial.content } : { key: '', content: { name: '', description: '', routingSummary: '', enabledStages: [...KnowledgeStageSchema.options] } }
  const mutation = useKnowledgeMutation(async (value: typeof defaults) => initial ? knowledgeApi.updateBase(initial.id, { expectedRevision: revision!, content: value.content }) : knowledgeApi.createBase(value))
  const form = useForm({ defaultValues: defaults, onSubmit: async ({ value, formApi }) => {
    setError(undefined)
    try { await mutation.mutateAsync(CreateKnowledgeBaseSchema.parse(value)); formApi.reset(value); onClose() }
    catch (cause) { setError(cause); if (initial && cause instanceof ApiClientError && cause.status === 409) setLatest(await knowledgeApi.base(initial.id, new AbortController().signal)); throw cause }
  } })
  const save = async () => { try { await form.handleSubmit(); return form.state.isSubmitSuccessful } catch { return false } }
  return <form className="grid gap-4 rounded-md border p-4" onSubmit={event => { event.preventDefault(); void save() }}><form.Subscribe selector={state => ({ value: state.values, dirty: state.isDirty, busy: state.isSubmitting })}>{({ value, dirty, busy }) => <>
    <UnsavedKnowledgeGuard dirty={dirty && !busy} save={save} closing={closing} discard={onClose} stay={() => setClosing(false)} />
    <fieldset disabled={busy} className="grid gap-3"><div className="grid gap-3 sm:grid-cols-2"><KnowledgeField label={m.knowledge_base_name()}><Input required maxLength={160} value={value.content.name} onChange={event => form.setFieldValue('content.name', event.target.value)} /></KnowledgeField><KnowledgeField label={m.knowledge_base_key()}><Input required pattern="[a-z][a-z0-9-]{0,79}" disabled={Boolean(initial)} value={value.key} onChange={event => form.setFieldValue('key', event.target.value)} /></KnowledgeField></div>
      <KnowledgeField label={m.knowledge_base_description()}><Textarea maxLength={4000} value={value.content.description} onChange={event => form.setFieldValue('content.description', event.target.value)} /></KnowledgeField>
      <KnowledgeField label={m.knowledge_routing_summary()}><Textarea maxLength={2000} value={value.content.routingSummary} onChange={event => form.setFieldValue('content.routingSummary', event.target.value)} /></KnowledgeField>
      <div className="grid gap-2"><span className="text-sm">{m.knowledge_stages()}</span><div className="flex flex-wrap gap-4">{KnowledgeStageSchema.options.map(stage => <label key={stage} className="flex items-center gap-2 text-sm"><Checkbox checked={value.content.enabledStages.includes(stage)} onCheckedChange={picked => form.setFieldValue('content.enabledStages', picked === true ? [...value.content.enabledStages, stage] : value.content.enabledStages.filter(item => item !== stage))} />{knowledgeLabel(m, stage)}</label>)}</div></div>
    </fieldset>
    <KnowledgeError error={error} />
    {latest ? <div className="grid gap-2 rounded-md border p-3"><p className="m-0 text-sm">{m.knowledge_conflict_hint()}</p><p className="text-sm">{latest.content.name}</p><p className="whitespace-pre-wrap text-sm">{latest.content.description}</p><p className="whitespace-pre-wrap text-sm">{latest.content.routingSummary}</p><p className="text-sm">{latest.content.enabledStages.map(stage => knowledgeLabel(m, stage)).join(' · ')}</p><Button type="button" variant="outline" onClick={() => { setRevision(latest.revision); setLatest(undefined); setError(undefined) }}>{m.knowledge_confirm_merge()}</Button></div> : null}
    <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => dirty ? setClosing(true) : onClose()}>{m.knowledge_cancel()}</Button><Button type="submit" disabled={busy || Boolean(latest)}>{busy ? m.knowledge_saving() : m.knowledge_save_draft()}</Button></div>
  </>}</form.Subscribe></form>
}
