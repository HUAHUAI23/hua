import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import type { KnowledgeRetrievalModelSettings as Settings } from '@mina/contracts/modules/knowledge'
import { KnowledgeRetrievalModelSourceSchema } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { SelectField } from '@mina/ui/components/select-field'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, knowledgeLabel } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'

export function KnowledgeRetrievalModelSettings() {
  const query = useKnowledgeQuery(['retrieval-model-settings'], knowledgeApi.retrievalModelSettings)
  return <><KnowledgeError error={query.error} retry={() => { void query.refetch() }} />{query.data ? <SettingsForm initial={query.data} /> : null}</>
}

function SettingsForm({ initial }: { initial: Settings }) {
  const m = useMessages(), [draft, setDraft] = useState<Settings>(), mutation = useKnowledgeMutation(knowledgeApi.saveRetrievalModelSettings, 'retrieval-model-settings')
  const value = draft ?? initial, dirty = value.planning !== initial.planning || value.reranking !== initial.reranking
  const options = [{ value: 'platform', label: m.knowledge_retrieval_source_platform() }, { value: 'user', label: m.knowledge_retrieval_source_user() }]
  const save = async () => {
    try { await mutation.mutateAsync({ planning: value.planning, reranking: value.reranking, expectedRevision: value.revision }); setDraft(undefined); return true }
    catch { return false }
  }
  return <form aria-label={m.knowledge_retrieval_sources_title()} className="grid gap-3 rounded-md border p-4" onSubmit={event => { event.preventDefault(); void save() }}>
    <h2 className="m-0 text-base font-medium">{m.knowledge_retrieval_sources_title()}</h2>
    <p className="m-0 text-sm text-muted-foreground">{m.knowledge_retrieval_sources_hint()}</p>
    <div className="grid gap-3 sm:grid-cols-2">{(['planning', 'reranking'] as const).map(purpose => <KnowledgeField key={purpose} label={knowledgeLabel(m, purpose)}>
      <SelectField aria-label={knowledgeLabel(m, purpose)} options={options} value={value[purpose]} disabled={mutation.isPending} onValueChange={source => setDraft({ ...value, [purpose]: KnowledgeRetrievalModelSourceSchema.parse(source) })} />
    </KnowledgeField>)}</div>
    <p className="m-0 text-sm text-muted-foreground">{m.knowledge_retrieval_billing_hint()}</p>
    <p className="m-0 text-xs text-muted-foreground">{m.knowledge_retrieval_offline_hint()}</p>
    <Link to="/admin/pricing" className="text-sm underline">{m.knowledge_retrieval_pricing_link()}</Link>
    <KnowledgeError error={mutation.error} />
    <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={!draft || mutation.isPending} onClick={() => { setDraft(undefined); mutation.reset() }}>{m.knowledge_cancel()}</Button><Button disabled={!dirty || mutation.isPending}>{m.knowledge_retrieval_sources_save()}</Button></div>
    <UnsavedKnowledgeGuard dirty={dirty && !mutation.isPending} save={save} closing={false} discard={() => setDraft(undefined)} discardOnNavigation={() => setDraft(undefined)} stay={() => {}} />
  </form>
}
