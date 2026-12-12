import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import type { ScriptDocumentProposal, ScriptEpisode, ScriptRevisionDocumentState, ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Item, ItemGroup } from '@mina/ui/components/item'
import { Label } from '@mina/ui/components/label'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Textarea } from '@mina/ui/components/textarea'
import { Toggle } from '@mina/ui/components/toggle'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { DocumentDiffViewer } from '../../documents/components/DocumentDiffViewer'
import { scriptDocumentLabel } from '../domain/document-presentation'
import { byEpisodeOrder } from '../domain/revision-presentation'
import { useDocumentActions, useScriptDocumentBody } from '../hooks/use-screenwriting'
import { PrimaryAction, QuietAction, StatusDot, type StatusTone } from './revision-ui'

type SyncStatus = 'waiting' | 'running' | 'ready' | 'unchanged' | 'accepted' | 'kept' | 'rejected' | 'failed'
type SyncItem = { documentId: string; status: SyncStatus; proposal?: ScriptDocumentProposal | undefined; error?: string | undefined }
const PRESETS = ['keep_dialogue', 'setups', 'hooks'] as const
/** Preset chips: quiet until chosen, then ink text on the hover tone; no check marks. */
export const presetChipClassName = 'font-normal text-muted-foreground data-[state=on]:border-foreground-quaternary data-[state=on]:bg-accent data-[state=on]:text-foreground'

/**
 * Carries adopted upstream changes into the stage's manuscripts: choose which,
 * add guidance if any, then review each draft. Nothing lands until accepted.
 */
