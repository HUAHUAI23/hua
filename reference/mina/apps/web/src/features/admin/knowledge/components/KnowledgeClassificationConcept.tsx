import type { KnowledgeClassifyCandidate } from '@mina/contracts/modules/knowledge'
import { Link } from '@tanstack/react-router'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeEntityPicker } from './KnowledgeEntityPicker'
import { KnowledgeError, knowledgeLabel } from './KnowledgeShared'

export type KnowledgeClassificationChoice = KnowledgeClassifyCandidate['concept'] & { title: string }
export function KnowledgeClassificationConcept({ selected, onSelect }: { selected: KnowledgeClassificationChoice | null; onSelect(value: KnowledgeClassificationChoice): void }) {
  const m = useMessages()
  const version = useKnowledgeQuery(['classification-concept-version', selected?.entityId, selected?.versionId], signal => knowledgeApi.entityVersion(selected!.entityId, selected!.versionId, signal), Boolean(selected))
  return <section className="grid min-w-0 gap-2"><KnowledgeEntityPicker label={m.knowledge_classification_concept()} kind="concept" {...(selected ? { selected } : {})} onSelect={item => onSelect({ entityId: item.id, versionId: item.headVersionId, expectedRevision: item.revision, title: item.title })} />
    <KnowledgeError error={version.error} retry={() => void version.refetch()} />{selected && version.data ? <div className="grid gap-2 rounded-md border p-3 text-sm"><Link className="underline" to="/admin/knowledge/entries" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'all', entry: selected.entityId, version: selected.versionId }}>{version.data.content.title} · {m.knowledge_version_label({ version: version.data.version })} · {knowledgeLabel(m, version.data.reviewState)}</Link><p className="m-0 whitespace-pre-wrap">{version.data.content.summary}</p><p className="m-0 text-xs text-muted-foreground">{m.knowledge_classification_fixed()}</p></div> : null}
  </section>
}
