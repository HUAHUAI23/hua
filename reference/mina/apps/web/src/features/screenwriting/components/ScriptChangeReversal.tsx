import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ReverseScriptChange, ReverseScriptChangeResponse } from '@mina/contracts/modules/screenwriting'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import { Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { RadioGroup, RadioGroupItem } from '@mina/ui/components/radio-group'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { screenwritingClient } from '../api/screenwriting.client'
import { refreshScreenwritingExceptBodies } from '../domain/script-refresh'
import { DocumentDiffViewer } from '../../documents/components/DocumentDiffViewer'

/** The selection button confirms a batch. Only overlapping later edits need another decision. */
export function ScriptChangeReversal({ documentId, input, disabled = false, onCancel, onApplied }: {
  documentId: string; input: ReverseScriptChange; disabled?: boolean; onCancel(): void
  onApplied(result: ReverseScriptChangeResponse, request: ReverseScriptChange): void
}) {
  const m = useMessages()
  const client = useQueryClient()
  const [resolutions, setResolutions] = useState<ReverseScriptChange['resolutions']>({})
  const autoApplied = useRef(false)
  const preview = useMutation({ mutationFn: (request: ReverseScriptChange) => screenwritingClient.documents.reverseChange(documentId, request) })
  const apply = useMutation({ mutationFn: (request: ReverseScriptChange) => screenwritingClient.documents.reverseChange(documentId, request, true),
    onSuccess: (result, request) => {
      if (result.unresolved) return
      void refreshScreenwritingExceptBodies(client)
      onApplied(result, request)
    } })
  useEffect(() => { preview.mutate(input) }, [documentId, input])
  useEffect(() => {
    // Use the exact preview request, including its version guard. Never retry a write automatically.
    if (disabled || !preview.isSuccess || preview.data.conflicts.length || preview.data.unresolved || autoApplied.current) return
    autoApplied.current = true
    apply.mutate(preview.variables)
  }, [disabled, preview.isSuccess, preview.data, preview.variables])
  const result = apply.data?.unresolved ? apply.data : preview.data
  const diff = useMemo(() => result ? computeDocumentDiff({ before: result.currentContent, after: result.content, fromVersion: 0, toVersion: 1 }) : undefined, [result])
  const busy = preview.isPending || apply.isPending
  const unresolved = result?.conflicts.some(conflict => !resolutions[conflict.id])
  const reviewed = JSON.stringify(preview.variables?.resolutions ?? {}) === JSON.stringify(resolutions)
  const undo = input.direction === 'undo'
  return <div className="flex min-h-0 flex-1 flex-col" aria-busy={busy}>
    <header className="flex flex-none flex-wrap items-center gap-2 border-b border-border px-4 py-2">
      <h2 className="m-0 flex-1 text-sm font-semibold">{undo ? m.script_review_undo_title() : m.script_review_redo_title()}</h2>
      <Button variant="ghost" disabled={busy} onClick={onCancel}>{m.script_workbench_cancel()}</Button>
      {result?.conflicts.length ? <>
        <Button variant="outline" disabled={busy || disabled || unresolved} onClick={() => { apply.reset(); preview.mutate({ ...input, resolutions }) }}>{m.script_review_preview_resolved()}</Button>
        <Button disabled={busy || disabled || unresolved || !reviewed || Boolean(preview.error)} onClick={() => apply.mutate({ ...input, resolutions })}>{undo ? m.script_review_confirm_undo() : m.script_review_confirm_redo()}</Button>
      </> : null}
    </header>
    {preview.error || apply.error ? <p role="alert" className="px-4 text-sm text-destructive">{getErrorMessage(preview.error ?? apply.error)}</p> : null}
    {busy ? <p role="status" className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground"><Loader2 aria-hidden="true" className="size-4 motion-safe:animate-spin" />{preview.isPending ? m.script_review_checking() : undo ? m.script_review_undoing() : m.script_review_redoing()}</p> : null}
    {result?.conflicts.length ? <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <p className="text-sm">{m.script_review_conflict_hint()}</p>
      {result.conflicts.map((conflict, index) => <fieldset key={conflict.id} className="mb-4 min-w-0 border-0 border-t border-border p-0 pt-3">
        <legend className="text-sm font-medium">{m.script_review_conflict_number({ number: index + 1 })}</legend>
        <RadioGroup className="gap-3 md:grid-cols-2" value={resolutions[conflict.id] ?? ''} disabled={busy || disabled} onValueChange={choice => { if (choice === 'current' || choice === 'reversal') setResolutions(value => ({ ...value, [conflict.id]: choice })) }}>
          {(['current', 'reversal'] as const).map(choice => <label key={choice} className="grid min-w-0 content-start gap-2 text-sm">
          <span className="flex items-center gap-2"><RadioGroupItem value={choice} />
            {choice === 'current' ? m.script_review_keep_current() : undo ? m.script_review_restore_before() : m.script_review_redo_change()}</span>
          <span className="select-text whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-caption leading-6">{(choice === 'current' ? conflict.currentText : conflict.proposedText) || m.script_review_empty_text()}</span>
        </label>)}</RadioGroup>
      </fieldset>)}
      {reviewed && diff ? <div className="flex min-h-80 flex-col border-t border-border pt-3"><DocumentDiffViewer diff={diff} beforeContent={result.currentContent} afterContent={result.content} /></div> : null}
    </div> : diff ? <DocumentDiffViewer diff={diff} beforeContent={result!.currentContent} afterContent={result!.content} /> : null}
  </div>
}
