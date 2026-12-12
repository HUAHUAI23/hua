import { useEffect, useRef, useState } from 'react'
import type { KnowledgeBase, KnowledgeDocumentVersion, KnowledgeEntityDetail } from '@mina/contracts/modules/knowledge'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation } from '../hooks/use-knowledge'
import { KnowledgeEntryForm, newKnowledgeContent } from './KnowledgeEntryForm'

export type KnowledgeSourceEntrySelection = { source: KnowledgeDocumentVersion; spanId: string; baseId: string }
export function KnowledgeEntryFromSource({ selection, bases, onClose, onSaved, onDiscardNavigation = onClose, showPassage = true }: { selection: KnowledgeSourceEntrySelection; bases: KnowledgeBase[]; onClose(): void; onSaved(entry: KnowledgeEntityDetail): void; onDiscardNavigation?(): void; showPassage?: boolean }) {
  const m = useMessages(), heading = useRef<HTMLHeadingElement>(null)
  const mutation = useKnowledgeMutation(knowledgeApi.createEntity)
  // Capture the selected immutable source once. Query invalidation and a newer
  // document head must never replace the curator's evidence or local form.
  const [draft] = useState(() => {
    const span = selection.source.spans.find(span => span.id === selection.spanId)!
    const base = bases.find(base => base.id === selection.baseId)
    const content = newKnowledgeContent()
    return { span, initial: { primaryBaseId: selection.baseId, kind: 'method' as const, content: { ...content, applicability: { ...content.applicability, stages: base?.content.enabledStages ?? content.applicability.stages }, provenanceKind: 'documented' as const, sources: [{ spanId: span.id, role: 'support' as const }] } },
      sources: [{ ...span, documentId: selection.source.documentId, documentTitle: selection.source.title, sourceMetadata: selection.source.sourceMetadata }],
    }
  })
  useEffect(() => { heading.current?.focus({ preventScroll: true }); heading.current?.scrollIntoView({ block: 'start' }) }, [])
  return <section aria-label={m.knowledge_entry_from_source()} className="grid min-w-0 gap-4 rounded-md border p-4"><h2 ref={heading} tabIndex={-1} className="m-0 scroll-mt-4 text-base font-medium">{m.knowledge_entry_from_source()}</h2><p className="m-0 text-sm text-muted-foreground">{m.knowledge_entry_from_source_hint()}</p>
    <div className={`grid min-w-0 items-start gap-4 ${showPassage ? 'lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]' : ''}`}>{showPassage ? <aside aria-label={m.knowledge_selected_source_passage()} className="grid min-w-0 gap-2 rounded-md border bg-muted p-3 lg:sticky lg:top-4"><h3 className="m-0 break-words text-sm font-medium">{selection.source.title} · {m.knowledge_version_label({ version: selection.source.version })}</h3><p className="m-0 text-xs text-muted-foreground">{m.knowledge_evidence_range({ start: draft.span.charStart, end: draft.span.charEnd })}</p>{draft.span.headingPath.length ? <p className="m-0 break-words text-xs">{draft.span.headingPath.join(' / ')}</p> : null}<blockquote className="m-0 max-h-96 overflow-auto whitespace-pre-wrap break-words text-sm">{draft.span.quote}</blockquote></aside> : null}
      <div className="min-w-0"><KnowledgeEntryForm initial={draft.initial} initialSources={draft.sources} bases={bases} editing={false} onClose={onClose} onDiscardNavigation={onDiscardNavigation} onSave={async value => { const entry = await mutation.mutateAsync(value); onSaved(entry) }} /></div>
    </div>
  </section>
}
