import * as uiMessages from '@mina/i18n/messages'
import { useEffect,useRef,useState } from 'react'
import { useMutation,useQueryClient } from '@tanstack/react-query'
import { Link,useNavigate } from '@tanstack/react-router'
import { ArrowLeft,CircleDashed,Library } from 'lucide-react'
import type { ScriptAttachment,ScriptSessionMessage,ScriptStepRun,ScriptSessionArtifact,ScriptStageRun,ScriptDocumentVersion } from '@mina/contracts/modules/screenwriting'
import { scriptUpstreamPendingEpisodes } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useI18n,useMessages } from '../../../app/i18n-provider'
import { ApiClientError,getErrorMessage } from '../../../lib/http'
import { projectKeys } from '../../projects/api/project-keys'
import { useScriptLiveTextStore } from '../store/live-text'
import { productionForScript } from '../../series-studio/api/series-projects.client'
import { StageSplit } from '../../series-studio/components/StageSplit'
import { screenwritingClient } from '../api/screenwriting.client'
import { screenwritingKeys } from '../api/keys'
import { scriptDocumentLabel } from '../domain/document-presentation'
import { canSubmitCheckpoint,checkpointConfirmationExplanation,submitCheckpointConfirmation } from '../domain/checkpoint-confirmation'
import {
isCheckpointConfirmation,
rebaseBlockingStage,
shouldShowStageOutputs,
stepRailItems,
type ScriptStepRailItem,
} from '../domain/session-presentation'
import { buildEpisodeScope } from '../domain/episode-scope'
import {
checkpointConfirmTarget,
confirmedCursorSelection,
configForStage,
maxUnlockedStage,
reopenEpisodeSelection,
reopenedCursorSelection,
scriptCanHandoff,
scriptDeliveryReady,
isEpisodicStage,
stageConfigsFor,
scopedOpenDocument,
stageOutputDocuments,
storyBibleInteraction,
type ScriptStageSlug,
} from '../domain/stage-config'
import {
useDocumentActions,
useScriptDocumentBody,
useScriptDocuments,
useScriptRevisions,
useScriptMessages,
useScriptOutputs,
useScriptOverview,
useScriptStageActions,
useScriptSteps,
useScriptChecks,
} from '../hooks/use-screenwriting'
import { useScriptEvents } from '../hooks/use-script-events'
import { useRecoveryContinuation } from '../hooks/use-recovery-continuation'
import { DocumentPanel } from './DocumentPanel'
import { EpisodeScopePicker } from './EpisodeScopePicker'
import { ScriptMaterialsPanel } from './ScriptMaterialsPanel'
import { ScriptCastPanel } from './ScriptCastPanel'
import { ScriptOutputsCard } from './ScriptOutputsCard'
import { ScriptReviewDialog,type ScriptReviewTarget } from './ScriptReviewDialog'
import { SessionPanel } from './SessionPanel'
import { StageActionBar } from './StageActionBar'
import { StepRail } from './StepRail'
import { ScriptIntegrityPanel } from './ScriptIntegrityPanel'
import { ScriptCheckpointPanel } from './ScriptCheckpointPanel'
import { ScriptDocumentRecoveryDialog } from './ScriptDocumentRecoveryDialog'
import { ScriptStageReopenDialog } from './ScriptStageReopenDialog'
import { ScriptMessageReplayDialog } from './ScriptMessageReplayDialog'
import { ScriptModelSwitcher } from './ScriptModelSwitcher'
import { StageRunNotices } from './StageRunNotices'
import { canEditStageDocument } from '../domain/document-editability'
import { scriptActionScope, scriptStepRetry } from '../domain/step-retry'
import { byEpisodeOrder, documentInStage, revisionDependents, staleInStage, statedEpisodeCount } from '../domain/revision-presentation'
import { ScriptSyncDialog } from './ScriptSyncDialog'
import { StatusDot } from './revision-ui'
import { ScriptEpisodeStructureSheet } from './ScriptEpisodeStructureSheet'

interface ScriptWorkbenchPageProps {
  episode?: number
  scriptId: string
  stage?: ScriptStageSlug
}

const shellClassName = 'flex h-dvh w-full min-w-0 flex-col overflow-hidden bg-background text-foreground'
const headerClassName = 'flex h-12 flex-none items-center gap-2 border-b border-border px-3 max-md:h-auto max-md:flex-wrap max-md:py-2'
const segmentedClassName = 'flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-md bg-muted p-0.5 max-md:order-last max-md:w-full'
const segmentBaseClassName = 'inline-flex shrink-0 items-center whitespace-nowrap rounded-md px-3 py-1 text-sm'

const segmentClassName = (active: boolean, locked: boolean, needsRebase: boolean): string =>
  needsRebase
    ? `${segmentBaseClassName} gap-1.5 text-muted-foreground ${active ? 'bg-raised font-medium' : 'hover:bg-accent'}`
    : active
    ? `${segmentBaseClassName} bg-raised font-medium text-foreground shadow-sm`
    : locked
      ? `${segmentBaseClassName} cursor-not-allowed text-foreground-quaternary`
      : `${segmentBaseClassName} text-muted-foreground transition-colors hover:text-foreground`

/**
 * One stage of one script. The session drives it, the deliverable sits beside
 * it from the moment the stage has one, and the single action that advances the
 * stage lives in the bar at the foot — the same shape as the production
 * workbench, so moving between the two costs nothing.
 */