export function ScriptSyncDialog({ open, onOpenChange, scriptId, stale, documents, episodes }: {
  open: boolean
  onOpenChange(open: boolean): void
  scriptId: string
  stale: readonly ScriptRevisionDocumentState[]
  documents: readonly ScriptDocumentSummary[]
  episodes: readonly ScriptEpisode[]
}) {
  const m = useMessages()
  const actions = useDocumentActions(scriptId)
  const ordered = useMemo(() => stale.flatMap(state => documents.filter(document => document.id === state.id)).sort(byEpisodeOrder(episodes)), [stale, documents, episodes])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [presets, setPresets] = useState<Set<(typeof PRESETS)[number]>>(new Set())
  const [note, setNote] = useState('')
  const [items, setItems] = useState<SyncItem[]>([])
  const [active, setActive] = useState<string>()
  // Only a request in flight holds the dialog open; waiting on the author's decision does not.
  const running = items.some(item => item.status === 'running')
  const reviewing = items.length > 0
  const choose = new Set(ordered.filter(document => selected.has(document.id)).map(document => document.id))
  const label = (id: string) => { const document = documents.find(item => item.id === id); return document ? scriptDocumentLabel(m, document, episodes) : id }
  const presetLabel = (preset: (typeof PRESETS)[number]) => preset === 'keep_dialogue' ? m.script_sync_preset_keep_dialogue()
    : preset === 'setups' ? m.script_sync_preset_setups() : m.script_sync_preset_hooks()
  const update = (documentId: string, patch: Partial<SyncItem>) => setItems(current => current.map(item => item.documentId === documentId ? { ...item, ...patch } : item))

  const orderedRef = useRef(ordered)
  orderedRef.current = ordered
  // Each opening starts from everything that needs syncing, all selected.
  useEffect(() => {
    if (!open) return
    setItems([]); setActive(undefined); setSelected(new Set(orderedRef.current.map(document => document.id))); setPresets(new Set()); setNote('')
  }, [open])
  const instruction = [...[...presets].map(presetLabel), note.trim()].filter(Boolean).join('\n')
  // A manuscript with a draft waits for the author's decision before the next one syncs.
  const decisions = useRef(new Map<string, () => void>())
  const decided = (documentId: string) => { decisions.current.get(documentId)?.(); decisions.current.delete(documentId) }
  const run = useRef(0)
  const syncOne = async (documentId: string): Promise<SyncStatus> => {
    update(documentId, { status: 'running', error: undefined })
    try {
      const result = await actions.revise.mutateAsync({ documentId, purpose: 'sync', instruction })
      const status = result.proposal && result.changes ? 'ready' : 'unchanged'
      update(documentId, { status, proposal: result.proposal })
      if (status === 'ready') setActive(documentId)
      return status
    } catch (failure) { update(documentId, { status: 'failed', error: getErrorMessage(failure, m.script_workbench_action_failed()) }); return 'failed' }
  }
  // In episode order, one at a time: each manuscript syncs against the adopted text of the ones before it,
  // and one the change does not touch stops the chain there.
  const start = async () => {
    const queue = [...choose], token = ++run.current
    setItems(queue.map(documentId => ({ documentId, status: 'waiting' })))
    for (const documentId of queue) {
      // Closing the dialog ends the chain: the rest stay marked as needing sync.
      if (run.current !== token) return
      if (await syncOne(documentId) === 'ready') await new Promise<void>(resolve => decisions.current.set(documentId, resolve))
    }
  }
  const accept = async (item: SyncItem) => {
    const document = documents.find(entry => entry.id === item.documentId)
    if (!item.proposal || !document) return
    try {
      await actions.apply.mutateAsync({ documentId: document.id, proposalId: item.proposal.id, expectedCurrentVersion: item.proposal.baseVersion })
      update(item.documentId, { status: 'accepted' }); advance(item.documentId); decided(item.documentId)
    } catch (failure) { update(item.documentId, { error: getErrorMessage(failure, m.script_workbench_action_failed()) }) }
  }
  const keep = async (item: SyncItem) => {
    try {
      if (item.proposal) await actions.reject.mutateAsync({ documentId: item.documentId, proposalId: item.proposal.id })
      await actions.acknowledge.mutateAsync({ documentId: item.documentId })
      update(item.documentId, { status: 'kept' }); advance(item.documentId); decided(item.documentId)
    } catch (failure) { update(item.documentId, { error: getErrorMessage(failure, m.script_workbench_action_failed()) }) }
  }
  const reject = async (item: SyncItem) => {
    try {
      if (item.proposal) await actions.reject.mutateAsync({ documentId: item.documentId, proposalId: item.proposal.id })
      update(item.documentId, { status: 'rejected' }); advance(item.documentId); decided(item.documentId)
    } catch (failure) { update(item.documentId, { error: getErrorMessage(failure, m.script_workbench_action_failed()) }) }
  }
  const reviewable = items.filter(item => item.status === 'ready')
  const advance = (from: string) => setActive(reviewable.find(item => item.documentId !== from)?.documentId ?? from)
  const current = items.find(item => item.documentId === active)
  const position = items.findIndex(item => item.documentId === active)
  const settled = items.filter(item => !['waiting', 'running', 'ready'].includes(item.status)).length
  const decisionBusy = actions.apply.isPending || actions.reject.isPending || actions.acknowledge.isPending

  const close = (next: boolean) => {
    if (running) return
    if (!next) { run.current += 1; for (const resolve of decisions.current.values()) resolve(); decisions.current.clear() }
    onOpenChange(next)
  }
  return <Dialog open={open} onOpenChange={close}>
    <DialogContent closeLabel={m.script_sync_close()} className="flex h-[min(44rem,88dvh)] w-[calc(100%-2rem)] max-w-4xl! flex-col gap-0 overflow-hidden p-0">
      <DialogHeader className="flex-none border-b border-border px-5 py-4 pr-12 text-left">
        <DialogTitle>{m.script_sync_title()}</DialogTitle>
        <DialogDescription>{m.script_sync_description()}</DialogDescription>
      </DialogHeader>
      {!ordered.length && !reviewing ? <p className="grid flex-1 place-items-center p-8 text-sm text-muted-foreground">{m.script_sync_nothing()}</p>
        : !reviewing ? <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-h-0 overflow-y-auto overscroll-contain p-3">
            <Label className="flex min-h-8 items-center gap-2.5 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-accent">
              <Checkbox checked={choose.size === ordered.length ? true : choose.size ? 'indeterminate' : false}
                onCheckedChange={value => setSelected(value === true ? new Set(ordered.map(document => document.id)) : new Set())} />
              <span className="flex-1">{m.script_sync_select_all()}</span>
              <span className="tabular-nums">{m.script_sync_selected({ count: choose.size })}</span>
            </Label>
            <ItemGroup className="mt-1 gap-0.5" aria-label={m.script_sync_title()}>
              {ordered.map(document => {
                const reference = stale.find(state => state.id === document.id)?.stale[0]
                return <Item key={document.id} role="listitem" size="xs" className="p-0"><Label className="flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-sm font-normal hover:bg-accent">
                  <Checkbox checked={choose.has(document.id)} onCheckedChange={value => setSelected(current => {
                    const next = new Set(current); if (value === true) next.add(document.id); else next.delete(document.id); return next
                  })} />
                  <span className="min-w-0 flex-1 truncate">{scriptDocumentLabel(m, document, episodes)}</span>
                  {reference ? <span className="flex flex-none items-baseline gap-1.5 text-xs text-muted-foreground">
                    <span className="max-w-32 truncate">{reference.title}</span><span className="tabular-nums">v{reference.fromVersion} → v{reference.toVersion}</span></span> : null}
                </Label></Item>
              })}
            </ItemGroup>
          </div>
          <div className="grid content-start gap-3 border-t border-border bg-sidebar p-4 md:border-t-0 md:border-l">
            <p className="text-xs font-medium text-foreground-secondary">{m.script_sync_notes_label()}</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={m.script_sync_notes_label()}>
              {PRESETS.map(preset => <Toggle key={preset} size="sm" variant="outline" className={presetChipClassName} pressed={presets.has(preset)} onPressedChange={pressed => setPresets(current => {
                const next = new Set(current); if (pressed) next.add(preset); else next.delete(preset); return next
              })}>{presetLabel(preset)}</Toggle>)}
            </div>
            <Textarea value={note} onChange={event => setNote(event.target.value)} placeholder={m.script_sync_notes_placeholder()}
              className="min-h-24 resize-none text-caption leading-6" aria-label={m.script_sync_notes_label()} />
          </div>
        </div>
        : <div className="grid min-h-0 flex-1 md:grid-cols-[16rem_minmax(0,1fr)]">
          <nav aria-label={m.script_sync_title()} className="flex min-h-0 flex-col overflow-y-auto overscroll-contain border-b border-border bg-sidebar p-2 md:border-r md:border-b-0 max-md:max-h-48">
            {items.map(item => <Button variant="ghost" key={item.documentId} aria-current={item.documentId === active ? 'true' : undefined}
              onClick={() => setActive(item.documentId)} disabled={!item.proposal && item.status !== 'failed'}
              className={cn('h-auto min-h-9 w-full justify-start gap-2 px-2 text-left font-normal', item.documentId === active && 'bg-accent')}>
              {item.status === 'running' ? <Loader2 aria-hidden="true" className="size-3 flex-none text-foreground-quaternary motion-safe:animate-spin" /> : <StatusDot tone={statusTone[item.status]} className="mx-0.5" />}
              <span className="min-w-0 flex-1 truncate">{label(item.documentId)}</span>
              <span className="flex-none text-micro text-muted-foreground">{statusLabel(m, item.status)}</span>
            </Button>)}
            {/* Batch decisions belong with the list they act on. */}
            <div className="mt-auto grid justify-items-start gap-0.5 pt-3">
              {!running && !items.some(item => item.status === 'ready') && items.some(item => item.status === 'failed') ? <QuietAction onClick={() => setItems([])}>{m.script_sync_back()}</QuietAction> : null}
            </div>
          </nav>
          <section className="flex min-h-0 min-w-0 flex-col">
            {current?.proposal && current.status !== 'failed' ? <SyncReview item={current} document={documents.find(entry => entry.id === current.documentId)} title={label(current.documentId)}
              nav={<span className="flex items-center gap-0.5">
                <Button size="icon-sm" variant="ghost" aria-label={m.script_sync_previous()} disabled={position <= 0} onClick={() => setActive(items.slice(0, position).findLast(item => item.proposal)?.documentId ?? active)}><ChevronLeft aria-hidden="true" /></Button>
                <span className="px-1 text-xs tabular-nums text-muted-foreground">{position + 1} / {items.length}</span>
                <Button size="icon-sm" variant="ghost" aria-label={m.script_sync_next()} disabled={position >= items.length - 1} onClick={() => setActive(items.slice(position + 1).find(item => item.proposal)?.documentId ?? active)}><ChevronRight aria-hidden="true" /></Button>
              </span>} />
              : current?.status === 'failed' ? <div className="grid flex-1 content-center justify-items-center gap-3 p-8 text-center">
                <p role="alert" className="text-sm text-destructive">{current.error}</p>
                <Button variant="outline" size="sm" onClick={() => void syncOne(current.documentId)}>{m.script_sync_retry()}</Button>
              </div>
              : <p className="grid flex-1 place-items-center p-8 text-sm text-muted-foreground">{running ? <Loader2 aria-hidden="true" className="size-5 text-foreground-quaternary motion-safe:animate-spin" /> : m.script_sync_review_empty()}</p>}
            {/* One bar: progress on the left, the current decision — or closing, once all are handled — on the right. */}
            <div className="flex min-h-13 flex-none items-center gap-1 border-t border-border px-4 py-2.5">
              <span className="mr-auto text-xs tabular-nums text-muted-foreground" role="status">{m.script_sync_progress({ done: settled, total: items.length })}</span>
              {!running && settled === items.length ? <>
                <span className="px-2 text-xs text-muted-foreground">{m.script_sync_all_done()}</span>
                <PrimaryAction onClick={() => close(false)}>{m.script_sync_close()}</PrimaryAction>
              </> : current?.status === 'ready' ? <>
                <QuietAction disabled={decisionBusy} onClick={() => void reject(current)}>{m.script_revision_reject()}</QuietAction>
                <QuietAction disabled={decisionBusy} onClick={() => void keep(current)}>{m.script_revision_keep()}</QuietAction>
                <PrimaryAction pending={actions.apply.isPending} disabled={decisionBusy} onClick={() => void accept(current)}>{m.script_revision_accept_adopt()}</PrimaryAction>
              </> : current && current.status !== 'running' && current.status !== 'waiting' ? <span className="px-2 text-xs text-muted-foreground">{statusLabel(m, current.status)}</span> : null}
            </div>
          </section>
        </div>}
      {!reviewing && ordered.length ? <footer className="flex flex-none items-center justify-end gap-1 border-t border-border px-5 py-3">
        <QuietAction onClick={() => close(false)}>{m.script_revision_cancel()}</QuietAction>
        <PrimaryAction disabled={!choose.size} onClick={() => void start()}>{m.script_sync_start({ count: choose.size })}</PrimaryAction>
      </footer> : null}
    </DialogContent>
  </Dialog>
}

