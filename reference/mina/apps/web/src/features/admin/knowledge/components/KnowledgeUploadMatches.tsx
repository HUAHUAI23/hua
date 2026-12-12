import { Link } from '@tanstack/react-router'
import type { KnowledgeUploadMatch, KnowledgeUploadPreview } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'

export function KnowledgeUploadMatches({ preview, canSelect, onSelect, onPage }: { preview: KnowledgeUploadPreview; canSelect: boolean; onSelect(match: KnowledgeUploadMatch): void; onPage(page: number): void }) {
  const m = useMessages()
  return <section aria-label={m.knowledge_upload_duplicates()} className="grid min-w-0 gap-3 rounded-md border p-3">
    <h3 className="m-0 text-sm font-medium">{m.knowledge_upload_duplicates()}</h3>
    <p className="m-0 text-sm" role="status">{preview.total ? m.knowledge_upload_duplicates_found({ count: preview.total }) : m.knowledge_upload_duplicates_none()}</p>
    <p className="m-0 text-xs text-muted-foreground">{m.knowledge_upload_duplicates_hint()}</p>
    {preview.items.map(match => <article key={match.document.id} className="grid min-w-0 gap-2 rounded-md border p-3 text-sm">
      <h4 className="m-0 break-words font-medium">{match.document.title}</h4>
      <p className="m-0 break-words">{match.base.name} · {m.knowledge_version_label({ version: match.version.version })}: {match.version.title}</p>
      <p className="m-0">{m.knowledge_upload_current_revision({ revision: match.document.revision })}</p>
      <p className="m-0 break-words">{match.version.sourceMetadata.author} · {match.version.sourceMetadata.source} · {match.version.sourceMetadata.declaredDate}</p>
      <p className="m-0 max-h-32 overflow-auto whitespace-pre-wrap break-words">{match.version.sourceMetadata.usageNotes}</p>
      {match.document.archivedAt || match.base.archivedAt ? <p className="m-0 text-muted-foreground">{m.knowledge_archived()}</p> : null}
      <Link className="w-fit underline" target="_blank" rel="noopener noreferrer" to="/admin/knowledge/imports" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'all', view: 'sources', document: match.document.id, version: match.version.id }}>{m.knowledge_upload_open_match()}</Link>
      {canSelect ? <Button type="button" variant="outline" className="h-auto min-h-8 w-fit whitespace-normal" disabled={Boolean(match.document.archivedAt || match.base.archivedAt)} onClick={() => onSelect(match)}>{m.knowledge_upload_link_version()}</Button> : null}
    </article>)}
    {preview.total > preview.pageSize ? <div className="flex flex-wrap items-center gap-3"><Button type="button" variant="outline" disabled={preview.page <= 1} onClick={() => onPage(preview.page - 1)}>{m.knowledge_previous()}</Button><span className="text-sm">{preview.page} / {Math.ceil(preview.total / preview.pageSize)}</span><Button type="button" variant="outline" disabled={preview.page * preview.pageSize >= preview.total} onClick={() => onPage(preview.page + 1)}>{m.knowledge_next()}</Button></div> : null}
  </section>
}
