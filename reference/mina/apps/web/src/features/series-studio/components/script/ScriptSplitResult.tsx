import { useMemo, useRef, type ReactNode } from 'react'
import type { ScriptBatchListItem } from '@mina/contracts/modules/series/script-batch'
import { ListTree } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import type { ScriptEditorHandle } from '@mina/editor'
import { ScriptEditor } from '../../../../components/ScriptEditor'
import { editorLabels } from '../../../../lib/editor-labels'
import { resolveScriptOutline } from '../../domain/script-outline'
import { DocumentReviewWorkspace } from './DocumentReviewWorkspace'
import { useDocumentReviewStore } from '../../store/document-review'
import { useStoryDocumentBody } from '../../hooks/use-story-document'

/** The manuscript remains the primary result; its episode plan is an optional reading view. */
export function ScriptSplitResult({ batch, batches, outlineOpen, onOutlineOpenChange }: {
  batch: ScriptBatchListItem
  batches: ReactNode
  outlineOpen: boolean
  onOutlineOpenChange(open: boolean): void
}) {
  const m = useMessages()
  const editor = useRef<ScriptEditorHandle>(null)
  // The batch list carries no body; this version's body is read once and cached.
  const body = useStoryDocumentBody(batch.document)
  const document = body.data?.id === batch.document.id ? body.data : undefined
  const content = document?.content ?? ''
  const outline = useMemo(() => resolveScriptOutline(content, batch.outline), [content, batch.outline])
  const episodes = batch.summary?.episodes ?? []
  return <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border bg-background shadow-sm">
    <header className="flex min-h-11 shrink-0 items-center gap-1 border-b border-border pr-2">
      <div className="min-w-0 flex-1">{batches}</div>
      <span className="shrink-0 rounded-full border border-border px-2 py-0.5 font-mono text-xs text-muted-foreground">v{batch.document.version}</span>
      {batch.summary?.sourceLayout ? <Button size="sm" variant="ghost" title={m.studio_reference_materials_preserved()}
        onClick={() => useDocumentReviewStore.getState().open({ documentId: batch.document.id, batchId: batch.id,
          view: 'document', toVersion: batch.summary!.sourceLayout!.sourceVersion })}>{m.studio_original_materials()}</Button> : null}
      {episodes.length ? <Button size="icon-sm" variant="ghost" aria-label={m.studio_split_result_title()} aria-pressed={outlineOpen} onClick={() => onOutlineOpenChange(!outlineOpen)}><ListTree aria-hidden="true" /></Button> : null}
      {document ? <DocumentReviewWorkspace document={document} readOnly /> : null}
    </header>
    <div className="flex min-h-0 flex-1">
      {outlineOpen && outline.length > 0 ? <nav aria-label={m.studio_split_result_title()} data-testid="studio-split-outline" className="w-44 shrink-0 overflow-y-auto border-r border-border p-2 lg:w-52">
        {outline.map((entry, index) => <button key={`${entry.offset}:${index}`} type="button" className={`block w-full rounded-md py-2 pr-2 text-left text-xs leading-5 hover:bg-accent ${entry.level === 'episode' ? 'pl-2 font-medium' : 'pl-4 text-muted-foreground'}`}
          onClick={() => editor.current?.scrollToOffset(entry.offset)}>{entry.title}</button>)}
      </nav> : null}
      <div data-testid="studio-script-source" className="min-h-0 min-w-0 flex-1 overflow-hidden [&_[data-script-toolbar]]:hidden">
        {document ? <ScriptEditor key={batch.id} ref={editor} content={content} format="free" readOnly labels={editorLabels(m)} ariaLabel={batch.label} /> : null}
      </div>
    </div>
  </section>
}
