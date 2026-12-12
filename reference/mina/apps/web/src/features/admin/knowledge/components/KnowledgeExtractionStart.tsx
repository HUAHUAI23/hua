import { useEffect, useRef, useState } from 'react'
import type { KnowledgeDocumentVersion, KnowledgeImportDetail, KnowledgeStartExtraction } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import { ApiClientError } from '../../../../lib/http'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery, useKnowledgeRefresh } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { knowledgeUsd } from './KnowledgeUsagePanel'
import { KnowledgeEntityPicker } from './KnowledgeEntityPicker'
import { KnowledgeExtractionCatalog } from './KnowledgeExtractionCatalog'
import type { KnowledgeClassificationChoice } from './KnowledgeClassificationConcept'

export function KnowledgeExtractionStart({ source, onStarted, onClose }: { source: KnowledgeDocumentVersion; onStarted(record: KnowledgeImportDetail): void; onClose(): void }) {
  const m = useMessages(), [profileId, setProfileId] = useState(''), [error, setError] = useState<unknown>()
  const [concepts, setConcepts] = useState<KnowledgeClassificationChoice[]>([])
  const selection = concepts.map(({ entityId, versionId, expectedRevision }) => ({ entityId, versionId, expectedRevision }))
  const mounted = useRef(true), refresh = useKnowledgeRefresh()
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const profiles = useKnowledgeQuery(['model-profiles'], signal => knowledgeApi.modelProfiles(signal))
  const preview = useKnowledgeQuery(['extraction-preview', source.id, profileId, selection], signal => knowledgeApi.extractionPreview({ documentVersionId: source.id, profileVersionId: profileId, concepts: selection }, signal), Boolean(profileId))
  const mutation = useKnowledgeMutation((input: KnowledgeStartExtraction) => knowledgeApi.startExtraction(input))
  const start = async () => { if (!preview.data) return; setError(undefined); try { const record = await mutation.mutateAsync(preview.data.request); if (mounted.current) onStarted(record) } catch (cause) { setError(cause); if (cause instanceof ApiClientError && cause.status === 409) void Promise.all([preview.refetch(), refresh(['entity-picker'])]) } }
  return <section className="grid gap-3 rounded-md border p-4" aria-label={m.knowledge_extract_candidates()}><h3 className="m-0 text-sm font-medium">{m.knowledge_extract_candidates()} · {source.title}</h3><p className="m-0 text-xs text-muted-foreground">{m.knowledge_extraction_start_hint()}</p>
    <KnowledgeField label={m.knowledge_extraction_model()}><KnowledgeSelect disabled={mutation.isPending} value={profileId} onValueChange={picked => setProfileId(picked)}><KnowledgeOption value="">{m.knowledge_choose_model()}</KnowledgeOption>{profiles.data?.items.filter(profile => profile.purpose === 'extraction' && !profile.retiredAt && !profile.version.credentialRevoked).map(profile => <KnowledgeOption key={profile.headVersionId} value={profile.headVersionId}>{profile.version.model} · {m.knowledge_version_label({ version: profile.revision })}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
    <details className="min-w-0 rounded-md border p-3"><summary className="cursor-pointer text-sm">{m.knowledge_extraction_catalog_choose({ count: concepts.length })}</summary><p className="text-xs text-muted-foreground">{m.knowledge_extraction_catalog_hint()}</p><KnowledgeEntityPicker label={m.knowledge_extraction_catalog_search()} kind="concept" disabled={mutation.isPending} onSelect={item => { setError(undefined); setConcepts(current => { if (current.length >= 50 && !current.some(concept => concept.entityId === item.id)) return current; return [...current.filter(concept => concept.entityId !== item.id), { entityId: item.id, versionId: item.headVersionId, expectedRevision: item.revision, title: item.title }] }) }} />
      <ul className="m-0 grid list-none gap-2 p-0">{concepts.map(concept => <li className="flex min-w-0 items-center justify-between gap-2 border-t pt-2 text-sm" key={concept.entityId}><span className="break-words">{concept.title} · {m.knowledge_extraction_catalog_revision({ revision: concept.expectedRevision })}</span><Button size="sm" variant="ghost" disabled={mutation.isPending} aria-label={m.knowledge_extraction_catalog_remove({ title: concept.title })} onClick={() => { setError(undefined); setConcepts(current => current.filter(item => item.entityId !== concept.entityId)) }}>{m.knowledge_remove()}</Button></li>)}</ul>
    </details>
    {preview.data && !preview.isPlaceholderData ? <><KnowledgeExtractionCatalog catalog={preview.data.catalog} /><p className="m-0 text-xs text-muted-foreground">{m.knowledge_extraction_catalog_budget({ count: preview.data.maxPlannedInputTokens, limit: preview.data.maxInputTokens })}</p></> : null}
    {preview.data ? <p className="m-0 text-sm" role="status">{m.knowledge_extraction_estimate({ count: preview.data.windowCount, cost: knowledgeUsd(preview.data.maxCostUsd), batch: preview.data.request.expectedLatestBatch + 1 })}</p> : preview.isFetching ? <p>{m.knowledge_loading()}</p> : null}
    <KnowledgeError error={error ?? profiles.error ?? preview.error} retry={() => { void profiles.refetch(); if (profileId) void preview.refetch() }} />
    <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={mutation.isPending} onClick={onClose}>{m.knowledge_cancel()}</Button><Button disabled={!preview.data || preview.isFetching || preview.isPlaceholderData || Boolean(preview.error) || mutation.isPending} onClick={() => void start()}>{mutation.isPending ? m.knowledge_saving() : m.knowledge_start_extraction()}</Button></div>
  </section>
}
