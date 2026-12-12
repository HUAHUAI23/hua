import type { KnowledgeExtractionCatalog as Catalog } from '@mina/contracts/modules/knowledge'
import { Link } from '@tanstack/react-router'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeLabel } from './KnowledgeShared'

export function KnowledgeExtractionCatalog({ catalog }: { catalog: Catalog }) {
  const m = useMessages()
  return <details className="min-w-0 rounded-md border p-3 text-sm"><summary className="cursor-pointer">{m.knowledge_extraction_catalog_snapshot({ count: catalog.length })}</summary><p className="text-xs text-muted-foreground">{m.knowledge_extraction_catalog_fixed()}</p>{catalog.length ? <ul className="m-0 grid list-none gap-3 p-0">{catalog.map(concept => <li key={concept.key} className="grid min-w-0 gap-1 break-words border-t pt-2"><Link className="underline" to="/admin/knowledge/entries" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'all', entry: concept.entityId, version: concept.versionId }}>{concept.title} · {m.knowledge_version_label({ version: concept.version })}</Link><span>{concept.base.name} · {concept.stages.map(stage => knowledgeLabel(m, stage)).join(', ')}</span>{concept.aliases.length ? <span>{m.knowledge_aliases()}: {concept.aliases.join(', ')}</span> : null}<p className="m-0 whitespace-pre-wrap">{concept.summary}</p></li>)}</ul> : <p className="m-0">{m.knowledge_extraction_catalog_empty()}</p>}</details>
}
