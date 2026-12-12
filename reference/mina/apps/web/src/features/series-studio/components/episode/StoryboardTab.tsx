import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRight, Check, Loader2, Plus, RotateCcw, WandSparkles } from 'lucide-react'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import type { CompilePreflightResponse } from '@mina/contracts/modules/agent/compile-preflight'
import { Button } from '@mina/ui/components/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'

import { StageActionError } from '../StageActionError'
import { useI18n, useMessages } from '../../../../app/i18n-provider'
import { focusCanvasNode } from '../../../workflow-canvas/react-flow/canvas-viewport-focus'
import { fillShotPrompt, repairStoryboardPrompt, storyboardPrompt, storyboardToVideoPrompt } from '../../domain/stage-prompts'
import { unplannedShotIds, type ShotRow } from '../../domain/storyboard-join'
import { storyboardIssueText } from '../../domain/storyboard-issue'
import { useStoryboardEdits } from '../../hooks/use-storyboard-edits'
import { storyboardStageNeedsPlanning, storyboardStageStep } from '../../domain/storyboard-stage-step'
import { useEpisodeShotJoin } from '../../hooks/use-episode-shots'
import type { useStageAction } from '../../hooks/use-stage-action'
import { useStageBinding } from '../../hooks/use-stage-binding'
import { useStoryDocument } from '../../hooks/use-story-document'
import { useStageRunActivity } from '../../hooks/use-stage-run-activity'
import { DocumentPanel } from '../script/DocumentPanel'
import { ShotDetailDialog } from './ShotDetailDialog'
import { ShotTable } from './ShotTable'
import { ShotRewriteDialog } from './ShotRewriteDialog'
import { compilePreflight } from '../../api/episodes.client'
import { RunConfirmationCard } from '../../../../components/agent/RunConfirmationCard'
import { useCanvasStore } from '../../../workflow-canvas/store/canvas-store'
import { useAgentChatUiStore } from '../../../workflow-canvas/agent-chat/store/agent-chat-ui-store'
import { useDocumentReviewStore } from '../../store/document-review'
import { useEpisodeAssetReadiness } from '../../hooks/use-episode-asset-readiness'
import { EpisodeLengthTarget } from './EpisodeLengthTarget'
import { EpisodeProductionSteps, StageSkipAction } from './EpisodeProductionGuide'
import { getErrorMessage } from '../../../../lib/http'

interface StoryboardTabProps {
  episodeId: string
  /** What this episode is meant to run; shown against the storyboard's total and editable. */
  episodeTargetSeconds?: number | undefined
  /** Move on to the shot-video stage, where the canvas holds the shots. */
  onGenerateVideos(): void
  /** Move to the shot-video stage centred on one shot's canvas node. */
  onOpenShotOnCanvas(nodeId: string): void
  onOpenAssets(): void
  scope: AssetScope
  stageAction: ReturnType<typeof useStageAction>
  threadId: string | undefined
  workflowId: string
}

const tabClassName = 'flex min-h-0 flex-1 overflow-hidden'
/** Enough to act on; a wall of them would be its own kind of silence. */
const MAX_LISTED_ISSUES = 4
const leftClassName = 'flex min-h-0 flex-1 flex-col'
const toolbarClassName = 'flex flex-none items-center gap-2 border-b border-border px-3 py-2'
const segmentedClassName = 'flex items-center gap-0.5 rounded-md bg-muted p-0.5'
const emptyClassName = 'flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6'
// The stage's own next step, at the bottom where a stage's actions live
// in this workbench. It carries a sentence, not just buttons: what this
// stage is for, and what pressing the primary will do next.
const nextStepBarClassName = 'flex flex-none flex-wrap items-center gap-x-4 gap-y-3 border-t border-border bg-background px-4 py-3'
const nextStepHintClassName = 'min-w-0 flex-1 text-xs leading-5 text-muted-foreground'

const segmentClassName = (active: boolean): string =>
  active
    ? 'rounded-md bg-background px-3 py-1 text-sm font-medium text-foreground shadow-sm'
    : 'rounded-md px-3 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground'

/**
 * The shot table and the selected shot's video form. Rows come from
 * joining the storyboard document to canvas nodes by stable shot id,
 * so document edits, canvas edits, and run facts all show up here
 * without a third store.
 */