export function ScriptWorkbenchPage({ episode, scriptId, stage: stageSlug }: ScriptWorkbenchPageProps) {
  const m = useMessages()
  const { locale } = useI18n()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const stageNavigation = useRef<HTMLElement>(null)
  const overview = useScriptOverview(scriptId)
  const configs = stageConfigsFor(overview.data?.stages ?? [])
  const config = configForStage(stageSlug, overview.data?.stages)
  const documents = useScriptDocuments(scriptId)
  const stageSummary = overview.data?.stages.find((item) => item.stage === config.number)
  const stageStatus = stageSummary?.status ?? 'idle'
  const recoveryBlocker = rebaseBlockingStage(overview.data?.stages ?? [], config.number)
  const recoveryBlockerTitle = recoveryBlocker ? (recoveryBlocker.title || stageName(m, recoveryBlocker.stage)) : undefined
  const checks = useScriptChecks(scriptId, config.number, stageStatus !== 'idle')
  const activeRun = overview.data?.activeRun?.stage === config.number ? overview.data.activeRun : undefined
  const steps = useScriptSteps(scriptId, config.number)
  const messages = useScriptMessages(scriptId, config.number, stageStatus !== 'idle')
  const outputs = useScriptOutputs(scriptId, stageSummary?.pendingStepRunId)
  const actions = useScriptStageActions(scriptId, config.number)
  const recoveryContinuation = useRecoveryContinuation(scriptId, async restored => {
    const destination = configs.find(item => item.number === restored.stage)
    if (!destination) return
    const selection = reopenedCursorSelection({ batchSize: destination.batchSize,
      ...(restored.cursorFrom ? { cursorFrom: restored.cursorFrom } : {}) })
    await navigate({ params: { scriptId }, search: { stage: destination.slug,
      ...(selection ? { ep: selection.episode } : {}) }, to: '/script/$scriptId' })
  })
  const [episodeCount, setEpisodeCount] = useState('40')
  const [openDocumentId, setOpenDocumentId] = useState<string>()
  const [panelClosed, setPanelClosed] = useState(false)
  // Each "take me to this document" bumps the pulse: the panel flashes its outline once and takes
  // focus, so the click answers even when the document was already on screen.
  const [locatePulse, setLocatePulse] = useState(0)
  const locateRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (locatePulse) locateRef.current?.focus({ preventScroll: true })
  }, [locatePulse])
  const [panelExpanded, setPanelExpanded] = useState(false)
  const [reviewTarget, setReviewTarget] = useState<ScriptReviewTarget>()
  const [exporting, setExporting] = useState(false)
  const [actionFailure, setActionFailure] = useState<{ text: string; scope: string }>()
  const actionScope = scriptActionScope(scriptId, { stage: config.number, step: stageSummary?.step ?? 1,
    cursorFrom: stageSummary?.cursorFrom, cursorTo: stageSummary?.cursorTo })
  const actionError = actionFailure?.scope === actionScope ? actionFailure.text : undefined
  const setActionError = (text?: string, runState?: ScriptStageRun) => setActionFailure(text
    ? { text, scope: runState ? scriptActionScope(scriptId, runState) : actionScope } : undefined)
  const [operationNotice, setOperationNotice] = useState('')
  const [draftBusy, setDraftBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [checkpointOpen, setCheckpointOpen] = useState(false)
  const [historyOpenRequest, setHistoryOpenRequest] = useState(0)
  const [reopenTarget, setReopenTarget] = useState<{ toStep: number; episodeNumber?: number; notes?: string; attachments?: ScriptAttachment[]; resolve?: (value: boolean) => void }>()
  const [replayTarget, setReplayTarget] = useState<{ message?: ScriptSessionMessage; stepRun?: ScriptStepRun; note: string; attachments: ScriptAttachment[]; resolve?: (value: boolean) => void }>()
  const [documentRecovery, setDocumentRecovery] = useState<ScriptDocumentVersion>()
  const scriptEvents = useScriptEvents(scriptId)
  const revisions = useScriptRevisions(scriptId)
  const documentActions = useDocumentActions(scriptId)
  const [syncOpen, setSyncOpen] = useState(false)
  const [structureOpenRequest, setStructureOpenRequest] = useState(0)
  const [countHintsKept, setCountHintsKept] = useState(readKeptCountHints)
  // A draft opened from another stage waits here while the page moves to its stage.
  const pendingOpen = useRef<ScriptReviewTarget | undefined>(undefined)

  const episodes = overview.data?.episodes ?? []
  const selectedEpisodeNumber = episode ?? stageSummary?.cursorFrom ?? episodes[0]?.number
  const selectedEpisode = episodes.find((item) => item.number === selectedEpisodeNumber)
  const allDocuments = documents.data ?? []
  const activeStepDefinition = stageSummary?.steps.find(item => item.no === stageSummary.step)
  const episodic = isEpisodicStage(config)
  const viewingExecution = !episodic || selectedEpisodeNumber === undefined
    || selectedEpisodeNumber >= (stageSummary?.cursorFrom ?? selectedEpisodeNumber) && selectedEpisodeNumber <= (stageSummary?.cursorTo ?? selectedEpisodeNumber)
  const readingStepDefinition = viewingExecution ? activeStepDefinition : stageSummary?.steps.findLast(step =>
    allDocuments.some(document => document.episodeId === selectedEpisode?.id && document.hasContent
      && (step.outputDocumentIds ? step.outputDocumentIds.includes(document.id) : step.outputDocTypes?.includes(document.docType))))
  const activeOutputTypes = readingStepDefinition?.outputDocTypes
  const openDocument = scopedOpenDocument({
    documents: allDocuments,
    ...(openDocumentId ? { explicitDocumentId: openDocumentId } : {}),
    primaryDocType: activeOutputTypes?.[0] ?? config.docType,
    ...(readingStepDefinition?.outputDocumentIds ? { primaryDocumentIds: readingStepDefinition.outputDocumentIds } : {}),
    ...(selectedEpisode && episodic ? { selectedEpisodeId: selectedEpisode.id } : {}),
  })
  // Lists carry summaries; only the open document's body is read, once per version.
  const openBody = useScriptDocumentBody(openDocument)
  const openFullDocument = openBody.data?.id === openDocument?.id ? openBody.data : undefined
  const openOutput = outputs.data?.find((item) => item.documentId === openDocument?.id)
  const reviewDocument = allDocuments.find((item) => item.id === reviewTarget?.documentId)
  const currentStepRun = steps.data?.find((item) => item.status === 'running')
    ?? steps.data?.find((item) => item.id === stageSummary?.pendingStepRunId)
    ?? steps.data?.find((item) => item.step === stageSummary?.step)
  const violations = currentStepRun?.violations ?? []
  const unlockedStage = overview.data ? maxUnlockedStage(overview.data.stages) : 1
  // 输出列表跟随阅读单位：正在看的这一集。不该把 40 集的产物一次铺开——那是文件夹，不是「这一步在写什么」。
  const visibleEpisodes = episodic && selectedEpisodeNumber
    ? episodes.filter((item) => item.number === selectedEpisodeNumber)
    : episodes
  const stageDocuments = stageOutputDocuments(config, allDocuments, visibleEpisodes.map((item) => item.id))
  const finalDocument = stageDocuments.find(document => document.hasContent
    && (!episodic ? !document.episodeId : document.episodeId === selectedEpisode?.id))
  const currentStepDocuments = readingStepDefinition?.outputDocumentIds
    ? allDocuments.filter(item => readingStepDefinition.outputDocumentIds!.includes(item.id)
      && (!episodic || !item.episodeId || visibleEpisodes.some(episode => episode.id === item.episodeId)))
    : stageDocuments
  const bibleInteraction = storyBibleInteraction(allDocuments, episodes)
  // A completed stage is revised in place: any of its manuscripts can be edited,
  // adopted, or synced with upstream (docs/design/script-revision-sync).
  const stageDone = stageStatus === 'stage_done'
  const revisionStates = revisions.data ?? []
  const stageScope = { number: config.number, docTypes: config.docTypes }
  const stageManuscripts = allDocuments.filter(item => documentInStage(item, stageScope)).sort(byEpisodeOrder(episodes))
  const staleHere = staleInStage(revisionStates, allDocuments, stageScope)
  // A stage still being written syncs its adopted manuscripts outside the cursor; the cursor's own are being rewritten.
  const syncableStale = stageDone ? staleHere : staleHere.filter(state => {
    const document = allDocuments.find(item => item.id === state.id)
    const number = episodes.find(item => item.id === document?.episodeId)?.number
    return Boolean(document?.finalizedVersion && number !== undefined
      && (number < (stageSummary?.cursorFrom ?? 0) || number > (stageSummary?.cursorTo ?? Number.MAX_SAFE_INTEGER)))
  })
  // The stage this one follows episode by episode, and which episodes still wait for it.
  const followedConfig = stageSummary?.follows !== undefined ? configs.find(item => item.number === stageSummary.follows) : undefined
  const upstreamWaiting = (from: number | undefined, to: number | undefined) => followedConfig && from && to
    ? scriptUpstreamPendingEpisodes({ docTypes: followedConfig.docTypes, documents: allDocuments, episodes, from, to }) : []
  const waitingEpisodes = followedConfig ? new Set(upstreamWaiting(1, overview.data?.script.totalEpisodes ?? episodes.length)) : undefined
  // Each episode's state on the strip comes from the stage's own deliverable for it.
  const deliverables = episodic ? allDocuments.filter(item => item.docType === config.docType && item.episodeId) : []
  const episodeNumbers = (predicate: (document: (typeof allDocuments)[number]) => boolean) =>
    new Set(deliverables.filter(predicate).flatMap(document => episodes.filter(item => item.id === document.episodeId).map(item => item.number)))
  const staleIds = new Set(staleHere.map(state => state.id))
  const episodeScope = buildEpisodeScope({
    batchSize: config.batchSize, cursorFrom: stageSummary?.cursorFrom, cursorTo: stageSummary?.cursorTo, status: stageStatus,
    totalEpisodes: overview.data?.script.totalEpisodes,
    adopted: episodeNumbers(document => Boolean(document.finalizedVersion)),
    review: episodeNumbers(document => Boolean(document.autoAdoptedVersion && document.autoAdoptedVersion === document.finalizedVersion)),
    stale: episodeNumbers(document => staleIds.has(document.id)),
  })
  const reviewCount = episodeScope?.episodes.filter(item => item.state === 'review').length ?? 0
  const firstReview = episodeScope?.episodes.find(item => item.state === 'review')?.number
  const openRevision = openDocument ? revisionStates.find(item => item.id === openDocument.id) : undefined
  const agentRunning = actions.run.isPending || recoveryContinuation.isPending
  const running = agentRunning || actions.start.isPending || Boolean(steps.data?.some((item) => item.status === 'running'))
  // Between two automatically continued steps nothing is running, but the server is about to start the next one.
  const autoContinuing = Boolean(stageSummary?.autoContinue && stageStatus === 'running')
  // Auto-write drives the stage on the server; the author reads and edits adopted episodes meanwhile.
  const autoWriting = stageSummary?.autoWrite?.status === 'running'
  const busy = confirming || running || autoContinuing || autoWriting || !steps.isSuccess || draftBusy || checkpointOpen || Boolean(reopenTarget) || Boolean(replayTarget) || Boolean(documentRecovery) || actions.gate.isPending || actions.advance.isPending || actions.reopen.isPending
    || checks.revalidate.isPending
  const step = stageSummary?.step ?? 1
  const totalSteps = stageSummary?.totalSteps ?? config.steps
  const executionRailItems = stepRailItems(stageSummary, config.steps, m)
  const railItems = stepRailItems(stageSummary, config.steps, m, { documents: allDocuments,
    episodeId: episodic ? selectedEpisode?.id : undefined, inExecutionCursor: viewingExecution })
  const currentStepTitle = executionRailItems.find((item) => item.no === step)?.title
    ?? m.script_workbench_step_label({ number: step })
  const viewedStep = stageSummary?.steps.find(item => item.outputDocumentIds ? item.outputDocumentIds.includes(openDocument?.id ?? '') : item.outputDocTypes?.includes(openDocument?.docType ?? ''))
  const documentPanelOpen = Boolean(openDocument) && !panelClosed
  const outputsCardVisible = shouldShowStageOutputs({ hasDocument: Boolean(openDocument), panelClosed })
  const actionErrorMessage = (error: unknown) => error instanceof ApiClientError && error.code === 'SCRIPT_STAGE_STATE_CONFLICT'
    ? uiMessages.ui_the_step_or_pending_draft_changed_the_page_has({}, { locale })
    : getErrorMessage(error, m.script_workbench_action_failed())
  const showActionError = (error: unknown) => setActionError(actionErrorMessage(error))
  // Delivery opens the script's production (created on first delivery, named after the script)
  // on its script stage with the import already pointed at this script.
  const handoff = useMutation({
    mutationFn: () => productionForScript({ id: scriptId, title: overview.data?.script.title ?? '' }),
    onError: showActionError,
    onSuccess: (projectId) => {
      void queryClient.invalidateQueries({ queryKey: projectKeys.all })
      void navigate({ params: { projectId }, search: { script: scriptId, stage: 'script' }, to: '/studio/$projectId' })
    },
  })
  // Text read along during a run is dropped shortly after the run ends; by then the delivered
  // draft has replaced it, and a run that failed stops showing a manuscript that was never saved.
  useEffect(() => {
    if (running) return
    const timer = window.setTimeout(() => useScriptLiveTextStore.getState().clear(), 3000)
    return () => window.clearTimeout(timer)
  }, [running])
  const startStage = () => {
    setActionError(undefined)
    actions.start.mutate(undefined, { onError: showActionError })
  }
  const uncertainControl = (error: unknown) => Boolean(error && (!(error instanceof ApiClientError) || error.status >= 500))
  const retryAdvance = uncertainControl(actions.advance.error) && actions.advance.variables
  const retryReopen = !reopenTarget && uncertainControl(actions.reopen.error) && actions.reopen.variables
  const retryOperation = () => {
    setActionError(undefined)
    const callbacks = { onError: showActionError, onSuccess: () => setOperationNotice(uiMessages.ui_the_last_operation_completed_and_the_page_has_refreshed({}, { locale })) }
    if (retryAdvance) actions.advance.mutate(retryAdvance, { ...callbacks, onSuccess: result => {
      callbacks.onSuccess()
      if (retryAdvance.decision === 'confirm' && result.item.status === 'stage_done') recoveryContinuation.continueAfter(result.item.stage)
    } })
    else if (retryReopen) actions.reopen.mutate(retryReopen, callbacks)
  }

  useEffect(() => {
    setOpenDocumentId(undefined)
    setPanelClosed(false)
    setPanelExpanded(false)
    setReviewTarget(undefined)
    setDocumentRecovery(undefined)
    setReopenTarget(undefined)
    setReplayTarget(undefined)
    setOperationNotice('')
    const target = pendingOpen.current
    pendingOpen.current = undefined
    if (target) { setOpenDocumentId(target.documentId); setReviewTarget(target) }
  }, [config.number, scriptId])
  useEffect(() => {
    stageNavigation.current?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [config.number])
  useEffect(() => {
    // The episode selector is the source of truth. Even a previously opened
    // global plan must yield when the writer intentionally switches episodes;
    // artifact clicks within the same episode can still override the panel.
    setOpenDocumentId(id => allDocuments.find(document => document.id === id)?.episodeId === selectedEpisode?.id ? id : undefined)
    setReviewTarget(target => allDocuments.find(document => document.id === target?.documentId)?.episodeId === selectedEpisode?.id ? target : undefined)
  }, [selectedEpisode?.id])
  useEffect(() => {
    if (!overview.data || config.number <= unlockedStage) return
    const target = configs.find((item) => item.number === unlockedStage) ?? config
    void navigate({ params: { scriptId }, replace: true, search: { stage: target.slug }, to: '/script/$scriptId' })
  }, [config.number, navigate, overview.data, scriptId, unlockedStage])
  useEffect(() => {
    if (!episodic || !visibleEpisodes.length) return
    if (visibleEpisodes.some((item) => item.number === selectedEpisodeNumber)) return
    const first = visibleEpisodes[0]
    if (first) void navigate({
      params: { scriptId },
      replace: true,
      search: { ep: first.number, stage: config.slug },
      to: '/script/$scriptId',
    })
  }, [config.number, config.slug, navigate, scriptId, selectedEpisodeNumber, visibleEpisodes])

  if (overview.isLoading) {
    return <div className="grid h-dvh place-items-center bg-background text-caption text-muted-foreground">{m.script_workbench_loading()}</div>
  }
  if (!overview.data) {
    return <div className="grid h-dvh place-items-center bg-background text-caption text-destructive">{m.script_workbench_load_failed()}</div>
  }

  const script = overview.data.script
  const doneStages = overview.data.stages.filter((item) => item.status === 'stage_done').length
  // The last stage's adopted result is the work; only an episodic delivery can go to production.
  const deliveryStage = configs.at(-1)?.number === config.number
  const deliveryReady = deliveryStage && scriptDeliveryReady(overview.data)
  const handoffReady = deliveryStage && scriptCanHandoff(overview.data)
  const confirmTarget = checkpointConfirmTarget({
    ...(stageSummary?.cursorTo ? { cursorTo: stageSummary.cursorTo } : {}),
    batchSize: config.batchSize,
    step,
    ...(script.totalEpisodes ? { totalEpisodes: script.totalEpisodes } : {}),
    totalSteps,
  })
  // Where confirming this cursor leads, and whether that episode waits for the stage this one follows.
  const nextCursorFrom = (stageSummary?.cursorTo ?? 0) + 1
  const nextWaits = confirmTarget === 'next_episode' && followedConfig && upstreamWaiting(nextCursorFrom, nextCursorFrom).length > 0
  const nextStepTitle = confirmTarget === 'next_step'
    ? railItems.find((item) => item.no === step + 1)?.title ?? m.script_workbench_step_label({ number: step + 1 })
    : railItems[0]?.title ?? m.script_workbench_step_label({ number: 1 })
  const currentStageTitle = config.title || stageName(m, config.number)
  const followingRecoveryStage = overview.data.stages.slice(overview.data.stages.findIndex(item => item.stage === config.number) + 1)
    .find(item => item.status !== 'idle')
  const nextRecoveryTitle = followingRecoveryStage?.status === 'needs_rebase'
    ? (followingRecoveryStage.title || stageName(m, followingRecoveryStage.stage)) : undefined

  const selectStage = (slug: ScriptStageSlug) => {
    if (draftBusy) return
    void navigate({ params: { scriptId }, search: { stage: slug }, to: '/script/$scriptId' })
  }
  const selectEpisode = (number: number) => !draftBusy && void navigate({
    params: { scriptId },
    search: { ep: number, stage: config.slug },
    to: '/script/$scriptId',
  })
  // Opens any manuscript of this stage, moving the episode scope to it first.
  const openManuscript = (documentId: string) => {
    const target = allDocuments.find(item => item.id === documentId)
    if (!target || (draftBusy && documentId !== openDocument?.id)) return
    const number = episodes.find(item => item.id === target.episodeId)?.number
    if (number && episodic && number !== selectedEpisodeNumber) {
      selectEpisode(number)
    }
    setOpenDocumentId(documentId)
    setPanelClosed(false)
  }
  /** Opens a manuscript's draft on the stage that owns it, moving there first when needed. */
  const openDraft = (documentId: string, proposalId: string) => {
    const target = allDocuments.find(item => item.id === documentId)
    const owner = target && configs.find(item => documentInStage(target, { number: item.number, docTypes: item.docTypes }))
    if (!target || !owner || owner.number === config.number) { openManuscript(documentId); setReviewTarget({ documentId, proposalId }); return }
    const number = episodes.find(item => item.id === target.episodeId)?.number
    pendingOpen.current = { documentId, proposalId }
    void navigate({ params: { scriptId }, to: '/script/$scriptId', search: { stage: owner.slug, ...(number && isEpisodicStage(owner) ? { ep: number } : {}) } })
  }
  // An adopted plan that states another episode total than the script has: offer to align either side.
  const statedTotal = stageDone && !episodic && openDocument && openRevision && !openRevision.workingChanges && !openRevision.pendingRevision
    && openFullDocument ? statedEpisodeCount(openFullDocument.content) : undefined
  const totalEpisodes = overview.data.script.totalEpisodes
  const countHintKey = openDocument && totalEpisodes ? `${openDocument.id}:${openDocument.version}:${totalEpisodes}` : ''
  const episodeCountHint = openDocument && statedTotal && totalEpisodes && statedTotal !== totalEpisodes && !countHintsKept.includes(countHintKey) ? {
    stated: statedTotal, total: totalEpisodes,
    onRevise: () => { documentActions.revise.mutate({ documentId: openDocument.id, purpose: 'amend', instruction: m.script_revision_episodes_instruction({ total: totalEpisodes }) }, { onError: showActionError }) },
    onAppend: async () => {
      const result = await actions.appendEpisodes.mutateAsync(statedTotal - totalEpisodes)
      setOperationNotice(m.script_episodes_append_done({ count: statedTotal - totalEpisodes, from: totalEpisodes + 1 }))
      return result
    },
    onOpenStructure: () => setStructureOpenRequest(request => request + 1),
    onDismiss: () => setCountHintsKept(keepCountHint(countHintKey)),
  } : undefined
  const revisionTarget = openDocument && stageManuscripts.some(item => item.id === openDocument.id) ? openDocument : finalDocument ?? stageManuscripts[0]
  // Precise repair (design §4): an adopted episode outside the cursor is revised in place while the stage writes on.
  const openEpisodeNumber = episodes.find(item => item.id === openDocument?.episodeId)?.number
  const repairingAdopted = !stageDone && episodic && Boolean(openDocument?.finalizedVersion) && openEpisodeNumber !== undefined
    && stageManuscripts.some(item => item.id === openDocument?.id)
    && (openEpisodeNumber < (stageSummary?.cursorFrom ?? 0) || openEpisodeNumber > (stageSummary?.cursorTo ?? Number.MAX_SAFE_INTEGER))
  const revisable = stageDone || repairingAdopted
  // The outputs list is a toggle for the panel: the same chip closes what it
  // opened, and any other chip swaps the panel to that document.
  const showDocument = (documentId: string) => {
    if (draftBusy && documentId !== openDocument?.id) return
    setPanelClosed(!panelClosed && documentId === openDocument?.id)
    setOpenDocumentId(documentId)
  }
  const locateDocument = (documentId: string) => {
    if (draftBusy && documentId !== openDocument?.id) return
    setPanelClosed(false)
    setOpenDocumentId(documentId)
  }
  const revealDocument = (documentId: string) => {
    if (draftBusy && documentId !== openDocument?.id) return
    locateDocument(documentId)
    setLocatePulse(pulse => pulse + 1)
  }
  // An artifact card opens the review, because reviewing is what it is for.
  // The panel follows so the document behind the diff is the one on screen.
  const showArtifact = (artifact: ScriptSessionArtifact) => {
    setOpenDocumentId(artifact.documentId)
    setPanelClosed(false)
    setReviewTarget({ documentId: artifact.documentId, proposalId: artifact.proposalId })
    if (artifact.episodeNumber && episodic) selectEpisode(artifact.episodeNumber)
  }
  const operationState = checks.query.data?.stageRun ?? activeRun
  const stepRetry = scriptStepRetry(checks.query.data, locale)
  const operationGuard = () => ({ requestId: crypto.randomUUID(), expectedStateRevision: operationState?.stateRevision ?? 1,
    expectedPendingStepRunId: operationState?.pendingStepRunId ?? null })
  const run = async (note?: string, after?: ScriptStageRun, attachments?: ScriptAttachment[], generationKey?: string, proceedWithoutUpstream = false): Promise<boolean> => {
    setActionError(undefined)
    try {
      const result = await actions.run.mutateAsync({ requestId: crypto.randomUUID(), expectedStateRevision: (after ?? operationState)?.stateRevision ?? 1,
        ...(generationKey ? { generationKey } : {}), ...(proceedWithoutUpstream ? { proceedWithoutUpstream: true } : {}),
        ...(note ? { note } : {}), ...(attachments?.length ? { attachments: attachments.map(({ mediaObjectId, name, contentHash, textRef }) => ({ mediaObjectId, name, contentHash, ...(textRef ? { textRef } : {}) })) } : {}) })
      // A step that adopted itself is followed by the server, which runs the next step on its own.
      if (result.stageRun.status === 'stage_done' && nextRecoveryTitle) recoveryContinuation.continueAfter(result.stageRun.stage)
      return true
    } catch (error) {
      // The followed stage has not adopted this episode: the bar offers the two ways on. A request typed
      // into the composer still gets an answer, so it is not dropped without a word.
      if (error instanceof ApiClientError && error.code === 'SCRIPT_EPISODE_UPSTREAM_PENDING') {
        if (note || attachments?.length) setActionError(actionErrorMessage(error), after ?? operationState)
        return false
      }
      setActionError(actionErrorMessage(error), after ?? operationState); return false
    }
  }
  /** Opens the followed stage at the first episode this stage is waiting for. */
  const openUpstream = (episode: number) => {
    if (!followedConfig || draftBusy) return
    void navigate({ params: { scriptId }, to: '/script/$scriptId', search: { stage: followedConfig.slug, ep: episode } })
  }
  const syncReopenedCursor = (cursorFrom?: number) => {
    const selection = reopenedCursorSelection({
      batchSize: config.batchSize,
      ...(cursorFrom ? { cursorFrom } : {}),
    })
    if (!selection) return
    void navigate({
      params: { scriptId },
      replace: true,
      search: { ep: selection.episode, stage: config.slug },
      to: '/script/$scriptId',
    })
  }
  // A human checkpoint is the decision boundary; starting the next configured
  // step after acceptance is mechanical and should not require another click.
  const confirm = async () => {
    if (busy) return
    setActionError(undefined)
    setOperationNotice('')
    setConfirming(true)
    try {
      await submitCheckpointConfirmation(checks.query.data, {
        revalidate: (current) => checks.revalidate.mutateAsync({ requestId: crypto.randomUUID(), expectedStateRevision: current.stateRevision! }),
        confirm: async (current) => {
          const result = await actions.advance.mutateAsync({ decision: 'confirm', requestId: crypto.randomUUID(),
            expectedStateRevision: current.stateRevision!, expectedPendingStepRunId: current.pendingStepRunId ?? null })
          if (result.item.status === 'stage_done' && nextRecoveryTitle) {
            recoveryContinuation.continueAfter(result.item.stage)
            return
          }
          if (result.item.status !== 'running') return
          const selection = confirmedCursorSelection({
            batchSize: config.batchSize,
            ...(result.item.cursorFrom ? { cursorFrom: result.item.cursorFrom } : {}),
            target: confirmTarget,
          })
          if (selection) void navigate({
            params: { scriptId },
            replace: true,
            search: { ep: selection.episode, stage: config.slug },
            to: '/script/$scriptId',
          })
          // The next episode waits for the stage this one follows: the bar asks instead of writing without it.
          if (selection && upstreamWaiting(result.item.cursorFrom, result.item.cursorTo).length) return
          run(undefined, result.item)
        },
      })
    } catch (error) { showActionError(error) }
    finally { setConfirming(false) }
  }
  const amendAdopted = async (note: string, attachments: ScriptAttachment[]): Promise<boolean> => {
    if (!revisionTarget) return false
    if (attachments.length) { setActionError(m.script_revision_attachments_unsupported()); return false }
    try {
      await documentActions.revise.mutateAsync({ documentId: revisionTarget.id, purpose: 'amend', instruction: note })
      openManuscript(revisionTarget.id)
      return true
    } catch (error) { showActionError(error); return false }
  }
  const sendRevision = async (note: string, attachments: ScriptAttachment[] = [], editedMessage?: ScriptSessionMessage): Promise<boolean> => {
    setActionError(undefined)
    if (editedMessage) return new Promise(resolve => setReplayTarget({ message: editedMessage, note, attachments, resolve }))
    if (!attachments.length && stageStatus === 'awaiting_checkpoint' && isCheckpointConfirmation(note)) {
      await confirm()
      return true
    }
    if (repairingAdopted) return amendAdopted(note, attachments)
    if (stageStatus === 'awaiting_checkpoint' || stageStatus === 'blocked') {
      try {
        const result = await actions.advance.mutateAsync({ decision: 'revise', deferMessage: true, notes: note || uiMessages.ui_revise_using_attachments({}, { locale }), ...operationGuard() })
        return run(note, result.item, attachments)
      } catch (error) { showActionError(error); return false }
    }
    if (stageStatus === 'stage_done') return amendAdopted(note, attachments)
    if (stageStatus === 'needs_rebase') {
      return new Promise(resolve => setReopenTarget({ ...reopenEpisodeSelection(config, selectedEpisodeNumber), notes: note || uiMessages.ui_revise_using_attachments({}, { locale }), attachments, toStep: step, resolve }))
    }
    return run(note, undefined, attachments)
  }
  const retryGeneration = () => {
    if (!stepRetry) return
    setActionError(undefined)
    actions.advance.mutate({ decision: 'revise', deferMessage: true, notes: stepRetry.controlNotes, ...operationGuard() }, {
      onError: showActionError,
      onSuccess: result => { void run(stepRetry.note, result.item, stepRetry.attachments, stepRetry.generationKey) },
    })
  }
  const reopen = () => {
    setActionError(undefined)
    if (stageStatus === 'needs_rebase' && !recoveryBlocker) {
      const previous = [...overview.data.stages.slice(0, overview.data.stages.findIndex(item => item.stage === config.number))]
        .reverse().find(item => item.status === 'stage_done')
      if (previous) { recoveryContinuation.continueAfter(previous.stage); return }
    }
    setReopenTarget({ ...reopenEpisodeSelection(config, selectedEpisodeNumber), toStep: 1 })
  }
  const download = () => {
    setExporting(true)
    setActionError(undefined)
    void screenwritingClient.scripts.export(scriptId)
      .then((blob) => downloadBlob(`script-${scriptId}.txt`, blob))
      .catch(showActionError)
      .finally(() => setExporting(false))
  }

  return (
    <div className={shellClassName}>
      <header className={headerClassName}>
        <Button asChild aria-label={m.script_workbench_back()} size="icon-sm" variant="ghost">
          {/* A market trial script returns to its listing; it lives nowhere else. */}
          {script.marketTrialListingId
            ? <Link to="/market/$listingId" params={{ listingId: script.marketTrialListingId }}><ArrowLeft aria-hidden="true" /></Link>
            : <Link to="/script"><ArrowLeft aria-hidden="true" /></Link>}
        </Button>
        <strong className="max-w-48 flex-none truncate text-sm font-semibold max-md:hidden">{script.title}</strong>
        {script.marketTrialListingId ? <span title={m.market_trial_script_banner()} className="flex-none rounded-full bg-muted px-2 py-0.5 text-xs text-foreground-secondary">{m.market_trial_badge()}</span> : null}
        <nav ref={stageNavigation} aria-label={m.script_workbench_stage_navigation()} className={`${segmentedClassName} ml-1`}>
          {configs.map((item) => {
            const locked = item.number > unlockedStage
            const needsRebase = overview.data.stages.find(stage => stage.stage === item.number)?.status === 'needs_rebase'
            const toSync = needsRebase ? 0 : staleInStage(revisionStates, allDocuments, { number: item.number, docTypes: item.docTypes }).length
            return (
              <button
                aria-current={item.number === config.number ? 'step' : undefined}
                className={segmentClassName(item.number === config.number, locked, needsRebase)}
                data-stage-status={needsRebase ? 'needs_rebase' : undefined}
                disabled={locked || draftBusy}
                key={item.slug}
                onClick={() => selectStage(item.slug)}
                title={needsRebase ? uiMessages.ui_needs_rerun_previous_manuscripts_remain_available({}, { locale }) : locked ? m.script_workbench_stage_locked_hint() : undefined}
                type="button"
              >
                {needsRebase ? <CircleDashed aria-hidden="true" className="size-3.5 shrink-0" /> : null}
                {item.title || stageName(m, item.number)}
                {needsRebase ? <span className="text-micro max-lg:sr-only">{uiMessages.ui_needs_rerun({}, { locale })}</span> : null}
                {toSync ? <StatusDot tone="attention" label={m.script_sync_stage_dot({ count: toSync })} className="ml-1.5" /> : null}
              </button>
            )
          })}
        </nav>
        <span className="ml-2 flex-none text-xs text-muted-foreground max-xl:hidden">
          {doneStages} / {configs.length}
        </span>

        <div className="ml-auto flex flex-none items-center gap-1">
          {episodeScope && episodes.length ? (
            <EpisodeScopePicker
              disabled={draftBusy}
              locale={locale}
              onSelectEpisode={selectEpisode}
              scope={episodeScope}
              {...(['running', 'awaiting_checkpoint'].includes(stageStatus) && !script.marketTrialListingId ? { autoWrite: {
                state: stageSummary?.autoWrite, step, totalSteps,
                available: autoWriting || (!confirming && !running && !autoContinuing && !draftBusy && !actions.advance.isPending),
                onStart: async (toEpisode: number) => {
                  setActionError(undefined)
                  await screenwritingClient.stages.startAutoWrite(scriptId, config.number, { toEpisode, ...(operationState?.stateRevision ? { expectedStateRevision: operationState.stateRevision } : {}) })
                  await queryClient.invalidateQueries({ queryKey: screenwritingKeys.overview(scriptId) })
                },
                onStop: async () => {
                  await screenwritingClient.stages.stopAutoWrite(scriptId, config.number)
                  await queryClient.invalidateQueries({ queryKey: screenwritingKeys.overview(scriptId) })
                },
              } } : {})}
              {...(followedConfig && waitingEpisodes?.size ? { waiting: { title: followedConfig.title || stageName(m, followedConfig.number), episodes: waitingEpisodes } } : {})}
              {...(selectedEpisodeNumber ? { viewedEpisode: selectedEpisodeNumber } : {})}
              {...(!running && !busy && overview.data.script.totalEpisodes ? { onAppend: async (count: number) => {
                const from = (overview.data.script.totalEpisodes ?? 0) + 1
                const result = await actions.appendEpisodes.mutateAsync(count)
                setOperationNotice(m.script_episodes_append_done({ count, from }))
                if (result.extended?.stage === config.number) syncReopenedCursor(result.extended.cursorFrom)
              } } : {})}
            />
          ) : null}
          {overview.data.script.totalEpisodes && episodes.length ? <ScriptEpisodeStructureSheet scriptId={scriptId} episodes={episodes} documents={allDocuments}
            stages={configs.filter(isEpisodicStage).map(item => ({ number: item.number, title: item.title || stageName(m, item.number), docTypes: item.docTypes }))}
            busy={busy || overview.data.stages.some(item => item.cursorFrom && ['running', 'awaiting_checkpoint', 'blocked'].includes(item.status))}
            onNotice={setOperationNotice}
            onOpenDraft={openDraft} openRequest={structureOpenRequest} /> : null}
          {overview.data?.script ? <ScriptMaterialsPanel script={overview.data.script} documents={allDocuments} busy={busy} zh={locale === 'zh-Hans'} episodeUpstream={episodic && configs.slice(0, configs.findIndex(item => item.number === config.number)).some(isEpisodicStage)} previousTypes={configs.slice(0, configs.findIndex(item => item.number === config.number)).flatMap(item => [...item.docTypes])} /> : null}
          <ScriptCastPanel scriptId={scriptId} documents={allDocuments} zh={locale === 'zh-Hans'} />
          {bibleInteraction.showEntry ? (
            <Button asChild size="sm" variant="ghost">
              <Link params={{ scriptId }} to="/script/$scriptId/bible">
                <Library aria-hidden="true" />
                {m.script_workbench_bible()}
              </Link>
            </Button>
          ) : null}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-10 min-w-0 flex-none items-center gap-3 border-b border-border px-3">
          <StepRail items={railItems} running={running} selectedStep={viewedStep?.no} onSelect={number => {
            if (draftBusy) return
            const selected = stageSummary?.steps.find(item => item.no === number)
            const document = allDocuments.find(item => (selected?.outputDocumentIds ? selected.outputDocumentIds.includes(item.id) : selected?.outputDocTypes?.includes(item.docType)) && (selectedEpisode && episodic ? item.episodeId === selectedEpisode.id : !item.episodeId))
            if (document) revealDocument(document.id)
          }} />
          {finalDocument ? <Button size="sm" variant="ghost" aria-pressed={documentPanelOpen && openDocument?.id === finalDocument.id}
            className="h-7 shrink-0 text-xs aria-pressed:bg-accent aria-pressed:text-foreground" onClick={() => revealDocument(finalDocument.id)}>
            {m.script_authoring_stage_result()}
          </Button> : null}
          {syncableStale.length ? <Button size="xs" variant="ghost" className="ml-auto shrink-0 gap-1.5 text-foreground-secondary"
            title={m.script_sync_badge_title({ count: syncableStale.length })} disabled={busy} onClick={() => setSyncOpen(true)}>
            <StatusDot tone="attention" />{m.script_sync_badge({ count: syncableStale.length })}
          </Button> : null}
          <span className={cn('flex-none text-xs tabular-nums text-muted-foreground', !syncableStale.length && 'ml-auto')}>
            {reviewCount ? <>
              <button type="button" className="text-foreground-secondary transition-colors hover:text-foreground disabled:pointer-events-none"
                disabled={draftBusy || firstReview === undefined} onClick={() => firstReview && selectEpisode(firstReview)}>
                {m.script_review_count({ count: reviewCount })}
              </button>
              <span aria-hidden="true" className="px-1.5 text-border">·</span>
            </> : null}
            {episodeScope?.current ? (
              <>
                <span className="text-foreground-secondary">
                  {episodeScope.current.from === episodeScope.current.to
                    ? uiMessages.ui_ep({ value1: episodeScope.current.from }, { locale })
                    : uiMessages.ui_ep_2({ value1: episodeScope.current.from, value2: episodeScope.current.to }, { locale })}
                </span>
                <span aria-hidden="true" className="px-1.5 text-border">·</span>
              </>
            ) : null}
            {stageStatus === 'needs_rebase' ? uiMessages.ui_needs_rerun({}, { locale }) : m.script_workbench_step_of({ current: step, total: totalSteps })}
          </span>
        </div>

        <StageRunNotices scriptId={scriptId} summary={stageSummary} />

        <div className="min-h-0 flex-1">
          <StageSplit
            asideDefaultSize={panelExpanded ? '92%' : '46%'}
            asideMaxSize="92%"
            asideMinSize="30%"
            id={`mina.script-workbench.${config.number}`}
            {...(documentPanelOpen && openDocument
              ? {
                  aside: (
                    <div ref={locateRef} tabIndex={-1} className="relative h-full min-h-0 outline-none">
                      <DocumentPanel
                        key={openDocument.id}
                        interactionLocked={running || !steps.isSuccess || confirming || actions.advance.isPending || actions.reopen.isPending || actions.gate.isPending}
                        allowDocumentEdit={(repairingAdopted && !running) || (stageDone || viewingExecution && (!viewedStep || viewedStep.no === step)) && canEditStageDocument({ status: stageStatus, working: running || !steps.isSuccess,
                          transitioning: confirming || actions.advance.isPending || actions.reopen.isPending || actions.gate.isPending })}
                        document={openFullDocument}
                        {...(!openFullDocument ? { loading: openBody.isError ? 'failed' as const : 'pending' as const } : {})}
                        episodes={episodes}
                        expanded={panelExpanded}
                        onClose={() => setPanelClosed(true)}
                        onDraftBusyChange={setDraftBusy}
                        onOpenReview={() => setReviewTarget({
                          documentId: openDocument.id,
                          ...(openOutput?.proposalId ? { proposalId: openOutput.proposalId } : {}),
                        })}
                        onToggleExpanded={() => setPanelExpanded(!panelExpanded)}
                        {...(openOutput?.proposalId ? { proposalId: openOutput.proposalId }
                          : revisable && openRevision?.pendingRevision ? { proposalId: openRevision.pendingRevision.proposalId } : {})}
                        {...(revisable ? { revision: {
                          state: openRevision,
                          dependents: revisionDependents(openDocument.id, revisionStates, allDocuments),
                          onViewChanges: (fromVersion: number) => setReviewTarget({ documentId: openDocument.id, compare: { fromVersion } }),
                          onViewDraft: (proposalId: string) => setReviewTarget({ documentId: openDocument.id, proposalId }),
                          onViewUpstream: reference => setReviewTarget({ documentId: reference.documentId, compare: { fromVersion: reference.fromVersion, toVersion: reference.toVersion } }),
                          ...(episodeCountHint ? { episodeCount: episodeCountHint } : {}),
                        } } : {})}
                        violations={violations}
                      />
                      {locatePulse ? <span key={locatePulse} aria-hidden="true" data-testid="document-locate-flash" onAnimationEnd={() => setLocatePulse(0)}
                        className="mina-locate-flash pointer-events-none absolute inset-0 rounded-md ring-2 ring-ring" /> : null}
                    </div>
                  ),
                }
              : {})}
          >
            <div className="relative h-full min-h-0">
              <SessionPanel
                key={`${scriptId}:${config.number}`}
                {...(overview.data ? { modelControl: <>
                  <ScriptModelSwitcher script={overview.data.script} disabled={busy} />
                </> } : {})}
                {...(documentPanelOpen && openDocument ? { activeDocumentId: openDocument.id } : {})}
                busy={(repairingAdopted ? draftBusy || documentActions.revise.isPending : busy) || Boolean(recoveryBlocker)}
                documents={allDocuments}
                stageRun={operationState}
                generationDetails={<ScriptIntegrityPanel locale={locale} checks={checks} busy={busy} onLocate={locateDocument} />}
                emptyState={<StageIntro stage={currentStageTitle} steps={railItems}
                  {...(stageStatus === 'idle' ? { start: { disabled: busy, label: m.script_workbench_start_named({ step: currentStepTitle }), run: startStage } } : {})} />}
                episodes={episodes}
                events={scriptEvents}
                messages={messages.data ?? []}
                nextStepTitle={nextStepTitle}
                onOpenArtifact={showArtifact}
                onOpenRevision={openDraft}
                {...(revisable ? { revision: { target: revisionTarget, options: stageManuscripts, states: revisionStates, onTargetChange: openManuscript } } : {})}
                onSend={sendRevision}
                {...(stepRetry ? { onRetry: retryGeneration, retryLabel: stepRetry.label, failure: stepRetry.failure, failedRequest: stepRetry.note } : {})}
                onRegenerate={(message, stepRun) => setReplayTarget({ ...(message ? { message } : {}), stepRun,
                  note: message?.body.type === 'text' ? message.body.text : '', attachments: message?.body.type === 'text' ? message.body.attachments ?? [] : [] })}
                outputs={outputs.data ?? []}
                {...(currentStepRun ? { activeStepRun: currentStepRun } : {})}
                running={running}
                runningStep={step}
                scriptId={scriptId}
                status={stageStatus}
                stepRuns={steps.data ?? []}
                violations={violations}
              />
              {outputsCardVisible ? (
                <ScriptOutputsCard
                  activeId={openDocument?.id}
                  onOpen={showDocument}
                  outputs={currentStepDocuments.map((item) => ({
                    id: item.id,
                    meta: item.finalizedVersion === item.version
                      ? m.script_workbench_finalized()
                      : m.script_workbench_version({ version: item.version }),
                    title: scriptDocumentLabel(m, item, episodes),
                  }))}
                />
              ) : null}
            </div>
          </StageSplit>
        </div>

        <ScriptSyncDialog open={syncOpen} onOpenChange={setSyncOpen} scriptId={scriptId} stale={syncableStale} documents={allDocuments} episodes={episodes} />
        <ScriptReviewDialog
          document={reviewDocument}
          readOnly={stageDone ? !reviewDocument || !stageManuscripts.some(item => item.id === reviewDocument.id)
            : !viewingExecution || Boolean(reviewDocument?.ownerStepId && (reviewDocument.ownerStage !== config.number || reviewDocument.ownerStepId !== activeStepDefinition?.id))}
          episodes={episodes}
          stageOrder={overview.data?.stages.map(item => item.stage) ?? []}
          onOpenChange={(next) => setReviewTarget(next ? reviewTarget : undefined)}
          onOpenWritingHistory={() => { setReviewTarget(undefined); setHistoryOpenRequest(request => request + 1) }}
          target={reviewTarget}
          {...(operationState ? { run: operationState } : {})} busy={busy}
          {...(!busy && ['awaiting_checkpoint', 'blocked'].includes(operationState?.status ?? '') && reviewDocument && (reviewDocument.ownerStage === config.number && stageSummary?.steps.some(item => item.id === reviewDocument.ownerStepId && item.no <= step) || !reviewDocument.ownerStage && stageDocuments.some((item) => item.id === reviewDocument.id))
            ? { onRecoverVersion: (version: ScriptDocumentVersion) => { setReviewTarget(undefined); setDocumentRecovery(version) } } : {})}
        />
        {documentRecovery && operationState && allDocuments.some((item) => item.id === documentRecovery.documentId) ? <ScriptDocumentRecoveryDialog
          document={allDocuments.find((item) => item.id === documentRecovery.documentId)!} version={documentRecovery} run={operationState} steps={stageSummary?.steps ?? railItems}
          onClose={() => setDocumentRecovery(undefined)} onRestored={(run) => { syncReopenedCursor(run.cursorFrom); setActionError(undefined) }} /> : null}

        {reopenTarget && operationState ? <ScriptStageReopenDialog scriptId={scriptId} run={operationState} target={{ toStep: reopenTarget.toStep,
          ...(reopenTarget.episodeNumber !== undefined ? { episodeNumber: reopenTarget.episodeNumber } : {}), ...(reopenTarget.notes ? { notes: reopenTarget.notes } : {}) }}
          execute={actions.reopen.mutateAsync} onClose={completed => { if (!completed) reopenTarget.resolve?.(false); setReopenTarget(undefined) }} onReopened={(result, continueGeneration) => {
            syncReopenedCursor(result.cursorFrom)
            if (continueGeneration && reopenTarget.notes) void run(reopenTarget.notes, result, reopenTarget.attachments).then(reopenTarget.resolve)
            else reopenTarget.resolve?.(false)
          }} /> : null}
        {replayTarget && operationState ? <ScriptMessageReplayDialog scriptId={scriptId} run={operationState}
          stage={overview.data.stages.find(item => item.stage === operationState.stage)}
          {...(replayTarget.message ? { message: replayTarget.message } : {})} {...(replayTarget.stepRun ? { stepRun: replayTarget.stepRun } : {})}
          onClose={() => { replayTarget.resolve?.(false); setReplayTarget(undefined) }}
          onRestored={restored => { const target = replayTarget; setReplayTarget(undefined); syncReopenedCursor(restored.cursorFrom); void run(target.note, restored, target.attachments, crypto.randomUUID()).then(target.resolve) }} /> : null}
        <StageActionBar
          tools={<>
            <ScriptCheckpointPanel scriptId={scriptId} stage={config.number} run={checks.query.data?.stageRun ?? activeRun}
              openRequest={historyOpenRequest}
              stageOrder={overview.data.stages.map(item => item.stage)}
              stages={overview.data.stages}
              busy={running || draftBusy || actions.gate.isPending || actions.advance.isPending || actions.reopen.isPending}
              onRestored={restored => {
                const destination = configs.find(item => item.number === restored.stage)
                if (!destination) return
                setActionError(undefined)
                const selection = reopenedCursorSelection({ batchSize: destination.batchSize, ...(restored.cursorFrom ? { cursorFrom: restored.cursorFrom } : {}) })
                void navigate({ params: { scriptId }, search: { stage: destination.slug, ...(selection ? { ep: selection.episode } : {}) }, to: '/script/$scriptId' })
                if (restored.status === 'stage_done') recoveryContinuation.continueAfter(restored.stage)
              }}
              onOpenChange={setCheckpointOpen} onNotice={setOperationNotice} />
          </>}
          notice={retryAdvance || retryReopen
            ? uiMessages.ui_the_operation_result_was_not_received_retry_the_original({}, { locale })
            : operationNotice}
          retryAction={recoveryContinuation.hasError && !stepRetry ? <Button variant="outline" size="sm" disabled={busy} onClick={recoveryContinuation.retry}>{uiMessages.ui_continue_to_the_next_stage({}, { locale })}</Button>
            : retryAdvance || retryReopen ? <Button variant="outline" size="sm" disabled={busy} onClick={retryOperation}>{uiMessages.ui_retry_last_operation({}, { locale })}</Button>
            : checks.query.isError ? <Button variant="outline" size="sm" disabled={checks.query.isFetching} onClick={() => void checks.query.refetch()}>{uiMessages.ui_reload_checks({}, { locale })}</Button> : null}
          canRetry={Boolean(stepRetry)}
          {...(stepRetry ? { retryLabel: ['retry', 'retry_later'].includes(stepRetry.failure.kind) ? stepRetry.label : uiMessages.script_failure_action_retry_anyway({}, { locale }),
            retryEmphasis: ['retry', 'retry_later'].includes(stepRetry.failure.kind) ? 'primary' as const : 'secondary' as const } : {})}
          canRecoverCandidate={checks.query.data?.stageRun.status === 'awaiting_checkpoint' && !checks.query.data.stageRun.pendingStepRunId
            && Boolean(checks.query.data.round?.candidate && checks.query.data.round.candidate.status !== 'proposed')}
          canConfirm={!checks.query.isError && canSubmitCheckpoint(checks.query.data)}
          checkBeforeConfirm={checks.query.data?.stale === true}
          pauseExplanation={confirming ? uiMessages.ui_checking_and_confirming_the_latest_draft({}, { locale })
            : draftBusy ? uiMessages.ui_the_draft_is_being_saved_or_revised_confirmation_is({}, { locale })
              : !['awaiting_checkpoint', 'blocked'].includes(stageStatus) ? ''
                : checks.query.isError ? uiMessages.ui_could_not_load_checks_reload_them_before_confirming({}, { locale })
                  : checkpointConfirmationExplanation(checks.query.data, locale)}
          attempt={activeRun?.attempt ?? 0}
          busy={busy || exporting}
          canExport={deliveryReady}
          canHandoff={handoffReady}
          handingOff={handoff.isPending}
          onHandoff={() => { setActionError(undefined); handoff.mutate() }}
          confirmTarget={confirmTarget}
          currentStepTitle={currentStepTitle}
          documentOpen={documentPanelOpen}
          episodeCount={episodeCount}
          {...(stepRetry || actionError || recoveryContinuation.hasError ? { errorText: [stepRetry ? [stepRetry.failure.title, stepRetry.failure.progress].join(' · ') : '', actionError,
            recoveryContinuation.hasError && !stepRetry ? uiMessages.ui_continuing_to_the_next_stage_was_interrupted_confirmed_manuscripts({}, { locale }) : ''].filter(Boolean).join(' ') } : {})}
          hasBlockingViolations={violations.some((violation) => violation.severity === 'block')}
          onConfirm={() => void confirm()}
          onEpisodeCount={setEpisodeCount}
          onExport={download}
          onGate={(totalEpisodes) => {
            setActionError(undefined)
            actions.gate.mutate(totalEpisodes, { onError: showActionError })
          }}
          onReopen={reopen}
          pendingEpisodes={stageSummary?.pendingEpisodes}
          onExtend={() => {
            setActionError(undefined)
            actions.extend.mutate(operationState?.stateRevision ?? 1, { onError: showActionError, onSuccess: result => {
              syncReopenedCursor(result.item.cursorFrom)
              if (!upstreamWaiting(result.item.cursorFrom, result.item.cursorTo).length) void run(undefined, result.item)
            } })
          }}
          {...(recoveryBlockerTitle ? { rebaseBlocker: recoveryBlockerTitle } : {})}
          onRetry={() => { recoveryContinuation.clear(); retryGeneration() }}
          onRun={() => run()}
          {...(nextWaits && followedConfig ? { nextWaitsFor: followedConfig.title || stageName(m, followedConfig.number) } : {})}
          {...(confirmTarget === 'next_episode' ? { nextEpisode: nextCursorFrom } : {})}
          {...(followedConfig && stageSummary?.upstreamPending?.length && !running && !autoContinuing ? { upstreamWait: {
            title: followedConfig.title || stageName(m, followedConfig.number), episodes: stageSummary.upstreamPending,
            onOpen: () => openUpstream(stageSummary.upstreamPending![0]!),
            onProceed: () => void run(undefined, undefined, undefined, undefined, true),
          } } : {})}
          nextStepTitle={nextStepTitle}
          running={running}
          status={stageStatus}
          step={step}
          stageTitle={currentStageTitle}
          {...(nextRecoveryTitle ? { nextRecoveryTitle } : {})}
          totalSteps={totalSteps}
        />
      </div>
    </div>
  )
}

/**
 * A stage that has not run yet has one thing to say: what its checkpoints are.
 * The rail above tracks position; this says what the writer is about to sign
 * off on, which is the question a first visit actually asks.
 */
/**
 * What the stage will do, and the one action that begins it. A stage that has not started has
 * nothing else on screen, so its start sits here, under the steps it will run, rather than in the
 * corner of the action bar.
 */
function StageIntro({ stage, start, steps }: {
  stage: string
  start?: { disabled: boolean; label: string; run(): void }
  steps: readonly ScriptStepRailItem[]
}) {
  const m = useMessages()
  return (
    <div className="mx-auto grid w-full max-w-md gap-4">
      <div className="grid gap-1.5 text-center">
        <h2 className="text-sm font-semibold">{stage}</h2>
        <p className="text-caption leading-6 text-muted-foreground">
          {m.script_workbench_session_welcome({ stage })}
        </p>
      </div>
      <ol className="grid gap-0.5 rounded-md border border-border-subtle bg-card p-2">
        {steps.map((item) => (
          <li className="flex min-h-8 items-center gap-2.5 px-1.5 text-caption" key={item.no}>
            <span className="grid size-5 flex-none place-items-center rounded-full bg-muted text-micro tabular-nums text-muted-foreground">
              {item.no}
            </span>
            <span className="min-w-0 truncate">{item.title}</span>
          </li>
        ))}
      </ol>
      {start ? (
        <Button className="h-auto min-h-10 whitespace-normal" data-testid="script-stage-start" disabled={start.disabled} onClick={start.run} size="lg">
          {start.label}
        </Button>
      ) : null}
    </div>
  )
}

/** A stage is named by its own title; this covers only an untitled one. */
function stageName(m: ReturnType<typeof useMessages>, stage: number) {
  return m.script_playbook_stage({ number: stage })
}

/** Per-viewer: which episode-count hints the writer chose to keep as is. Storage may be unavailable. */
const COUNT_HINTS_KEY = 'mina.script.episode-count-kept'
function readKeptCountHints(): string[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(COUNT_HINTS_KEY) ?? '[]'); return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [] } catch { return [] }
}
function keepCountHint(key: string) {
  const next = [...readKeptCountHints().filter(item => item !== key), key].slice(-50)
  try { localStorage.setItem(COUNT_HINTS_KEY, JSON.stringify(next)) } catch { /* The hint stays dismissed for this visit. */ }
  return next
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.download = filename
  anchor.href = url
  anchor.click()
  URL.revokeObjectURL(url)
}
