import { useEffect, useId, useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { CreateKnowledgeModelProfileSchema, UpdateKnowledgeModelProfileSchema, KnowledgeModelPurposeSchema, type KnowledgeModelProfileDetail, type KnowledgeModelProfileVersion } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { SelectField } from '@mina/ui/components/select-field'
import { useMessages } from '../../../../app/i18n-provider'
import { ApiClientError } from '../../../../lib/http'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, knowledgeLabel } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'

export function KnowledgeModelVersionInfo({ version }: { version: KnowledgeModelProfileVersion }) {
  const m = useMessages(), parameters = version.parameters
  return <dl className="grid gap-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
    {[[m.knowledge_model_name(), version.model], [m.knowledge_model_endpoint(), version.baseUrl], [m.knowledge_model_dimensions(), version.dimensions ?? '—'], [m.knowledge_model_max_input(), parameters.maxInputTokens], [m.knowledge_model_max_output(), parameters.maxOutputTokens], [m.knowledge_model_timeout(), parameters.timeoutMs], [m.knowledge_model_temperature(), parameters.temperature], [m.knowledge_model_input_price(), parameters.inputUsdPerMillion], [m.knowledge_model_output_price(), parameters.outputUsdPerMillion], [m.knowledge_model_call_limit(), parameters.maxCallUsd]].map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="m-0 min-w-0 break-words">{value}</dd></div>)}
  </dl>
}
export function KnowledgeModelForm({ initial, close, saved }: { initial?: KnowledgeModelProfileDetail; close(): void; saved(profile: KnowledgeModelProfileDetail): void }) {
  const mounted = useRef(true)
  const purposeHintId = useId()
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const m = useMessages(), [closing, setClosing] = useState(false), [error, setError] = useState<unknown>(), [latest, setLatest] = useState<KnowledgeModelProfileDetail>(), [revision, setRevision] = useState(initial?.revision)
  const previous = initial?.version.parameters
  const defaults = { purpose: initial?.purpose ?? 'extraction', model: initial?.version.model ?? '', baseUrl: initial?.version.baseUrl ?? '', apiKey: '', dimensions: initial?.version.dimensions?.toString() ?? '', parameters: {
    maxInputTokens: String(previous?.maxInputTokens ?? 24000), maxOutputTokens: String(previous?.maxOutputTokens ?? 8000), timeoutMs: String(previous?.timeoutMs ?? 60000), temperature: String(previous?.temperature ?? 0),
    inputUsdPerMillion: previous?.inputUsdPerMillion.toString() ?? '', outputUsdPerMillion: previous?.outputUsdPerMillion.toString() ?? '', maxCallUsd: String(previous?.maxCallUsd ?? 1),
  } }
  const mutation = useKnowledgeMutation(async (value: typeof defaults) => {
    const config = { provider: 'openai-compatible' as const, model: value.model, baseUrl: value.baseUrl, dimensions: value.purpose === 'embedding' ? Number(value.dimensions || NaN) : null,
      parameters: Object.fromEntries(Object.entries(value.parameters).map(([key, value]) => [key, value.trim() ? Number(value) : NaN])),
    }
    return initial ? knowledgeApi.saveModelProfile(initial.id, UpdateKnowledgeModelProfileSchema.parse({ ...config, expectedRevision: revision, ...(value.apiKey ? { apiKey: value.apiKey } : {}) })) : knowledgeApi.createModelProfile(CreateKnowledgeModelProfileSchema.parse({ ...config, purpose: value.purpose, apiKey: value.apiKey }))
  })
  const form = useForm({ defaultValues: defaults, onSubmit: async ({ value, formApi }) => {
    setError(undefined)
    try { const profile = await mutation.mutateAsync(value); if (mounted.current) { formApi.reset({ ...value, apiKey: '' }); saved(profile) } }
    catch (cause) { if (mounted.current) { setError(cause); if (initial && cause instanceof ApiClientError && cause.status === 409) setLatest(await knowledgeApi.modelProfile(initial.id, new AbortController().signal)) }; throw cause }
  } })
  const save = async () => { try { await form.handleSubmit(); return form.state.isSubmitSuccessful } catch { return false } }
  const purposeHints: Record<string, string> = {
    extraction: m.knowledge_model_extraction_hint(), embedding: m.knowledge_model_embedding_hint(),
    reranking: m.knowledge_model_reranking_hint(), planning: m.knowledge_model_planning_hint(),
  }
  const purposeOptions = KnowledgeModelPurposeSchema.options.map(purpose => ({ value: purpose, label: knowledgeLabel(m, purpose) }))
  const parameters = [
    { key: 'maxInputTokens', label: m.knowledge_model_max_input(), min: 1000, max: 200000, step: 1 },
    { key: 'maxOutputTokens', label: m.knowledge_model_max_output(), min: 128, max: 32000, step: 1 },
    { key: 'timeoutMs', label: m.knowledge_model_timeout(), min: 1000, max: 180000, step: 1000 },
    { key: 'temperature', label: m.knowledge_model_temperature(), min: 0, max: 2, step: 0.01 },
    { key: 'inputUsdPerMillion', label: m.knowledge_model_input_price(), min: 0, max: 10000, step: 'any' },
    { key: 'outputUsdPerMillion', label: m.knowledge_model_output_price(), min: 0, max: 10000, step: 'any' },
    { key: 'maxCallUsd', label: m.knowledge_model_call_limit(), min: 0.000000001, max: 100, step: 'any' },
  ] as const
  return <form aria-label={m.knowledge_model_form()} className="grid gap-4 rounded-md border p-4" onSubmit={event => { event.preventDefault(); void save() }}><form.Subscribe selector={state => ({ value: state.values, dirty: state.isDirty, busy: state.isSubmitting })}>{({ value, dirty, busy }) => <>
    <UnsavedKnowledgeGuard dirty={dirty && !busy} save={save} closing={closing} discard={close} stay={() => setClosing(false)} />
    <p className="m-0 text-sm text-muted-foreground">{m.knowledge_model_form_hint()}</p>
    <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
      <div className="grid content-start gap-1.5">
        <KnowledgeField label={m.knowledge_model_purpose()}>
          <SelectField aria-label={m.knowledge_model_purpose()} aria-describedby={purposeHintId} disabled={busy || Boolean(initial)} value={value.purpose} options={purposeOptions} onValueChange={purpose => form.setFieldValue('purpose', KnowledgeModelPurposeSchema.parse(purpose))} />
        </KnowledgeField>
        <p id={purposeHintId} className="m-0 text-xs text-muted-foreground">{purposeHints[value.purpose]}</p>
      </div>
      <KnowledgeField label={m.knowledge_model_name()}><Input required maxLength={240} value={value.model} onChange={event => form.setFieldValue('model', event.target.value)} /></KnowledgeField>
      <KnowledgeField label={m.knowledge_model_endpoint()}><Input type="url" required maxLength={2000} placeholder="https://…/v1" value={value.baseUrl} onChange={event => form.setFieldValue('baseUrl', event.target.value)} /></KnowledgeField>
      <KnowledgeField label={m.knowledge_model_key()}><Input type="password" autoComplete="new-password" required={!initial || initial.version.credentialRevoked} maxLength={16000} placeholder={initial && !initial.version.credentialRevoked ? m.knowledge_model_keep_key() : ''} value={value.apiKey} onChange={event => form.setFieldValue('apiKey', event.target.value)} /></KnowledgeField>
      {value.purpose === 'embedding' ? <KnowledgeField label={m.knowledge_model_dimensions()}><Input type="number" required min={1} max={16000} step={1} value={value.dimensions} onChange={event => form.setFieldValue('dimensions', event.target.value)} /></KnowledgeField> : null}
      {parameters.map(field => <KnowledgeField key={field.key} label={field.label}><Input type="number" required min={field.min} max={field.max} step={field.step} value={value.parameters[field.key]} onChange={event => form.setFieldValue(`parameters.${field.key}`, event.target.value)} /></KnowledgeField>)}
    </fieldset>
    <KnowledgeError error={error} />
    {latest ? <div className="grid gap-2 rounded-md border p-3"><p className="m-0 text-sm">{m.knowledge_conflict_hint()}</p><KnowledgeModelVersionInfo version={latest.version} /><Button type="button" variant="outline" onClick={() => { setRevision(latest.revision); setLatest(undefined); setError(undefined) }}>{m.knowledge_confirm_merge()}</Button></div> : null}
    <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => dirty ? setClosing(true) : close()}>{m.knowledge_cancel()}</Button><Button type="submit" disabled={busy || Boolean(latest)}>{busy ? m.knowledge_saving() : m.knowledge_model_save()}</Button></div>
  </>}</form.Subscribe></form>
}
