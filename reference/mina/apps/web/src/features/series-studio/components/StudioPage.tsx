/** The workbench follows production facts; browsing a batch never changes a submitted task. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { StageActionError } from './StageActionError'
import { useChatMessages } from '../../workflow-canvas/agent-chat/api/use-chat-messages'
import { Link } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, FileText, MoreHorizontal, Plus } from 'lucide-react'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Button } from '@mina/ui/components/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { stageRunIsWorking } from '../domain/stage-run-activity'
import { useMessages } from '../../../app/i18n-provider'
import { useStudioOverview } from '../hooks/use-studio-overview'
import { useScriptBatches } from '../hooks/use-script-batches'
import { useEpisodeMutations, useEpisodes } from '../hooks/use-episodes'
import { useStudioThread } from '../hooks/use-studio-thread'
import { useStyleProfile } from '../hooks/use-style-profile'
import { useStageBinding } from '../hooks/use-stage-binding'
import { useStageAction } from '../hooks/use-stage-action'
import { useStudioRefreshOnThreadSettle } from '../hooks/use-document-events'
import { stageActionErrorText } from '../domain/stage-action-error'
import { fallbackStudioStage, isStudioStageOpen, type StudioStage } from '../domain/stage-access'
import { studioBatchPending, studioNextAction, studioRunBusy } from '../domain/studio-flow'
import { AgentMessageCard } from '../../workflow-canvas/agent-chat/components/AgentMessageCard'
import { useAgentChatUiStore } from '../../workflow-canvas/agent-chat/store/agent-chat-ui-store'
import { useDocumentReviewStore } from '../store/document-review'
import { ScriptSplitResult } from './script/ScriptSplitResult'
import { StudioStageLayout, type StudioPane } from './StudioStageLayout'
import { StudioBatchList } from './script/StudioBatchList'
import { SplitDraftCard } from './script/SplitDraftCard'
import { SplitRevisionComposer } from './script/SplitRevisionComposer'
import { timelineFromChatMessage, useAgentRunTimelineStore, type AgentRunTimeline } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'
import { hasSplitResultMessage, splitResultVersion } from '../domain/split-result'
import type { AgentMessageRenderer } from '../../workflow-canvas/agent-chat/components/AgentMessageList'
import { StudioOperationStatus } from './script/StudioOperationStatus'
import { NumberingRepairDialog } from './script/NumberingRepairDialog'
import { ScriptImportDialog, type ScriptImportRequest } from './script/ScriptImportDialog'
import { StyleStage } from './style/StyleStage'
import { ModelsStage } from './models/ModelsStage'
import { EpisodeTimeline } from './timeline/EpisodeTimeline'

export function StudioPage({ handoffScriptId, onHandoffConsumed, onSelectStage, projectId, stage }: {
  /** A script delivered from the script workbench: the import opens with it chosen, leaving only the range to decide. */
  handoffScriptId?: string
  onHandoffConsumed?(): void
  /** The stage in the address bar; the route owns it so a reload lands here again. */
  onSelectStage(stage: StudioStage): void
  projectId: string
  stage: StudioStage
}) {
  const m = useMessages()
  const styleBeforeLeave = useRef<(() => Promise<void>) | undefined>(undefined)
  const [navigationError, setNavigationError] = useState<unknown>()
  const setStage = onSelectStage
  const [selectedBatchId, setSelectedBatchId] = useState<string>()
  const [importSelection, setImportSelection] = useState<string>()
  const importSubmission = useRef<{ content: string; id: string; batchId?: string } | undefined>(undefined)
  const [importOpen, setImportOpen] = useState(false)
  const [importScriptId, setImportScriptId] = useState<string>()
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [pane, setPane] = useState<StudioPane>('result')
  const [repairOpen, setRepairOpen] = useState(false)
  const [resetTarget, setResetTarget] = useState<'script' | 'style' | 'episodes'>()
  const [resetPending, setResetPending] = useState(false)
  const [resetError, setResetError] = useState(false)
  const studio = useStudioOverview(projectId)
  const overview = studio.data
  const scripts = useScriptBatches(projectId)
  // The next import opens on the length this project last chose.
  const lastEpisodeSeconds = scripts.data.findLast(batch => batch.summary?.episodeSeconds)?.summary?.episodeSeconds
  const episodesQuery = useEpisodes(projectId)
  const episodes = episodesQuery.data ?? []
  const episodeMutations = useEpisodeMutations(projectId)
  const scope = useMemo<AssetScope>(() => ({ id: projectId, type: 'project' }), [projectId])
  const thread = useStudioThread({ projectId, purpose: 'series_script' })
  const threadId = thread.activeThread?.id
  const styleThread = useStudioThread({ projectId, purpose: 'series_style' }, stage === 'style')
  const style = useStyleProfile(scope, styleThread.activeThread?.id)
  const stageAction = useStageAction({ projectId, threadId })
  const styleAction = useStageAction({ projectId, threadId: styleThread.activeThread?.id })
  const styleMessages = useChatMessages(styleThread.activeThread?.id, stage === 'style')
  const scriptMessages = useChatMessages(threadId)
  const defaultRules = scriptMessages.data?.items.flatMap(message => message.role === 'assistant' && message.status === 'sent' ? message.parts.filter(part => part.type === 'split_rules') : []).at(-1)?.instructions ?? scriptMessages.data?.splitRules?.instructions ?? ''
  const planningBusy = stageRunIsWorking(scriptMessages.data?.items ?? [], 'writing.episode_plan')
  const [styleSelectionBusy, setStyleSelectionBusy] = useState(false)
  const styleBusy = styleSelectionBusy || styleAction.isRunning || stageRunIsWorking(styleMessages.data?.items ?? [])
  const selected = overview?.batches.find(batch => batch.id === selectedBatchId)
  const batch = scripts.data.find(batch => batch.id === selectedBatchId)
  const activeSplitMessage = scriptMessages.data?.items.find(message => message.id === selected?.run?.messageId)
  const liveSplitTimeline = useAgentRunTimelineStore(state => selected?.run ? state.timelineByMessageId[selected.run.messageId] : undefined)
  const splitRules = batch?.summary?.splittingRules ?? defaultRules
  const pendingBatches = overview?.batches.filter(studioBatchPending) ?? []
  const readyBatches = overview?.batches.filter(batch => batch.canBreakdown) ?? []
  const activeOperation = overview?.operations.find(op => ['queued', 'running', 'paused'].includes(op.state))
  const recent = activeOperation ?? overview?.operations[0]
  const visibleOperation = recent && recent.state !== 'succeeded' && recent.state !== 'cancelled' ? recent : undefined
  const mutationPending = studio.create.isPending || studio.update.isPending || studio.cancel.isPending
  const processing = Boolean(activeOperation || overview?.batches.some(studioRunBusy))
  const readiness = useMemo(() => ({ hasFirstBatch: overview?.hasUsableScript ?? false,
    episodeCount: overview?.canBindStyle ? overview.episodeCount : 0, styleBound: overview?.styleBound ?? false }), [overview])
  const action = overview ? studioNextAction(stage, overview, selectedBatchId) : undefined
  // A new batch reserves the next episode numbers, so it waits for the previous one to settle.
  const importMoreBlocked = processing || planningBusy || !threadId || Boolean(overview?.batches.some(batch => batch.status === 'draft' || batch.status === 'failed' || !batch.endEpisodeNumber))
  const select = (id: string) => { setOutlineOpen(false); setImportSelection(undefined); setSelectedBatchId(id) }

  useStudioRefreshOnThreadSettle(threadId, projectId)
  useStudioRefreshOnThreadSettle(styleThread.activeThread?.id, projectId)
  useStageBinding(stage === 'style' ? 'style.bind' : 'writing.episode_plan', undefined, stage === 'style' ? undefined : { mode: 'plan_episodes', ...(batch ? { batchId: batch.id } : {}) })

  useEffect(() => { setSelectedBatchId(undefined); setImportSelection(undefined) }, [projectId])
  useEffect(() => {
    if (!overview?.batches.length || overview.batches.some(batch => batch.id === selectedBatchId)) return
    setSelectedBatchId(overview.batches.find(studioBatchPending)?.id ?? overview.batches[0]!.id)
  }, [overview?.batches, selectedBatchId])
  useEffect(() => {
    const first = overview?.operations.find(op => op.id === importSelection)?.items[0]?.batchId
    if (first) { setSelectedBatchId(first); setImportSelection(undefined) }
  }, [overview?.operations, importSelection])
  useEffect(() => {
    if (overview && !isStudioStageOpen(stage, readiness)) setStage(fallbackStudioStage(readiness))
  }, [overview, readiness, setStage, stage])
  useEffect(() => {
    if (!handoffScriptId || !overview || !threadId || !scriptMessages.data) return
    // Where an import cannot start right now the page simply opens; nothing is queued behind the user's back.
    if (stage === 'script' && !importMoreBlocked) { setImportScriptId(handoffScriptId); setImportOpen(true) }
    onHandoffConsumed?.()
  }, [handoffScriptId, importMoreBlocked, onHandoffConsumed, overview, scriptMessages.data, stage, threadId])
  useEffect(() => {
    useAgentChatUiStore.getState().setOpenStageArtifact(artifact => {
      setPane('result')
      if (artifact.view === 'document') setOutlineOpen(false)
      if (artifact.batchId) setSelectedBatchId(artifact.batchId)
      if (artifact.documentId && artifact.view !== 'document') useDocumentReviewStore.getState().open({ documentId: artifact.documentId,
        ...(artifact.view ? { view: artifact.view } : {}), ...(artifact.fromVersion !== undefined ? { fromVersion: artifact.fromVersion } : {}),
        ...(artifact.toVersion !== undefined ? { toVersion: artifact.toVersion } : {}), ...(artifact.hunkId ? { hunkId: artifact.hunkId } : {}), ...(artifact.proposalId ? { proposalId: artifact.proposalId } : {}) })
    })
    return () => useAgentChatUiStore.getState().setOpenStageArtifact(undefined)
  }, [])

  const createOperation = (kind: 'normalize' | 'breakdown', batchIds: string[]) => {
    if (!threadId) return
    const common = { clientOperationId: crypto.randomUUID(), threadId, batchIds }
    studio.create.mutate(kind === 'normalize' ? { ...common, kind, reviewRequired: true, plan: { ...(splitRules ? { instructions: splitRules } : {}) } } : { ...common, kind })
  }
  const changeStage = async (next: StudioStage) => {
    if (stage === 'style' && next !== 'style' && styleBusy) return
    try {
      setNavigationError(undefined)
      if (stage === 'style' && next !== 'style') await styleBeforeLeave.current?.()
      setStage(next)
    } catch (error) { setNavigationError(error) }
  }
  const primaryAction = () => {
    if (stage === 'style' && !overview?.styleBound) {
      styleAction.run({ chainKey: 'style.bind', text: m.series_studio_style_generate_prompt() }); return
    }
    if (!action) return
    if (action.kind === 'import') setImportOpen(true)
    if (action.kind === 'repair') setRepairOpen(true)
    if (action.kind === 'go_models') void changeStage('models')
    if (action.kind === 'go_script') void changeStage('script')
    if (action.kind === 'go_style') setStage('style')
    if (action.kind === 'go_episodes') void changeStage('episodes')
    if (action.kind === 'next_batch') {
      select(action.batchId)
      setStage('script')
    }
    if (action.kind === 'normalize' || action.kind === 'breakdown') createOperation(action.kind === 'breakdown' && splitRules && selected?.status !== 'locked' ? 'normalize' : action.kind, [action.batchId])
  }
  const primaryLabel = stage === 'style' && styleBusy ? m.studio_style_generating() : stage === 'style' && !overview?.styleBound ? m.series_studio_style_generate_action() : !action ? m.studio_loading() : action.kind === 'import' ? m.series_studio_script_import_action()
    : action.kind === 'repair' ? m.studio_repair_action() : action.kind === 'busy' ? m.studio_working({ label: selected?.label ?? '' })
      : action.kind === 'go_models' ? m.studio_next_models()
      : action.kind === 'go_script' ? m.studio_back_to_script()
      : action.kind === 'go_style' ? m.studio_next_style()
        : action.kind === 'go_episodes' ? m.studio_enter_production({ count: overview?.episodeCount ?? 0 })
          : action.kind === 'next_batch' ? m.studio_next_pending() : action.kind === 'normalize' ? m.studio_normalize_action({ label: selected?.label ?? '' })
            : selected?.status === 'locked' ? m.studio_restore_episodes({ label: selected.label, count: selected.episodeCount - selected.createdEpisodeCount })
              : m.studio_breakdown_action({ label: selected?.label ?? '', count: selected?.episodeCount ?? 0 })
  const actionDisabled = !overview || (stage === 'script' && planningBusy) || mutationPending || action?.kind === 'busy'
    || ((action?.kind === 'normalize' || action?.kind === 'breakdown') && (processing || !threadId))
    || (action?.kind === 'go_style' && !overview.canBindStyle) || (action?.kind === 'go_episodes' && !overview.canProduce && stage !== 'style')
    || (stage === 'style' && (styleBusy || (!overview?.styleBound && !styleThread.activeThread?.id)))
  const stages: { id: StudioStage; label: string }[] = [{ id: 'script', label: m.studio_stage_normalize() },
    { id: 'models', label: m.studio_stage_models() }, { id: 'style', label: m.studio_stage_style() }, { id: 'episodes', label: m.studio_stage_produce() }]
  const hint = stage === 'models' ? (overview?.canBindStyle ? m.studio_models_hint() : m.studio_models_hint_blocked())
    : stage === 'style' ? m.studio_style_hint() : stage === 'episodes' ? m.studio_produce_hint()
    : !pendingBatches.length && overview?.batches.length ? m.studio_all_done()
      : selected?.status === 'locked' ? m.studio_completed_hint({ count: selected.createdEpisodeCount })
        : action?.kind === 'review' ? m.studio_review_hint() : action?.kind === 'busy' ? m.studio_queue_saved() : m.studio_normalize_hint()
  const error = navigationError ?? styleAction.error ?? studio.create.error ?? studio.update.error ?? studio.cancel.error ?? stageAction.error ?? episodeMutations.create.error
  const importScript = async (request: ScriptImportRequest) => {
    if (!threadId) return
    const content = JSON.stringify({ projectId, request, splitRules })
    if (importSubmission.current?.content !== content) importSubmission.current = { content, id: crypto.randomUUID() }
    const submission = importSubmission.current
    try {
      if (request.kind === 'script') {
        if (!submission.batchId) {
          const result = await scripts.create.mutateAsync({ label: m.series_studio_script_batch({ number: scripts.data.length + 1 }),
            source: { kind: 'script', scriptId: request.scriptId, from: request.from, to: request.to, ...(request.note ? { note: request.note } : {}) } })
          submission.batchId = result.item.id
        }
        select(submission.batchId)
        await studio.create.mutateAsync({ clientOperationId: submission.id, threadId, kind: 'normalize', reviewRequired: true,
          batchIds: [submission.batchId], plan: { episodeSeconds: request.episodeSeconds, ...(splitRules ? { instructions: splitRules } : {}) } })
      } else {
        const result = await studio.create.mutateAsync({ clientOperationId: submission.id, threadId, kind: 'import', reviewRequired: true,
          segments: [...request.segments], plan: { ...request.plan, ...(splitRules ? { instructions: splitRules } : {}) }, labels: request.segments.map((_segment, index) => m.series_studio_script_batch({ number: scripts.data.length + index + 1 })) })
        setImportSelection(result.id)
      }
      importSubmission.current = undefined
      setImportOpen(false); setStage('script'); void studio.refresh()
    } catch { /* The dialog retains its source so a failed submission can be retried. */ }
  }
  // Clearing is scoped to the stage it is opened from. Episodes are what splitting produces, so
  // they go with the script; the style and the model preferences are their own stages and stay.
  const resets = {
    script: { action: m.studio_reset_script_action(), title: m.studio_reset_script_title(), body: m.studio_reset_script_body(), confirm: m.studio_reset_script_confirm(),
      available: scripts.data.length > 0, run: async () => {
        await episodeMutations.clearAll.mutateAsync(episodes.map(episode => episode.id))
        await scripts.clear.mutateAsync(); await thread.createThreadAsync()
        setSelectedBatchId(undefined); setImportOpen(true)
      } },
    style: { action: m.studio_reset_style_action(), title: m.studio_reset_style_title(), body: m.studio_reset_style_body(), confirm: m.studio_reset_style_confirm(),
      available: Boolean(style.profile), run: async () => {
        // An edit still waiting to autosave would write the style back right after it was cleared.
        await styleBeforeLeave.current?.().catch(() => undefined)
        await style.remove.mutateAsync(); await styleThread.createThreadAsync()
      } },
    episodes: { action: m.studio_reset_episodes_action(), title: m.studio_reset_episodes_title(), body: m.studio_reset_episodes_body(), confirm: m.studio_reset_episodes_confirm(),
      available: episodes.length > 0, run: async () => { await episodeMutations.clearAll.mutateAsync(episodes.map(episode => episode.id)) } },
  }
  const stageReset = stage === 'models' ? undefined : resets[stage]
  const reset = async () => {
    if (!resetTarget) return
    setResetError(false); setResetPending(true)
    try {
      await resets[resetTarget].run()
      setResetTarget(undefined); void studio.refresh()
    } catch { setResetError(true) } finally { setResetPending(false) }
  }

  const selectedBusy = Boolean(selected && (studioRunBusy(selected) || activeOperation?.items.some(item => item.batchId === selected.id && ['queued', 'running'].includes(item.state))))
  const operationForBatch = visibleOperation?.items.some(item => item.batchId === selectedBatchId && item.state !== 'succeeded' && item.state !== 'cancelled') || (!batch && visibleOperation) ? visibleOperation : undefined
  const renderStatus = (timeline?: AgentRunTimeline) => operationForBatch || selected?.run && ['queued', 'running', 'retry_wait', 'failed'].includes(selected.run.status)
    ? <StudioOperationStatus {...(timeline ? { timeline } : {})} {...(selectedBatchId ? { batchId: selectedBatchId } : {})} {...(operationForBatch ? { operation: operationForBatch } : {})} {...(selected?.run ? { run: selected.run } : {})} {...(batch ? { label: batch.label } : {})} pending={mutationPending}
        onUpdate={(id, action) => studio.update.mutate({ id, action })} onCancel={run => studio.cancel.mutate({ threadId: run.threadId, messageId: run.messageId })} /> : null
  const renderSplitMessage: AgentMessageRenderer = message => {
    if (!batch || message.role !== 'assistant') return undefined
    const part = message.parts.find(part => part.type === 'document')
    if (part?.landing?.kind === 'committed') return <SplitDraftCard onView={() => { setOutlineOpen(false); setPane('result') }} batch={batch} projectId={projectId} version={part.landing.toVersion!} fromVersion={part.landing.fromVersion ?? Math.max(0, part.landing.toVersion! - 1)}
      {...(part.batch?.summary?.changeSummary ? { summary: part.batch.summary.changeSummary } : {})} {...(part.batch?.summary ? { count: part.batch.summary.episodes.length } : {})} busy={selectedBusy} />
    if (message.id === selected?.run?.messageId && message.status !== 'sent') return null
    return undefined
  }
  const hasCurrentCard = batch && hasSplitResultMessage(scriptMessages.data?.items ?? [], batch)
  const transcriptFooter = <>
    {renderStatus(liveSplitTimeline ?? (activeSplitMessage ? timelineFromChatMessage(activeSplitMessage) : undefined))}
    {batch && batch.analysisVersion === batch.document.version && !hasCurrentCard && scriptMessages.data ? <SplitDraftCard onView={() => { setOutlineOpen(false); setPane('result') }} batch={batch} projectId={projectId} version={splitResultVersion(batch)} busy={selectedBusy} /> : null}
  </>

  return <div className="flex h-dvh w-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <Link aria-label={m.series_studio_back_to_studio()} className="rounded-md p-1.5 text-muted-foreground hover:bg-accent" to="/studio"><ArrowLeft aria-hidden="true" size={17} /></Link>
      <span className="mr-3 text-sm font-semibold">{m.series_studio_title()}</span>
      <nav aria-label={m.studio_flow()} className="order-3 flex w-full overflow-x-auto sm:order-none sm:w-auto">
        {stages.map(item => <button key={item.id} type="button" aria-current={stage === item.id ? 'step' : undefined}
          disabled={!isStudioStageOpen(item.id, readiness) || (stage === 'style' && styleBusy && item.id !== 'style')} onClick={() => void changeStage(item.id)}
          title={item.id === 'style' && !overview?.canBindStyle ? m.studio_blocked_style() : item.id === 'episodes' && !overview?.canProduce ? m.studio_blocked_production() : undefined}
          className={`shrink-0 rounded-md px-3 py-1.5 text-sm transition-colors disabled:cursor-not-allowed disabled:text-muted-foreground ${stage === item.id ? 'bg-accent font-medium' : 'text-muted-foreground hover:bg-muted'}`}>{item.label}</button>)}
      </nav>
      {stageReset ? <DropdownMenu><DropdownMenuTrigger asChild><Button className="ml-auto" variant="ghost" size="icon-sm" aria-label={m.studio_project_menu()}><MoreHorizontal aria-hidden="true" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48"><DropdownMenuItem className="whitespace-nowrap" disabled={processing || styleBusy || !stageReset.available} onSelect={() => { setResetError(false); setResetTarget(stage as keyof typeof resets) }}>{stageReset.action}</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu> : null}
    </header>
    {studio.isError ? <div role="alert" className="flex items-center justify-center gap-3 p-8 text-sm"><span>{m.studio_load_failed()}</span><Button onClick={() => void studio.refetch()} size="sm">{m.studio_reload()}</Button></div> : !overview ? <p className="p-8 text-sm text-muted-foreground" role="status">{m.studio_loading()}</p> : <>
      {stage === 'script' ? <div className="relative flex min-h-0 flex-1 flex-col">
        <StudioStageLayout pane={pane} onPaneChange={setPane} resultLabel={m.studio_script_tab()} conversation={<>
          <AgentMessageCard renderMessage={renderSplitMessage} transcriptFooter={transcriptFooter}
            {...(batch ? { composer: batch.status === 'locked' ? <p className="px-3 py-2 text-xs leading-5 text-muted-foreground">{m.studio_confirmed_chat_hint()}</p> : <SplitRevisionComposer batchId={batch.id} disabled={processing || mutationPending || !threadId} onSend={async text => {
              await studio.create.mutateAsync({ clientOperationId: crypto.randomUUID(), threadId: threadId!, kind: 'normalize', reviewRequired: true, batchIds: [batch.id], plan: { instructions: splitRules, revisionInstruction: text } })
              setPane('conversation')
            }} /> } : {})}
            closable={false} controller={thread} fixedChainKey="writing.episode_plan" {...(batch ? { documentBatchId: batch.id } : {})}
            headerMeta={<HoverTooltip label={splitRules || m.studio_split_default_hint()}><span className="cursor-help">{splitRules ? m.studio_split_custom_rules() : m.studio_split_default_rules()}</span></HoverTooltip>}
            emptyState={<div className="space-y-2 py-2 text-sm leading-6"><p className="font-medium">{m.studio_script_chat_title()}</p><p className="text-muted-foreground">{!batch ? m.studio_script_chat_import() : m.studio_script_chat_hint()}</p></div>}
            onClose={() => {}} surface={{ kind: 'stage', attachments: 'none', showChainPicker: false, showThreadHistory: false }} title={m.studio_script_assistant()} />
        </>}>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!overview.batches.length ? <div className="m-auto flex max-w-md flex-col items-center gap-4 p-6 text-center"><FileText aria-hidden="true" className="text-muted-foreground" size={28} /><h2 className="text-lg font-semibold">{m.studio_empty_title()}</h2><p className="text-sm leading-6 text-muted-foreground">{m.studio_empty_body()}</p>
            {/* The one thing to do here sits where the eye already is, not in the corner of the bar. */}
            {action?.kind === 'import' ? <Button className="mt-1" data-testid="studio-primary-action" disabled={actionDisabled} size="lg" onClick={primaryAction}>{primaryLabel}<ArrowRight aria-hidden="true" size={15} /></Button> : null}</div>
            : batch ? <>
              <ScriptSplitResult batch={batch} outlineOpen={outlineOpen} onOutlineOpenChange={setOutlineOpen} batches={<StudioBatchList batches={overview.batches} {...(activeOperation ? { operation: activeOperation } : {})} {...(selectedBatchId ? { selectedBatchId } : {})} onSelect={select} />} />
            </> : <p role="status" className="p-6 text-sm text-muted-foreground">{m.studio_loading()}</p>}
        </main>
        </StudioStageLayout>
      </div> : stage === 'models' ? <ModelsStage projectId={projectId} /> : stage === 'style' ? <StyleStage controller={styleThread} scope={scope} busy={styleBusy} beforeLeaveRef={styleBeforeLeave} onSelectionBusyChange={setStyleSelectionBusy} /> : <main className="min-h-0 flex-1 overflow-auto p-4"><EpisodeTimeline episodes={episodes} projectId={projectId}
        isAdding={episodeMutations.create.isPending} onAddEpisode={() => episodeMutations.create.mutate({ title: m.series_studio_episode_label({ number: episodes.length + 1 }) })}
        {...(episodeMutations.remove.isPending && episodeMutations.remove.variables ? { deletingEpisodeId: episodeMutations.remove.variables } : {})}
        onDeleteEpisode={(episodeId) => episodeMutations.remove.mutateAsync(episodeId)} /></main>}
      <section data-testid="studio-action-bar" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-4 py-2">
        <div className="min-w-48 flex-1"><h1 className="sr-only">{stages.find(item => item.id === stage)?.label}</h1><p className="text-caption leading-5 text-muted-foreground">{hint}</p>
          {pendingBatches.length > 0 && overview.canBindStyle ? <button className="mt-1 text-xs text-primary hover:underline" type="button" onClick={() => setStage(overview.canProduce ? 'episodes' : 'style')}>{m.studio_partial_action({ count: overview.episodeCount })}</button> : null}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {overview.batches.length > 0 && stage === 'script' ? <Button disabled={importMoreBlocked} variant="outline" onClick={() => setImportOpen(true)}><Plus aria-hidden="true" />{m.series_studio_script_import_more_action()}</Button> : null}
          {stage === 'script' && action?.kind === 'review' && pane === 'result' ? <Button className="md:hidden" size="sm" onClick={() => setPane('conversation')}>{m.studio_open_split_chat()}<ArrowRight aria-hidden size={14} /></Button> : null}
          {stage !== 'episodes' && !(stage === 'script' && (action?.kind === 'review' || action?.kind === 'busy' || !overview.batches.length)) ? <Button data-testid="studio-primary-action" disabled={actionDisabled} onClick={primaryAction}>{primaryLabel}<ArrowRight aria-hidden="true" size={14} /></Button> : null}
        </div>
        {error || scripts.create.error ? <StageActionError className="w-full" error={error ?? scripts.create.error} /> : null}
        {thread.error ? <div role="alert" className="flex w-full items-center gap-2 text-xs text-destructive"><span>{m.studio_load_failed()}</span><Button size="sm" variant="outline" onClick={thread.retry}>{m.studio_reload()}</Button></div> : null}
      </section>
    </>}
    <ScriptImportDialog open={importOpen} {...(lastEpisodeSeconds ? { defaultEpisodeSeconds: lastEpisodeSeconds } : {})} onOpenChange={open => { setImportOpen(open); if (!open) setImportScriptId(undefined) }} {...(importScriptId ? { initialScriptId: importScriptId } : {})} isSubmitting={scripts.create.isPending || studio.create.isPending}
      submitError={studio.create.error || scripts.create.error ? stageActionErrorText(studio.create.error ?? scripts.create.error, m) : undefined}
      pendingBreakdownCount={readyBatches.length} {...(scripts.data.length ? { currentVersion: scripts.data.at(-1)!.document.version } : {})} onSubmit={request => void importScript(request)} />
    <NumberingRepairDialog projectId={projectId} open={repairOpen} onOpenChange={setRepairOpen} />
    <AlertDialog open={Boolean(resetTarget)} onOpenChange={open => { if (!open && !resetPending) setResetTarget(undefined) }}>{resetTarget ? <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{resets[resetTarget].title}</AlertDialogTitle><AlertDialogDescription>{resets[resetTarget].body}</AlertDialogDescription></AlertDialogHeader>
      {resetError ? <p className="text-xs text-destructive" role="alert">{m.studio_reset_failed()}</p> : null}
      <AlertDialogFooter><AlertDialogCancel disabled={resetPending}>{m.series_studio_cancel()}</AlertDialogCancel><AlertDialogAction variant="destructive" disabled={resetPending} onClick={event => { event.preventDefault(); void reset() }}>{resets[resetTarget].confirm}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent> : null}</AlertDialog>
  </div>
}