function SyncReview({ item, document, title, nav }: { item: SyncItem; document: ScriptDocumentSummary | undefined; title: string; nav: React.ReactNode }) {
  const revisionBefore = item.proposal?.revisions?.at(-1)?.before
  // Only without a recorded revision does the comparison need the document's current body.
  const body = useScriptDocumentBody(revisionBefore === undefined ? document : undefined)
  const before = revisionBefore ?? (body.data?.id === document?.id ? body.data?.content : undefined) ?? ''
  const after = item.proposal?.proposedContent ?? ''
  const diff = useMemo(() => computeDocumentDiff({ before, after, fromVersion: item.proposal?.baseVersion ?? 1, toVersion: (item.proposal?.baseVersion ?? 1) + 1 }), [after, before, item.proposal?.baseVersion])
  return <>
    <div className="flex min-h-11 flex-none items-center gap-2 border-b border-border px-4">
      <strong className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</strong>
      {nav}
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <DocumentDiffViewer diff={diff} beforeContent={before} afterContent={after} />
    </div>
    {item.error ? <p role="alert" className="m-0 border-t border-border px-4 py-2 text-xs text-destructive">{item.error}</p> : null}
  </>
}

const statusTone: Record<Exclude<SyncStatus, 'running'>, StatusTone> = {
  waiting: 'empty', ready: 'attention', unchanged: 'empty', accepted: 'adopted', kept: 'empty', rejected: 'empty', failed: 'failed',
}

const statusLabel = (m: ReturnType<typeof useMessages>, status: SyncStatus) => ({
  waiting: m.script_sync_status_waiting(), running: m.script_sync_status_running(), ready: m.script_sync_status_ready(),
  unchanged: m.script_sync_status_unchanged(), accepted: m.script_sync_status_accepted(), kept: m.script_sync_status_kept(),
  rejected: m.script_sync_status_rejected(), failed: m.script_sync_status_failed(),
})[status]
