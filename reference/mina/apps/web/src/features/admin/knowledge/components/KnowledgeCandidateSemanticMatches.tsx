import { useState } from 'react'
import type { KnowledgeImportCandidate, KnowledgeLabResult } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeQuery } from '../hooks/use-knowledge'
import { emptyLabFacts } from './KnowledgeLabFactsForm'
import { KnowledgeError, KnowledgeField, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'

/** Suggestions use the production embedding space and retain the exact indexed
 * version. Selecting one only opens the existing explicit comparison workflow. */
export function KnowledgeCandidateSemanticMatches({ candidate, disabled, select }: { candidate: KnowledgeImportCandidate; disabled: boolean; select(value: { id: string; title: string }): void }) {
  const m = useMessages(), [page, setPage] = useState(1), [releaseId, setReleaseId] = useState(''), [running, setRunning] = useState(false), [result, setResult] = useState<KnowledgeLabResult>(), [items, setItems] = useState<{ id: string; title: string; indexedVersionId: string; headChanged: boolean }[]>([]), [error, setError] = useState<unknown>()
  const releases = useKnowledgeQuery(['releases', 'candidate-similarity', page], signal => knowledgeApi.releases(page, signal)), release = useKnowledgeQuery(['release', releaseId], signal => knowledgeApi.release(releaseId, signal), Boolean(releaseId)), build = release.data?.builds.find(item => item.status === 'succeeded' && item.embeddingSpaceId)
  const run = async () => {
    if (candidate.proposal?.kind !== 'entity' || !build) return
    setRunning(true); setError(undefined); setResult(undefined); setItems([])
    try {
      const proposal = candidate.proposal, stage = proposal.content.applicability.stages[0]!, controller = new AbortController()
      const result = await knowledgeApi.runLab({ releaseId, buildId: build.id, availableTokens: 16000, facts: { ...emptyLabFacts, targetKey: `candidate:${candidate.id}:${candidate.revision}`, chainKey: 'knowledge.candidate_similarity', stage, instruction: [proposal.content.title, ...proposal.content.aliases].join(' '), sourceText: JSON.stringify({ summary: proposal.content.summary, content: proposal.content.content, projections: proposal.content.projections }), modelId: { value: proposal.content.applicability.modelIds.length === 1 ? proposal.content.applicability.modelIds[0]! : null, source: 'persisted_source' } } })
      const ranked = result.items.filter(item => typeof item.score === 'object' && item.score !== null && 'vector' in item.score && Number(item.score.vector) > 0).sort((a, b) => Number((a.score as { vector: number }).vector) - Number((b.score as { vector: number }).vector))
      const unique = [...new Map(ranked.map(item => [item.entityId, item])).values()].slice(0, 10)
      const rows = await Promise.all(unique.map(async item => { const entity = await knowledgeApi.entity(item.entityId, controller.signal); return entity.kind === proposal.entityKind && !entity.archivedAt && !entity.mergedIntoId ? { id: entity.id, title: item.title, indexedVersionId: item.entityVersionId, headChanged: entity.headVersionId !== item.entityVersionId } : null }))
      setItems(rows.filter((item): item is NonNullable<typeof item> => item !== null)); setResult(result)
    } catch (error) { setError(error) } finally { setRunning(false) }
  }
  return <section className="grid min-w-0 gap-2 rounded-md border p-3" aria-label={m.knowledge_semantic_matches()}><h4 className="m-0 text-sm font-medium">{m.knowledge_semantic_matches()}</h4><p className="m-0 text-xs text-muted-foreground">{m.knowledge_semantic_matches_hint()}</p><KnowledgeError error={error ?? releases.error ?? release.error} />
    <KnowledgeField label={m.knowledge_lab_release()}><KnowledgeSelect disabled={disabled || running} value={releaseId} onValueChange={picked => { setReleaseId(picked); setItems([]); setResult(undefined) }}><KnowledgeOption value="">—</KnowledgeOption>{releaseId && !releases.data?.items.some(item => item.id === releaseId) ? <KnowledgeOption value={releaseId}>{releaseId}</KnowledgeOption> : null}{releases.data?.items.filter(item => item.status === 'ready').map(item => <KnowledgeOption key={item.id} value={item.id}>#{item.sequence} · {item.id}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField>
    <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" disabled={page <= 1 || running} onClick={() => setPage(page - 1)}>{m.knowledge_previous()}</Button><Button type="button" size="sm" variant="outline" disabled={page * 25 >= (releases.data?.total ?? 0) || running} onClick={() => setPage(page + 1)}>{m.knowledge_next()}</Button><Button type="button" size="sm" disabled={disabled || running || !build} onClick={() => void run()}>{m.knowledge_semantic_run()}</Button></div>
    {release.data && !build ? <p className="m-0 text-xs">{m.knowledge_semantic_requires_index()}</p> : null}{result?.snapshot.degradedReason ? <p role="alert" className="m-0 text-xs">{result.snapshot.degradedReason}</p> : result && !items.length ? <p className="m-0 text-xs">{m.knowledge_update_no_matches()}</p> : null}
    {items.map(item => <button type="button" key={item.id} disabled={disabled || running} className="grid min-w-0 gap-1 rounded-md border p-2 text-left hover:bg-accent" onClick={() => select({ id: item.id, title: item.title })}><span>{item.title}</span><span className="break-all text-xs text-muted-foreground">{item.indexedVersionId}</span>{item.headChanged ? <span className="text-xs">{m.knowledge_semantic_head_changed()}</span> : null}</button>)}
  </section>
}
