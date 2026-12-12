import { useState } from 'react'
import type { KnowledgeImportCandidate } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { useMessages } from '../../../../app/i18n-provider'
import { useDebouncedFilter } from '../../hooks/use-debounced-filter'
import { useKnowledgeQuery } from '../hooks/use-knowledge'
import { knowledgeApi } from '../api/knowledge.client'
import { KnowledgeError, KnowledgeField, knowledgeLabel } from './KnowledgeShared'
export const candidateTitle = (candidate: KnowledgeImportCandidate) => candidate.proposal?.kind === 'entity' ? candidate.proposal.content.title : candidate.proposal?.kind === 'relation' ? candidate.proposal.rationale : candidate.temporaryKey
export function KnowledgeCandidatePicker({ importId, label, selectedKey, onChange }: { importId: string; label: string; selectedKey: string; onChange(candidate: KnowledgeImportCandidate): void }) {
  const m = useMessages(), [q, setQ] = useState(''), [page, setPage] = useState(1), debounced = useDebouncedFilter(q)
  const candidates = useKnowledgeQuery(['candidates', importId, 'picker', debounced, page], signal => knowledgeApi.candidates(importId, { q: debounced, kind: 'entity', page, pageSize: 10 }, signal), true, true)
  return <section className="grid min-w-0 gap-2 rounded-md border p-3"><KnowledgeField label={label}><Input value={q} onChange={event => { setQ(event.target.value); setPage(1) }} /></KnowledgeField><p className="m-0 break-all text-xs text-muted-foreground">{selectedKey || m.knowledge_none()}</p><KnowledgeError error={candidates.error} />
    {candidates.data?.items.filter(candidate => candidate.decision !== 'rejected' && candidate.proposal?.kind === 'entity').map(candidate => <Button className="h-auto justify-start whitespace-normal py-2 text-left" key={candidate.id} type="button" variant={selectedKey === candidate.temporaryKey ? 'secondary' : 'outline'} onClick={() => onChange(candidate)}>{candidateTitle(candidate)} · {candidate.proposal?.kind === 'entity' ? knowledgeLabel(m, candidate.proposal.entityKind) : ''} · {candidate.temporaryKey}</Button>)}
    <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={page <= 1 || candidates.isFetching} onClick={() => setPage(page - 1)}>{m.knowledge_previous()}</Button><span className="text-sm">{page}</span><Button type="button" variant="outline" disabled={page * 10 >= (candidates.data?.total ?? 0) || candidates.isFetching} onClick={() => setPage(page + 1)}>{m.knowledge_next()}</Button></div>
  </section>
}
