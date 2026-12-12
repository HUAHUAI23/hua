import * as uiMessages from '@mina/i18n/messages'
import { useEffect,useMemo,useRef,useState } from 'react'
import { ArrowLeft, ArrowRight, Check, Loader2, Undo2, Redo2 } from 'lucide-react'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import type {
ScriptEpisode,
ScriptStageRun,
ReverseScriptChange,
ScriptDocumentSummary,
} from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Dialog,DialogContent,DialogHeader,DialogTitle } from '@mina/ui/components/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mina/ui/components/select'
import { cn } from '@mina/ui/lib/utils'

import { useI18n,useMessages } from '../../../app/i18n-provider'
import { DocumentDiffViewer } from '../../documents/components/DocumentDiffViewer'
import { scriptDocumentLabel } from '../domain/document-presentation'
import {
useDocumentActions,
useScriptDocumentHistory,useScriptDraftHistory,
useScriptDocumentBody,useScriptDocumentVersion,useScriptConfirmationHistory,
useScriptProposal,
} from '../hooks/use-screenwriting'
import { ScriptRevisionConversation } from './ScriptRevisionConversation'
import { ScriptHistoryReader } from './ScriptHistoryReader'
import { ScriptChangeReversal } from './ScriptChangeReversal'

export interface ScriptReviewTarget {
  documentId: string
  proposalId?: string
  /** Open on the changes between two versions, e.g. adopted → working text. */
  compare?: { fromVersion: number; toVersion?: number }
}

interface ScriptReviewDialogProps {
  document: ScriptDocumentSummary | undefined
  episodes: readonly ScriptEpisode[]
  onOpenChange(open: boolean): void
  onOpenWritingHistory?(): void
  target: ScriptReviewTarget | undefined
  run?: ScriptStageRun
  busy?: boolean
  readOnly?: boolean
  stageOrder?: readonly number[]
  onRecoverVersion?(version: NonNullable<ReturnType<typeof useScriptDocumentHistory>['data']>[number]): void
}

type ReviewTab = 'source' | 'changes' | 'conversation'