export function StoryboardTab({
  episodeId,
  episodeTargetSeconds,
  onGenerateVideos,
  onOpenShotOnCanvas,
  onOpenAssets,
  scope,
  stageAction,
  threadId,
  workflowId,
}: StoryboardTabProps) {
  const m = useMessages()
  const { locale } = useI18n()
  const [view, setView] = useState<'table' | 'text'>('table')
  // Selected by document ordinal, not shot id: a hand edit that dropped
  // the id marker still leaves a row someone needs to open and read.
  const [selectedShotIndex, setSelectedShotIndex] = useState<number>()
  const [rewriteTarget, setRewriteTarget] = useState<
    { kind: 'existing'; shotId: string; index: number } | { kind: 'insert'; afterShotId?: string; index: number }
  >()
  const [selection, setSelection] = useState<{ end: number; start: number }>()
  const [preflight, setPreflight] = useState<CompilePreflightResponse>()
  const [preflightTargetIds, setPreflightTargetIds] = useState<string[]>()
  const [preflightPending, setPreflightPending] = useState(false)
  const [handoffError, setHandoffError] = useState<string>()
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false)
  const assets = useEpisodeAssetReadiness(episodeId)
  const storyboardActivity = useStageRunActivity(threadId, 'writing.storyboard')
  const videoActivity = useStageRunActivity(threadId, 'production.storyboard_to_video')
  const conversationWorking = useStageRunActivity(threadId)
  const storyboardRunWorking = storyboardActivity || stageAction.runningChainKey === 'writing.storyboard'
  const videoRunWorking = videoActivity || stageAction.runningChainKey === 'production.storyboard_to_video'
  const document = useStoryDocument(scope, 'storyboard', episodeId)
  useStageBinding('writing.storyboard', {
    docType: 'storyboard',
    episodeId,
    ...(selection && document.document
      ? { selection: { ...selection, version: document.document.version } }
      : {}),
  }, { mode: document.isLoading || document.document?.content.trim() ? 'revise' : 'generate', ...(selection && document.document
    ? { selection: { ...selection, version: document.document.version } }
    : {}) })
  const join = useEpisodeShotJoin(scope, episodeId)
  // A damaged block is reported; the shots that can be read still go to video.
  const invalidStoryboard = join.rows.length === 0 && join.parseErrors.length > 0
  const removeGraphNodes = useCanvasStore((state) => state.removeGraphNodes)
  const edits = useStoryboardEdits({ document, episodeId, rows: join.rows, workflowId })
  // What the delete dialog is about to do, held while it asks.
  const [pendingDelete, setPendingDelete] = useState<{ shotIds: string[]; withVideos: boolean }>()
  // A shot is added empty, so the editor opens on it: adding one and writing it
  // is a single act, not "insert a placeholder and go find it in the text".
  const [editingNewShotId, setEditingNewShotId] = useState<string>()

  useEffect(() => {
    useAgentChatUiStore.getState().setOpenStageArtifact((artifact) => {
      setView('text')
      if (artifact.documentId && artifact.view !== 'document') {
        useDocumentReviewStore.getState().open({
          documentId: artifact.documentId,
          ...(artifact.view ? { view: artifact.view } : {}),
          ...(artifact.fromVersion !== undefined ? { fromVersion: artifact.fromVersion } : {}),
          ...(artifact.toVersion !== undefined ? { toVersion: artifact.toVersion } : {}),
          ...(artifact.hunkId ? { hunkId: artifact.hunkId } : {}),
          ...(artifact.proposalId ? { proposalId: artifact.proposalId } : {}),
        })
      }
    })
    return () => useAgentChatUiStore.getState().setOpenStageArtifact(undefined)
  }, [])

  const selectRow = useCallback((row: ShotRow) => {
    setSelectedShotIndex(row.index)
    if (row.boundNodeId) {
      focusCanvasNode(row.boundNodeId)
    }
  }, [])

  const selectedRow = join.rows.find((row) => row.index === selectedShotIndex)
  // Either the row you clicked, or the one you just added — the new shot has no
  // ordinal you could have selected by.
  const openRow = editingNewShotId
    ? join.rows.find((row) => row.shotId === editingNewShotId) ?? selectedRow
    : selectedRow

  const runVideoGeneration = useCallback(async (targetIds?: string[]) => {
    try {
      await stageAction.runAsync({
        chainKey: 'production.storyboard_to_video',
        documentTarget: { docType: 'storyboard', episodeId },
        runIntent: targetIds?.length ? { mode: 'fill_gaps', targetIds } : { mode: 'compile_episode_videos' },
        text: storyboardToVideoPrompt(locale),
      })
      setPreflight(undefined)
      onGenerateVideos()
    } catch {
      // The stage action owns the error state shown above.
    }
  }, [episodeId, locale, onGenerateVideos, stageAction])

  const step = useMemo(() => storyboardStageStep(join.rows), [join.rows])
  const storyboardConfirmed = Boolean(document.document && document.document.finalizedVersion === document.document.version)
  const busy = stageAction.isRunning || conversationWorking || storyboardRunWorking || videoRunWorking || preflightPending || document.finalize.isPending || edits.isSaving
  const pendingLabel = storyboardRunWorking ? m.series_studio_storyboard_generating()
    : videoRunWorking ? m.series_studio_storyboard_preparing_tasks()
    : preflightPending ? m.series_studio_storyboard_checking_assets()
    : document.finalize.isPending ? m.series_studio_storyboard_confirming()
    : document.save.isPending ? m.series_studio_storyboard_saving()
    : busy ? m.series_studio_storyboard_processing() : undefined

  const preflightAndRun = useCallback(async (targetIds?: string[]) => {
    setHandoffError(undefined)
    setPreflightPending(true)
    try {
      const result = await compilePreflight({ workflowId, ...(targetIds?.length ? { targetIds } : {}) })
      if (result.imagelessAssets.length > 0) {
        setPreflightTargetIds(targetIds)
        setPreflight(result)
      } else {
        await runVideoGeneration(targetIds)
      }
    } catch (error) {
      setHandoffError(getErrorMessage(error, m.series_studio_flow_action_failed()))
    } finally {
      setPreflightPending(false)
    }
  }, [m, runVideoGeneration, workflowId])

  const continueToVideo = async (confirm: boolean) => {
    if (busy || hasUnsavedChanges || invalidStoryboard || step.shots === 0) return
    setHandoffError(undefined)
    try {
      if (confirm && !storyboardConfirmed) await document.finalize.mutateAsync()
      if (storyboardStageNeedsPlanning(step)) {
        await preflightAndRun(step.kind === 'partial' ? unplannedShotIds(join.rows) : undefined)
      } else {
        onGenerateVideos()
      }
    } catch (error) {
      setHandoffError(getErrorMessage(error, m.series_studio_flow_action_failed()))
    }
  }

  // Writing one shot is the storyboard chain in revise mode: it merges its
  // answer back by shot id, so the block lands where it was put and the rest of
  // the document is untouched.
  const aiFillShot = useCallback((shotId: string, index: number, instructions: string) => {
    return stageAction.runAsync({
      chainKey: 'writing.storyboard',
      documentTarget: { docType: 'storyboard', episodeId },
      runIntent: { mode: 'revise', targetIds: [shotId] },
      text: fillShotPrompt({ index, instructions }, locale),
    })
  }, [episodeId, locale, stageAction])

  const generateStoryboard = () => stageAction.run({
    chainKey: 'writing.storyboard',
    documentTarget: { docType: 'storyboard', episodeId },
    runIntent: { mode: 'generate' },
    text: storyboardPrompt(locale),
  })

  const repairStoryboard = () => stageAction.run({
    chainKey: 'writing.storyboard',
    documentTarget: { docType: 'storyboard', episodeId },
    runIntent: { mode: 'revise' },
    text: repairStoryboardPrompt(locale),
  })

  if (!document.document) {
    return (
      <div className={tabClassName}>
        <div className={leftClassName}>
          <div className={emptyClassName}>
            <section className="w-full max-w-xl rounded-xl border border-border bg-background p-6 shadow-sm">
              <EpisodeProductionSteps assetsConfirmed={assets.confirmed} stage="storyboard" />
              <h2 className="mb-2 mt-5 text-base font-semibold">
                {document.isLoading || assets.isLoading ? m.workflow_canvas_loading()
                  : storyboardRunWorking ? m.series_studio_storyboard_generating()
                  : assets.confirmed ? m.series_studio_storyboard_ready_title() : m.series_studio_storyboard_assets_first()}
              </h2>
              <p className="text-sm leading-6 text-muted-foreground">{m.series_studio_storyboard_empty()}</p>
              <div className="mt-5 flex flex-wrap gap-2">
                <Button disabled={busy || document.isLoading} onClick={async () => {
                  const created = await edits.insertShot()
                  if (created) setEditingNewShotId(created)
                }} size="sm" variant="outline">
                  <Plus aria-hidden />{m.series_studio_shot_insert_end()}
                </Button>
                {!assets.confirmed ? <Button onClick={onOpenAssets} size="sm">{m.series_studio_storyboard_back_assets()}</Button> : null}
                <Button disabled={busy || !assets.confirmed || document.isLoading} onClick={generateStoryboard} size="sm" variant={assets.confirmed ? 'default' : 'outline'}>
                  {busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
                  {m.series_studio_storyboard_generate()}
                </Button>
              </div>
              {!assets.confirmed ? (
                <div className="mt-3">
                  <StageSkipAction description={m.series_studio_assets_skip_body()} disabled={busy || assets.isLoading || document.isLoading} label={m.series_studio_storyboard_skip_assets()} onContinue={generateStoryboard} />
                </div>
              ) : null}
              {stageAction.error ? <StageActionError className="mt-3" error={stageAction.error} /> : null}
              {edits.editError ? <p className="mt-3 text-xs text-destructive" role="alert">{edits.editError}</p> : null}
            </section>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={tabClassName}>
      <div className={leftClassName}>
        <div className={`${toolbarClassName} flex-wrap`}>
          <div className={segmentedClassName}>
            <button
              className={segmentClassName(view === 'table')}
              disabled={hasUnsavedChanges}
              onClick={() => {
                setSelection(undefined)
                setView('table')
              }}
              type="button"
            >
              {m.series_studio_storyboard_view_table()}
            </button>
            <button className={segmentClassName(view === 'text')} onClick={() => setView('text')} type="button">
              {m.series_studio_storyboard_view_text()}
            </button>
          </div>
          <Button className="ml-auto" disabled={busy || hasUnsavedChanges} onClick={generateStoryboard} size="sm" variant="outline">
            <RotateCcw aria-hidden />
            {document.document.content.trim() ? m.series_studio_storyboard_regenerate() : m.series_studio_storyboard_generate()}
          </Button>
          {stageAction.error || edits.editError ? (
            <span className="ml-auto min-w-0 text-caption text-destructive">
              {edits.editError ? <span role="alert">{edits.editError}</span> : <StageActionError error={stageAction.error} />}
            </span>
          ) : null}
        </div>
        <div className="flex flex-none flex-wrap items-center gap-3 border-b border-border px-4 py-3">
          <EpisodeProductionSteps assetsConfirmed={assets.confirmed} stage="storyboard" storyboardConfirmed={storyboardConfirmed && !storyboardRunWorking && !hasUnsavedChanges} />
          <span className="ml-auto flex flex-wrap items-center gap-3">
            {!assets.confirmed ? <Button className="h-auto py-0 text-xs" onClick={onOpenAssets} size="sm" variant="link">{m.series_studio_storyboard_assets_unconfirmed()}</Button> : null}
            {scope.type === 'project' && join.rows.length > 0 ? <EpisodeLengthTarget episodeId={episodeId} projectId={scope.id}
              shotSeconds={join.rows.map(row => row.durationSeconds)} targetSeconds={episodeTargetSeconds} /> : null}
          </span>
        </div>
        {/* The document is still readable when a block is malformed, so the
            shots that parsed stay on screen and every problem is named with
            the line it is on — "no recognisable shots" told nobody anything. */}
        {join.parseErrors.length > 0 ? (
          <div className="flex flex-col gap-1 border-b border-border bg-destructive/10 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-destructive">
                {m.series_studio_storyboard_issue_title({ count: join.parseErrors.length })}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {document.document.content.trim() ? (
                  <Button disabled={busy || hasUnsavedChanges} onClick={repairStoryboard} size="xs" variant="outline">
                    <WandSparkles aria-hidden />{m.series_studio_storyboard_repair()}
                  </Button>
                ) : null}
                {view === 'table' ? (
                  <Button onClick={() => setView('text')} size="xs" type="button" variant="outline">
                    {m.series_studio_storyboard_issue_locate()}
                  </Button>
                ) : null}
              </div>
            </div>
            <ul className="m-0 list-none space-y-0.5 p-0 text-muted-foreground">
              {join.parseErrors.slice(0, MAX_LISTED_ISSUES).map((error, index) => (
                <li key={`${error.code}:${error.line}:${index}`}>{storyboardIssueText(error, m)}</li>
              ))}
              {join.parseErrors.length > MAX_LISTED_ISSUES ? (
                <li>{m.series_studio_storyboard_issue_more({ count: join.parseErrors.length - MAX_LISTED_ISSUES })}</li>
              ) : null}
            </ul>
          </div>
        ) : null}
        {join.orphanNodeIds.length > 0 ? (
          <div className="flex items-center justify-between gap-2 border-b border-border bg-warning/10 px-3 py-2 text-xs text-muted-foreground">
            <span>{m.workflow_canvas_plan_orphan_summary({ count: join.orphanNodeIds.length })}</span>
            <Button
              disabled={busy || hasUnsavedChanges}
              onClick={() => removeGraphNodes(join.orphanNodeIds)}
              size="xs"
              type="button"
              variant="outline"
            >
              {m.workflow_canvas_plan_orphan_cleanup()}
            </Button>
          </div>
        ) : null}
        {view === 'table' ? (
          <ShotTable
            // A run is rewriting the document; editing rows underneath it would
            // be saving against a version that is about to be replaced.
            {...(busy ? {} : {
              onDelete: (shotIds: string[]) => setPendingDelete({ shotIds, withVideos: edits.boundVideoCount(shotIds) > 0 }),
              onEdit: (row: ShotRow) => { setSelectedShotIndex(row.index); setEditingNewShotId(row.shotId) },
              ...(!invalidStoryboard ? {
                onAiFill: (shotId: string) => {
                  const row = join.rows.find(row => row.shotId === shotId)
                  if (row) setRewriteTarget({ kind: 'existing', shotId, index: row.index })
                },
                onAiInsertAfter: (afterShotId: string | undefined) => setRewriteTarget({ kind: 'insert', ...(afterShotId ? { afterShotId } : {}), index: (join.rows.find(row => row.shotId === afterShotId)?.index ?? join.rows.length) + 1 }),
                onPlan: (shotIds: string[]) => { void preflightAndRun(shotIds) },
              } : {}),
              onCreateNode: (shotId: string) => {
                if (edits.createShotNode(shotId)) setSelectedShotIndex(join.rows.find((row) => row.shotId === shotId)?.index)
              },
              onUseCandidate: edits.adoptCandidateNode,
              onInsertAfter: async (shotId: string | undefined) => {
                const created = await edits.insertShot(shotId)
                if (created) {
                  setEditingNewShotId(created)
                }
              },
            })}
            onSelect={selectRow}
            rows={join.rows}
            selectedShotIndex={selectedShotIndex}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col p-4">
            <DocumentPanel
              document={document.document}
              heading={m.series_studio_episode_tab_storyboard()}
              isSaving={document.save.isPending}
              isGenerating={storyboardRunWorking}
              onDirtyChange={setHasUnsavedChanges}
              onReload={document.refresh}
              onSave={async (content, expectedVersion) => (await document.save.mutateAsync({ content, expectedVersion })).item}
              onSelectionChange={setSelection}
              saveConflict={document.save.isError}
            />
          </div>
        )}
        {/* One recommended action, and a sentence saying where it leads.
            Two buttons that both "generate" left the user guessing which
            one this stage wanted. */}
        <div className={nextStepBarClassName}>
          <div className="min-w-48 flex-1">
            <p className="mb-1 flex items-center gap-1.5 text-xs font-medium">
              {pendingLabel ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : storyboardConfirmed && !hasUnsavedChanges ? <Check aria-hidden className="size-3.5 text-success" /> : null}
              {pendingLabel ?? (hasUnsavedChanges ? m.series_studio_storyboard_save_first()
                : storyboardConfirmed ? m.series_studio_storyboard_review_done()
                : document.document.finalizedVersion ? m.series_studio_storyboard_review_changed()
                : m.series_studio_storyboard_review_title())}
            </p>
            <p className={nextStepHintClassName}>
              {videoRunWorking ? m.series_studio_storyboard_preparing_tasks_hint()
                : step.shots === 0
                ? m.series_studio_storyboard_next_hint_empty()
                : step.kind === 'unplanned'
                  ? m.series_studio_storyboard_next_hint_unplanned({ count: step.shots })
                  : step.kind === 'partial'
                    ? m.series_studio_storyboard_next_hint_partial({ missing: step.missing })
                    : m.series_studio_storyboard_next_hint_planned({ count: step.shots })}
            </p>
            {handoffError ? <p className="mt-1 text-xs text-destructive" role="alert">{handoffError}</p> : null}
          </div>
          <div className="flex flex-col items-end gap-2">
            <Button
              disabled={busy || hasUnsavedChanges || invalidStoryboard || step.shots === 0}
              onClick={() => void continueToVideo(true)}
              size="sm"
            >
              {busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
              {pendingLabel ?? (!storyboardConfirmed
                ? m.series_studio_storyboard_confirm_and_plan()
                : step.kind === 'partial' ? m.series_studio_storyboard_plan_missing({ count: step.missing })
                : storyboardStageNeedsPlanning(step) ? m.series_studio_storyboard_prepare_videos()
                : m.series_studio_storyboard_open_videos())}
              {!busy ? <ArrowRight aria-hidden="true" /> : null}
            </Button>
            {!storyboardConfirmed ? <StageSkipAction description={m.series_studio_video_skip_body()} disabled={busy || hasUnsavedChanges || invalidStoryboard || step.shots === 0} label={m.series_studio_storyboard_skip_review()} onContinue={() => void continueToVideo(false)} /> : null}
          </div>
        </div>
      </div>
      {rewriteTarget ? <ShotRewriteDialog syncVideo={join.rows.some(row => row.boundNodeId)} index={rewriteTarget.index} onClose={() => setRewriteTarget(undefined)} onSubmit={async instructions => {
        let shotId: string
        if (rewriteTarget.kind === 'insert') {
          const created = await edits.insertShot(rewriteTarget.afterShotId)
          if (!created) throw new Error(m.series_studio_flow_action_failed())
          shotId = created
          // Retrying a failed chat submission reuses the shot already saved.
          setRewriteTarget({ kind: 'existing', shotId, index: rewriteTarget.index })
        } else {
          shotId = rewriteTarget.shotId
        }
        await aiFillShot(shotId, rewriteTarget.index, instructions)
      }} /> : null}
      <ShotDetailDialog
        onClose={() => { setSelectedShotIndex(undefined); setEditingNewShotId(undefined) }}
        onCreateNode={(shotId) => { edits.createShotNode(shotId) }}
        onUseCandidate={edits.adoptCandidateNode}
        onOpenShotOnCanvas={onOpenShotOnCanvas}
        onSaveShot={edits.updateShot}
        onSelectShot={(index) => { setEditingNewShotId(undefined); setSelectedShotIndex(index) }}
        openForEditing={Boolean(editingNewShotId) && editingNewShotId === openRow?.shotId}
        row={openRow}
        continuity={join.continuity}
        rows={join.rows}
        saving={edits.isSaving}
        readOnly={busy}
        error={edits.editError}
        workflowId={workflowId}
      />
      {/* Deleting a row deletes text, and usually a video with it. Both are
          named before it happens; the document history holds the text either
          way, which the canvas node does not. */}
      <AlertDialog onOpenChange={(open) => !open && setPendingDelete(undefined)} open={Boolean(pendingDelete)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {m.series_studio_shot_delete_title({ count: pendingDelete?.shotIds.length ?? 0 })}
            </AlertDialogTitle>
            <AlertDialogDescription>{m.series_studio_shot_delete_body()}</AlertDialogDescription>
          </AlertDialogHeader>
          {edits.editError ? <p className="text-xs text-destructive" role="alert">{edits.editError}</p> : null}
          {pendingDelete && edits.boundVideoCount(pendingDelete.shotIds) > 0 ? (
            <p className="text-sm">
              {m.series_studio_shot_delete_with_videos({ count: edits.boundVideoCount(pendingDelete.shotIds) })}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{m.series_studio_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              disabled={edits.isSaving}
              onClick={async (event) => {
                event.preventDefault()
                if (pendingDelete) {
                  if (await edits.removeShots(pendingDelete.shotIds)) setPendingDelete(undefined)
                }
              }}
              variant="destructive"
            >
              {m.series_studio_shot_delete_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog onOpenChange={(open) => !open && setPreflight(undefined)} open={Boolean(preflight)}>
        <AlertDialogContent>
          {preflight ? (
            <RunConfirmationCard
              estimatedModelCalls={preflight.estimatedModelCalls}
              imagelessAssets={preflight.imagelessAssets}
              onConfirm={() => void runVideoGeneration(preflightTargetIds)}
              onGoToAssets={() => {
                setPreflight(undefined)
                onOpenAssets()
              }}
              pending={stageAction.isRunning || videoRunWorking}
              staleAfterRun={preflight.staleAfterRun}
              title={m.series_studio_preflight_title()}
            />
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
