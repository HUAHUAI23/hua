import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Loader2, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { getStyleHistory, restoreStyleProfile } from '../../api/style-profile.client'
import { draftFrom, styleDocumentText } from '../../domain/style-document'
import { styleFieldLabels } from './style-labels'
import { DocumentDiffViewer } from '../../../documents/components/DocumentDiffViewer'

export function StyleHistoryDialog({ scope, open, version, currentVersion, disabled = false, onOpenChange, onRestored }: { scope: AssetScope; open: boolean; version?: number; currentVersion?: number; disabled?: boolean; onOpenChange(open: boolean): void; onRestored?(version: number): void }) {
  const m = useMessages(), labels = styleFieldLabels(m), client = useQueryClient()
  const [selected, setSelected] = useState<number>(), [showText, setShowText] = useState(false), [restoreOpen, setRestoreOpen] = useState(false)
  const query = useQuery({ queryKey: ['style-history', scope.type, scope.id], queryFn: () => getStyleHistory(scope), enabled: open, staleTime: 0 })
  const restore = useMutation({ mutationFn: (sourceVersion: number) => restoreStyleProfile(scope, { sourceVersion, expectedVersion: currentVersion ?? 0 }), onSuccess: (response, sourceVersion) => { setRestoreOpen(false); void query.refetch(); void client.invalidateQueries({ queryKey: ['style-history', scope.type, scope.id] }); toast.success(m.studio_style_restored()); onRestored?.(response.item?.version ?? sourceVersion); }, onError: error => { setRestoreOpen(false); toast.error(getErrorMessage(error, m.studio_style_save_conflict())) } })
  const target = selected ?? version
  const revision = target === undefined ? query.data?.items[0] : query.data?.items.find(item => item.version === target)
  const before = revision?.before ? styleDocumentText(draftFrom(revision.before), labels) : ''
  const after = revision ? styleDocumentText(draftFrom(revision.after), labels) : ''
  const diff = computeDocumentDiff({ before, after, fromVersion: revision?.before ? Math.max(0, revision.version - 1) : 0, toVersion: revision?.version ?? 1 })
  const actors = { ai: m.studio_style_actor_ai(), human: m.studio_style_actor_human(), system: m.studio_style_actor_system() }
  const instruction = revision?.instruction
  const templateSource = instruction?.match(/^style-library-template:(.+)$/)
  const legacyTemplateSource = instruction?.match(/^style-library:[\w-]+$/)
  const restoreSource = instruction?.match(/^style-restore:(\d+)$/)
  const instructionLabel = templateSource
    ? m.studio_style_template_source({ name: templateSource[1] ?? '' })
    : legacyTemplateSource ? m.studio_style_template_source_legacy() : restoreSource ? m.studio_style_restore_source({ version: restoreSource[1] ?? '' }) : instruction
  return <Dialog open={open} onOpenChange={value => { if (!value) { setSelected(undefined); setShowText(false) } onOpenChange(value) }}>
    <DialogContent aria-describedby={undefined} className="flex h-[min(800px,calc(100dvh-24px))] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
      <DialogHeader className="border-b border-border px-5 py-4"><DialogTitle>{m.studio_style_history()}</DialogTitle></DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav aria-label={m.studio_style_history()} className="flex max-h-36 shrink-0 gap-1 overflow-auto border-b border-border bg-muted/20 p-2 sm:max-h-none sm:w-60 sm:flex-col sm:border-r sm:border-b-0">
          {query.data?.items.map(item => <button key={item.id} type="button" aria-current={revision?.id === item.id ? 'true' : undefined} onClick={() => { setSelected(item.version); setShowText(false) }}
            className={`min-w-44 shrink-0 rounded-sm border-l-2 px-3 py-2.5 text-left text-xs leading-5 transition-colors hover:bg-accent sm:min-w-0 ${revision?.id === item.id ? 'border-primary bg-accent/70' : 'border-transparent'}`}>
            <span className="flex items-center justify-between gap-2"><span className="font-mono font-semibold tabular-nums">v{item.version}</span><span className="text-muted-foreground">{actors[item.actor]}</span></span>
            <span className="mt-1 block line-clamp-2 font-medium">{item.baseline ? m.studio_style_current_snapshot() : item.changed.map(field => labels[field]).join('、')}</span>
            <span className="mt-1 block text-muted-foreground">{new Date(item.createdAt).toLocaleString()}</span>
          </button>)}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {query.isPending ? <p className="p-5 text-sm text-muted-foreground">{m.studio_loading()}</p> : query.isError ? <div role="alert" className="p-5"><p>{m.studio_load_failed()}</p><Button onClick={() => void query.refetch()}>{m.studio_reload()}</Button></div> : revision ? <>
            <div className="shrink-0 border-b border-border px-5 py-4 text-xs leading-5 text-muted-foreground">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
                <div className="grid min-w-0 gap-1">
                  <p className="m-0 font-medium text-foreground">{revision.baseline ? `v${revision.version} · ${m.studio_style_current_snapshot()}` : `v${revision.before ? Math.max(0, revision.version - 1) : 0} → v${revision.version}`}</p>
                  {revision.baseline ? <p className="m-0">{m.studio_style_baseline_hint()}</p> : instructionLabel ? <p className="m-0 whitespace-pre-wrap">{instructionLabel}</p> : null}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {!revision.baseline ? <div aria-label={m.studio_style_history()} className="flex items-center rounded-md bg-muted p-0.5" role="group">
                    <Button size="xs" variant={!showText ? 'secondary' : 'ghost'} onClick={() => setShowText(false)}>{m.studio_view_turn_changes()}</Button>
                    <Button size="xs" variant={showText ? 'secondary' : 'ghost'} onClick={() => setShowText(true)}>{m.studio_style_full_text()}</Button>
                  </div> : null}
                  {revision.version !== currentVersion ? <Button className="shrink-0" size="sm" variant="outline" disabled={disabled || currentVersion === undefined || restore.isPending} onClick={() => setRestoreOpen(true)}>{restore.isPending ? <Loader2 aria-hidden className="animate-spin" /> : <RotateCcw aria-hidden />}{m.studio_style_restore()}</Button> : null}
                </div>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{revision.baseline || showText
              ? <pre data-testid="style-history-text" className="whitespace-pre-wrap break-words p-5 font-mono text-sm leading-7">{after}</pre>
              : <DocumentDiffViewer diff={diff} beforeContent={before} afterContent={after} />}</div>
          </> : <p className="p-5 text-sm text-muted-foreground">{target !== undefined ? m.studio_style_revision_unavailable() : m.studio_style_history_empty()}</p>}
        </div>
      </div>
    </DialogContent>
    <AlertDialog open={restoreOpen} onOpenChange={value => { if (!restore.isPending) setRestoreOpen(value) }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{m.studio_style_restore_confirm_title()}</AlertDialogTitle><AlertDialogDescription>{m.studio_style_restore_confirm_body({ version: revision?.version ?? 0 })}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={restore.isPending}>{m.common_cancel()}</AlertDialogCancel><AlertDialogAction disabled={restore.isPending || !revision} onClick={event => { event.preventDefault(); if (revision) restore.mutate(revision.version) }}>{restore.isPending ? <Loader2 aria-hidden className="animate-spin" /> : <RotateCcw aria-hidden />}{restore.isPending ? m.studio_style_restoring() : m.studio_style_restore()}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </Dialog>
}