/** Read-only change comparison; the saved manuscript is the source of truth. */
export function ScriptReviewDialog({ document, episodes, onOpenChange, onOpenWritingHistory, target, onRecoverVersion, run, busy = false, readOnly = false, stageOrder = [] }: ScriptReviewDialogProps) {
  const m = useMessages()
  const { locale } = useI18n()
  const open = Boolean(target && document)
  const [proposalId, setProposalId] = useState<string>()
  const [revisionId, setRevisionId] = useState<string>()
  useEffect(() => { setProposalId(target?.proposalId); setRevisionId(undefined); setSelectedCheckpoint(undefined) }, [target?.documentId, target?.proposalId])
  const [tab, setTab] = useState<ReviewTab>('changes')
  const [fromVersion, setFromVersion] = useState(0)
  const [toVersion, setToVersion] = useState(1)
  const [reversal, setReversal] = useState<ReverseScriptChange>()
  const [redo, setRedo] = useState<ReverseScriptChange>()
  const [notice, setNotice] = useState('')
  const [selectedHunks, setSelectedHunks] = useState<string[]>([])
  useEffect(() => setSelectedHunks([]), [proposalId, revisionId, fromVersion, toVersion, target?.documentId])
  const [mobileReading, setMobileReading] = useState(false)
  useEffect(() => { setReversal(undefined); setRedo(undefined); setNotice('') }, [target?.documentId, target?.proposalId])
  const actions = useDocumentActions(document?.scriptId ?? '')

  const proposal = useScriptProposal(document?.id, proposalId)
  // The listed document is a summary; its current body is read once per version while the dialog is open.
  const currentBody = useScriptDocumentBody(open ? document : undefined)
  const currentContent = currentBody.data?.id === document?.id && currentBody.data?.version === document?.version ? currentBody.data?.content : undefined
  const base = useScriptDocumentVersion(document?.id, proposal.data?.baseVersion)
  const history = useScriptDocumentHistory(document?.id, open)
  const confirmations = useScriptConfirmationHistory(document?.scriptId ?? '', open, document ? { documentId: document.id } : {})
  const confirmed = (confirmations.data ?? []).filter(item => item.kind === 'commit' && item.results.some(result => result.id === document?.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const [selectedCheckpoint, setSelectedCheckpoint] = useState<string>()
  const draftHistory = useScriptDraftHistory(document?.id, open)
  const drafts = draftHistory.data?.pages.flatMap(page => page.items) ?? []
  const listedProposal = useRef('')
  useEffect(() => {
    if (!proposalId || !document) { listedProposal.current = ''; return }
    const identity = `${document.id}:${proposalId}`
    if (drafts.some(item => item.id === proposalId)) { listedProposal.current = identity; return }
    // An older deep link need not occur on the first history page. Only clear
    // an entry this view actually observed disappearing after a refresh.
    if (listedProposal.current !== identity || reversal || !draftHistory.isSuccess || draftHistory.isFetching) return
    setProposalId(undefined); setRevisionId(undefined); setRedo(undefined); setSelectedHunks([])
    setFromVersion(Math.max(0, document.version - 1)); setToVersion(document.version); setTab('source')
  }, [proposalId, document?.id, document?.version, reversal, draftHistory.isSuccess, draftHistory.isFetching, draftHistory.data])
  const revision = revisionId ? proposal.data?.revisions?.find(item => item.id === revisionId) : proposal.data?.revisions?.findLast(item => item.changeKind === 'ai')
  const fromContent = useScriptDocumentVersion(
    document?.id,
    !proposalId && fromVersion > 0 && fromVersion !== document?.version ? fromVersion : undefined,
  )
  const toContent = useScriptDocumentVersion(
    document?.id,
    !proposalId && toVersion !== document?.version ? toVersion : undefined,
  )

  useEffect(() => {
    if (!open) return
    setTab(target?.proposalId || target?.compare ? 'changes' : 'source'); setMobileReading(Boolean(target?.proposalId || target?.compare))
  }, [open, target?.documentId, target?.proposalId, target?.compare?.fromVersion, target?.compare?.toVersion])
  useEffect(() => {
    if (!document) return
    setFromVersion(target?.compare?.fromVersion ?? Math.max(0, document.version - 1))
    setToVersion(target?.compare?.toVersion ?? document.version)
  }, [document?.id, target?.compare?.fromVersion, target?.compare?.toVersion])

  const before = proposalId
    ? revision?.before ?? base.data?.content
    : fromVersion === 0
      ? ''
      : fromVersion === document?.version ? currentContent : fromContent.data?.content
  const after = proposalId
    ? revision?.after ?? (!revisionId ? proposal.data?.revisions?.[0]?.before : undefined) ?? proposal.data?.proposedContent
    : toVersion === document?.version ? currentContent : toContent.data?.content
  const diff = useMemo(() => before === undefined || after === undefined ? undefined : computeDocumentDiff({
    after,
    before,
    fromVersion: proposalId ? proposal.data?.baseVersion ?? 1 : fromVersion,
    toVersion: proposalId ? (proposal.data?.baseVersion ?? 1) + 1 : toVersion,
  }), [after, before, fromVersion, proposal.data?.baseVersion, proposalId, toVersion])

  useEffect(() => setSelectedHunks([]), [before, after])
  const source = proposalId ? after : toVersion === document?.version ? currentContent : toContent.data?.content
  const sourceError = proposalId ? proposal.isError || base.isError : toVersion !== document?.version ? toContent.isError : currentBody.isError
  const sourceLoading = source === undefined && !sourceError
  const selectedConfirmation = confirmed.find(item => item.id === selectedCheckpoint)
  const stageGroups = [...new Set([...stageOrder, ...confirmed.map(item => item.stage)])].filter(stage => confirmed.some(item => item.stage === stage))
  const revisionLabel = (kind: string) => kind === 'undo' ? uiMessages.ui_undo_change_2({}, { locale }) : kind === 'redo' ? uiMessages.ui_redo_change({}, { locale }) : kind === 'ai' ? uiMessages.ui_ai_conversation_edit({}, { locale }) : changeKindLabel(m, kind)
  const draftRows = (items: typeof drafts) => items.flatMap(draft => (draft.revisions.length ? [...draft.revisions].reverse() : [{ id: draft.id, changeKind: 'ai' as const, authoredAt: draft.createdAt }]).map(entry => <button
    type="button" disabled={Boolean(reversal)} key={entry.id} className={cn('grid w-full gap-1 rounded-md px-3 py-2.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft)', proposalId === draft.id && (revisionId ?? revision?.id ?? draft.id) === entry.id && 'bg-accent')}
    onClick={() => { setProposalId(draft.id); setRevisionId(entry.id === draft.id ? undefined : entry.id); setSelectedCheckpoint(undefined); setTab('changes'); setMobileReading(true) }}>
    <span className="text-sm font-medium">{revisionLabel(entry.changeKind)}</span>
    <span className="flex-1 text-xs text-muted-foreground">{new Date(entry.authoredAt).toLocaleString(locale)}</span>

  </button>))
  const confirmationTitle = (item: typeof confirmed[number]) => item.label
    ? `${item.label.stageTitle || uiMessages.ui_stage({ value1: item.stage }, { locale })} · ${uiMessages.ui_step_2({ value1: item.label.step }, { locale })} · ${item.label.stepTitle}`
    : uiMessages.ui_stage_earlier_confirmation({ value1: item.stage, value2: item.sequence }, { locale })
  const selectedVersion = !proposalId && !selectedCheckpoint ? history.data?.find(item => item.version === toVersion) : undefined
  const loadable = selectedVersion && document && selectedVersion.version !== document.version ? selectedVersion : undefined
  const reader = <ScriptHistoryReader content={source} title={selectedConfirmation && !proposalId ? confirmationTitle(selectedConfirmation) : proposalId ? `${document?.title ?? ''} · ${revision ? revisionLabel(revision.changeKind) : uiMessages.ui_draft_edit({}, { locale })}` : `${document?.title ?? ''} · v${toVersion}`}
    loading={sourceLoading} error={sourceError} onRetry={() => { void toContent.refetch(); if (proposalId) { void proposal.refetch(); void base.refetch() } }} />
  const editableDraft = drafts.find(draft => (draft.status === 'pending' || draft.status === 'conflict') && (!run?.pendingStepRunId || draft.sourceStepRunId === run.pendingStepRunId))
  const reverse = (hunkIds?: string[]) => {
    if (!document || busy || readOnly) return
    const source: ReverseScriptChange['source'] | undefined = proposalId
      ? revision ? { kind: 'revision', proposalId, revisionId: revision.id } : undefined
      : { kind: 'versions', fromVersion, toVersion }
    if (!source) return
    setReversal({ source, target: editableDraft ? { kind: 'proposal', proposalId: editableDraft.id, expectedUpdatedAt: editableDraft.updatedAt }
      : { kind: 'document', expectedVersion: document.version }, direction: 'undo', resolutions: {}, ...(hunkIds ? { hunkIds } : {}) })
  }
  const canReverse = !busy && !readOnly && !draftHistory.isPending && !draftHistory.isError && !proposal.isError && !base.isError && !fromContent.isError && !toContent.isError && Boolean(!proposalId || revision)
  const selectionVisible = tab === 'changes' && !reversal && Boolean(diff?.hunks.length) && Boolean(!proposalId || revision)
  const toggleHunk = (id: string) => setSelectedHunks(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  const diffError = proposalId ? proposal.isError || base.isError : fromContent.isError || toContent.isError
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent aria-describedby={undefined} className="flex h-[min(48rem,88dvh)] max-h-[900px] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogHeader className="flex-none border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base">
            {uiMessages.ui_edit_history({}, { locale })}
            {document ? (
              <span className="min-w-0 break-words text-xs font-normal text-muted-foreground">
                {scriptDocumentLabel(m, document, episodes)}
              </span>
            ) : null}
          </DialogTitle>
          <p className="text-xs leading-5 text-muted-foreground">{m.script_review_saved_hint()}</p>
          {onOpenWritingHistory ? <Button variant="link" className="h-auto justify-start p-0 text-xs" onClick={onOpenWritingHistory}>{uiMessages.ui_browse_all_episodes_and_step_results({}, { locale })}</Button> : null}
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[16rem_minmax(0,1fr)]">
          <nav aria-label={uiMessages.ui_manuscript_history_entries({}, { locale })} className={cn('min-h-0 overflow-y-auto overscroll-contain bg-sidebar p-3 md:block md:border-r md:border-border', mobileReading && 'hidden')}>
            <div className="grid gap-1">
              <p className="mb-1 text-xs font-medium text-muted-foreground">{uiMessages.ui_conversation_and_draft_edits({}, { locale })}</p>
              {draftHistory.isPending ? <Loader2 className="size-4 animate-spin" aria-label={m.script_workbench_history()} /> : null}
              {draftHistory.isError ? <button className="text-left text-sm text-destructive" onClick={() => void draftHistory.refetch()}>{uiMessages.ui_could_not_load_edits_retry({}, { locale })}</button> : null}
              {draftRows(drafts)}
              {draftHistory.hasNextPage ? <Button variant="ghost" size="sm" disabled={draftHistory.isFetchingNextPage} onClick={() => void draftHistory.fetchNextPage()}>{uiMessages.ui_load_earlier_edits({}, { locale })}</Button> : null}
              {!draftHistory.isPending && !draftHistory.isError && !drafts.length ? <p className="text-xs text-muted-foreground">{uiMessages.ui_no_conversation_edits_yet({}, { locale })}</p> : null}
              <div className="my-3 border-t border-border" />
              <p className="px-2 pb-2 text-xs font-medium text-muted-foreground">{uiMessages.ui_confirmed_results({}, { locale })}</p>
              {confirmations.isError ? <Button variant="ghost" onClick={() => void confirmations.refetch()}>{uiMessages.ui_history_unavailable_retry({}, { locale })}</Button> : null}
              {confirmations.isPending ? <Loader2 className="size-4 motion-safe:animate-spin" /> : null}
              {stageGroups.map(stage => <section key={stage} className="min-w-0 py-1">
              <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{confirmed.find(item => item.stage === stage && item.label?.stageTitle)?.label?.stageTitle || uiMessages.ui_stage({ value1: stage }, { locale })}</h3>
              {[...new Set(confirmed.filter(item => item.stage === stage).map(item => item.label?.step ?? 0))].sort((a, b) => a - b).map(step => <div key={step} className="grid min-w-0 gap-1">
              {confirmed.filter(item => item.stage === stage && (item.label?.step ?? 0) === step).map(item => {
                const version = item.results.find(value => value.id === document?.id)
                if (!version) return null
                return <button key={item.id} type="button" disabled={Boolean(reversal)} aria-current={selectedCheckpoint === item.id ? 'true' : undefined}
                  className={cn('grid min-h-8 gap-1 rounded-md px-3 py-2.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)', selectedCheckpoint === item.id && 'bg-accent')}
                  onClick={() => { setSelectedCheckpoint(item.id); setProposalId(undefined); setRevisionId(undefined); setFromVersion(version.beforeVersion ?? 0); setToVersion(version.afterVersion); setTab('source'); setMobileReading(true) }}>
                  <span className="flex items-start gap-2 text-sm font-medium"><span className="min-w-0 flex-1 break-words">{item.label ? uiMessages.ui_step({ value1: item.label.step, value2: item.label.stepTitle }, { locale }) : confirmationTitle(item)}</span><Check className={cn('mt-0.5 size-4 shrink-0', selectedCheckpoint !== item.id && 'invisible')} /></span>
                  <span className="text-xs text-muted-foreground">{item.label?.finalized ? uiMessages.script_authoring_stage_result({}, { locale }) : uiMessages.ui_confirmed_result({}, { locale })} · v{version.afterVersion}</span>
                  <time className="text-xs text-muted-foreground">{new Date(item.createdAt).toLocaleString(locale)}</time>
                </button>
              })}

              </div>)}
              </section>)}
              {confirmations.hasNextPage ? <Button variant="ghost" disabled={confirmations.isFetchingNextPage} onClick={() => void confirmations.fetchNextPage()}>{m.screenwriting_history_load_more()}</Button> : null}
              {!confirmations.isPending && !confirmed.length ? <p className="px-2 text-xs text-muted-foreground">{uiMessages.ui_no_confirmed_steps_yet({}, { locale })}</p> : null}
              <p className="mb-1 mt-4 text-xs font-medium text-muted-foreground">{uiMessages.ui_saved_versions({}, { locale })}</p>
              {history.isPending ? <Loader2 className="size-4 motion-safe:animate-spin" aria-label={m.script_workbench_history()} /> : null}
              {history.isError ? <Button variant="ghost" onClick={() => void (history.isFetchNextPageError ? history.fetchNextPage() : history.refetch())}>{uiMessages.ui_could_not_load_versions_retry({}, { locale })}</Button> : null}
              {history.data?.length ? history.data.map((item) => (
                <div
                  className={cn(
                    'flex flex-wrap items-center rounded-md hover:bg-accent',
                    !proposalId && !selectedCheckpoint && toVersion === item.version && 'bg-accent',
                  )}
                  key={item.id}
                >
                  <button
                    disabled={Boolean(reversal)} className="flex min-w-0 basis-full items-start gap-2 p-2 text-left focus-visible:ring-2 focus-visible:ring-(--ring-soft)"
                    onClick={() => {
                      setProposalId(undefined); setRevisionId(undefined)
                      setFromVersion(Math.max(0, item.version - 1))
                      setToVersion(item.version)
                      setSelectedCheckpoint(undefined)
                      setTab('source'); setMobileReading(true)
                    }}
                    type="button"
                  >
                    <span className="font-mono text-sm font-semibold">v{item.version}</span>
                    <span className="min-w-0 flex-1 break-words text-xs leading-5 text-muted-foreground">
                      {/* "AI 提案" already names its author. */}{item.changeKind === 'ai' && item.actorType === 'ai' ? null : <>{actorLabel(m, item.actorType)} · </>}{changeKindLabel(m, item.changeKind)} · {new Date(item.authoredAt).toLocaleString(locale)}
                    </span>
                  </button>
                </div>
              )) : !history.isPending && !history.isError ? (
                <p className="py-8 text-center text-caption text-muted-foreground">{m.script_workbench_no_versions()}</p>
              ) : null}
              {history.hasNextPage && !history.isError ? <Button variant="ghost" disabled={history.isFetching} onClick={() => void history.fetchNextPage()}>{uiMessages.ui_load_earlier_versions({}, { locale })}</Button> : null}

            </div>
          </nav>
          <div className={cn('min-h-0 min-w-0 flex-col md:flex', mobileReading ? 'flex' : 'hidden')}>
          <div className="border-b border-border p-2 md:hidden"><Button variant="ghost" onClick={() => setMobileReading(false)}><ArrowLeft />{uiMessages.ui_back_to_edits({}, { locale })}</Button></div>
        <div className="flex flex-none flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <div role="group" aria-label={uiMessages.ui_manuscript_view({}, { locale })} className="flex rounded-md bg-muted p-0.5">
          {(['source', 'changes', ...(proposalId && proposal.data?.sourceStepRunId && (!revision || revision.changeKind === 'ai') ? ['conversation' as const] : [])] as const).map((item) => (
            <Button key={item} disabled={Boolean(reversal)} aria-pressed={tab === item} onClick={() => setTab(item)} size="sm" variant="ghost" className={cn(tab === item && 'bg-background')}>
              {item === 'source'
                ? uiMessages.studio_style_full_text({}, { locale })
                : item === 'conversation' ? m.script_review_conversation() : uiMessages.ui_changes_2({}, { locale })}
            </Button>
          ))}
          </div>
          {!proposalId && tab === 'changes' && !reversal && history.data?.length ? (
            <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
              <Select onValueChange={value => { setSelectedCheckpoint(undefined); setFromVersion(Number(value)) }} value={String(fromVersion)}>
                <SelectTrigger aria-label={uiMessages.ui_compare_from_version({}, { locale })} className="min-w-20"><SelectValue /></SelectTrigger>
                <SelectContent position="popper" className="p-1"><SelectItem value="0">{m.script_workbench_empty_version()}</SelectItem>
                {history.data.map((item) => (
                  <SelectItem key={`from-${item.version}`} value={String(item.version)}>v{item.version}</SelectItem>
                ))}
                </SelectContent>
              </Select>
              <ArrowRight className="size-4" aria-hidden="true" />
              <Select onValueChange={value => { setSelectedCheckpoint(undefined); setToVersion(Number(value)) }} value={String(toVersion)}>
                <SelectTrigger aria-label={uiMessages.ui_compare_to_version({}, { locale })} className="min-w-20"><SelectValue /></SelectTrigger>
                <SelectContent position="popper" className="p-1">
                {history.data.map((item) => (
                  <SelectItem key={`to-${item.version}`} value={String(item.version)}>v{item.version}</SelectItem>
                ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {selectedVersion && document && !reversal ? <div className="ml-auto flex flex-wrap items-center gap-1">
            {/* An adopted manuscript takes an old version as working text; adoption stays a separate, deliberate step. */}
            {loadable ? <Button variant="outline" disabled={busy || readOnly || actions.restore.isPending}
              onClick={() => actions.restore.mutate({ documentId: document.id, expectedCurrentVersion: document.version, sourceVersion: selectedVersion.version }, { onSuccess: () => onOpenChange(false) })}>
              {document.finalizedVersion ? m.script_revision_load_as_working({ version: selectedVersion.version }) : uiMessages.ui_use_this_version({}, { locale })}</Button> : null}
            {onRecoverVersion ? <Button variant="outline" disabled={busy} onClick={() => onRecoverVersion(selectedVersion)}>{uiMessages.ui_restart_from_here({}, { locale })}</Button> : null}
          </div> : null}
          {redo && !reversal ? <Button variant="ghost" disabled={busy} onClick={() => setReversal(redo)}><Redo2 />{redo.direction === 'redo' ? uiMessages.ui_redo_previous_change({}, { locale }) : uiMessages.ui_undo_previous_redo({}, { locale })}</Button> : null}
        </div>

        {reversal && document ? <ScriptChangeReversal disabled={busy || readOnly} documentId={document.id} input={reversal} onCancel={() => setReversal(undefined)} onApplied={(result, request) => {
          const target: ReverseScriptChange['target'] = result.proposal ? { kind: 'proposal', proposalId: result.proposal.id, expectedUpdatedAt: result.proposal.updatedAt }
            : { kind: 'document', expectedVersion: result.document?.version ?? document.version }
          const direction = request.direction === 'undo' ? 'redo' : 'undo'
          const revision = result.proposal?.revisions?.at(-1)
          const source: ReverseScriptChange['source'] | undefined = revision && result.proposal
            ? { kind: 'revision', proposalId: result.proposal.id, revisionId: revision.id, reverse: direction === 'redo' }
            : result.document ? { kind: 'versions', fromVersion: result.document.baseVersion ?? result.document.version - 1, toVersion: result.document.version, reverse: direction === 'redo' } : undefined
          setRedo(source && result.content !== result.currentContent ? { source, target, direction, resolutions: {} } : undefined); setReversal(undefined)
          setSelectedHunks([]); setNotice(result.content === result.currentContent ? m.script_review_no_change() : request.direction === 'undo' ? m.script_review_undone() : m.script_review_redone())
        }} /> : null}

        {tab === 'changes' && !reversal && proposalId ? <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">{revision
          ? uiMessages.ui_this_edit_before_after_later_edits_do_not_alter({}, { locale })
          : uiMessages.ui_earlier_draft_compared_with_its_saved_document_version({}, { locale })}</p> : null}
        {tab === 'changes' && !reversal ? (
          diff ? (
            <DocumentDiffViewer
              {...(after !== undefined ? { afterContent: after } : {})}
              {...(before !== undefined ? { beforeContent: before } : {})}
              diff={diff}
              {...((!proposalId || revision) && !readOnly ? { selection: {
                ids: selectedHunks, disabled: !canReverse, onToggle: toggleHunk,
                label: (number: number) => m.script_review_select_change({ number }), selectedLabel: m.script_review_selected_change(),
              } } : {})}
            />
          ) : diffError ? <div role="alert" className="grid flex-1 content-start justify-items-start gap-2 p-4 text-sm"><p>{uiMessages.ui_could_not_load_this_change({}, { locale })}</p><Button variant="outline" onClick={() => { if (proposalId) { void proposal.refetch(); void base.refetch() } else { if (fromVersion) void fromContent.refetch(); void toContent.refetch() } }}>{uiMessages.canvas_assets_retry({}, { locale })}</Button></div> : (
            <div className="grid flex-1 place-items-center">
              <Loader2 aria-hidden="true" className="size-5 text-muted-foreground motion-safe:animate-spin" />
            </div>
          )
        ) : null}

        {tab === 'conversation' && !reversal && document && proposal.data?.sourceStepRunId ? <ScriptRevisionConversation key={proposal.data.sourceStepRunId} scriptId={document.scriptId} stepRunId={proposal.data.sourceStepRunId} /> : null}
        {tab === 'source' && !reversal ? <div className="min-h-0 flex-1 overflow-hidden">{reader}</div> : null}
          </div>
        </div>

        {selectionVisible && !readOnly ? <div className="flex flex-none flex-wrap items-center gap-3 border-t border-border bg-muted/30 px-4 py-3">
          <Button size="sm" variant="ghost" disabled={!canReverse} onClick={() => setSelectedHunks(diff!.hunks.map(hunk => hunk.id))}>{m.script_review_select_all()}</Button>
          {selectedHunks.length ? <Button size="sm" variant="ghost" disabled={!canReverse} onClick={() => setSelectedHunks([])}>{m.script_authoring_clear_selection()}</Button> : null}
          <span role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">{selectedHunks.length ? m.script_review_selection_count({ count: selectedHunks.length }) : m.script_review_selection_hint()}</span>
          {selectedHunks.length ? <Button size="sm" disabled={!canReverse} onClick={() => reverse(selectedHunks)}><Undo2 />{m.script_review_undo_selected({ count: selectedHunks.length })}</Button> : null}
        </div> : null}
        <footer className="flex flex-none flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
          <span role="status" className="min-w-0 flex-1 break-words text-xs text-muted-foreground">{notice || (readOnly ? uiMessages.ui_earlier_step_results_are_read_only_restart_that_step({}, { locale }) : selectedConfirmation && !proposalId ? uiMessages.ui_confirmed_result_viewing_does_not_change_current_text({}, { locale })
            : loadable && document?.finalizedVersion ? m.script_revision_load_hint({ version: loadable.version, adopted: document.finalizedVersion }) : uiMessages.ui_viewing_does_not_change_current_text({}, { locale }))}</span>
          <Button size="sm" variant="secondary" onClick={() => onOpenChange(false)}>{uiMessages.ui_back_to_workbench({}, { locale })}</Button>
        </footer>
      </DialogContent>
    </Dialog>
  )
}

const actorLabel = (m: ReturnType<typeof useMessages>, actor: string) =>
  actor === 'ai' ? m.script_workbench_actor_ai()
    : actor === 'human' ? m.script_workbench_actor_human() : m.script_workbench_actor_system()

export const changeKindLabel = (m: ReturnType<typeof useMessages>, kind: string) => {
  if (kind === 'undo') return m.keyboard_guide_edit_undo()
  if (kind === 'redo') return m.keyboard_guide_edit_redo()
  if (kind === 'created') return m.script_workbench_change_created()
  if (kind === 'manual') return m.script_workbench_change_manual()
  if (kind === 'ai') return m.script_workbench_change_ai()
  if (kind === 'selection') return m.script_workbench_change_selection()
  if (kind === 'restore') return m.script_workbench_change_restore()
  if (kind === 'merge') return m.script_workbench_change_merge()
  return m.script_workbench_change_projection()
}
