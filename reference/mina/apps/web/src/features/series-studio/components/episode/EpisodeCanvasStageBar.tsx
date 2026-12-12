import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { useMemo } from 'react'
import { Download, LayoutGrid, Library, Loader2, Play } from 'lucide-react'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import { isActiveTaskStatus } from '@mina/contracts/modules/tasks'
import { Button } from '@mina/ui/components/button'

import { StageActionError } from '../StageActionError'
import { useMessages } from '../../../../app/i18n-provider'
import { compileSelectionRunTargets } from '../../../workflow-canvas/domain/selection-run-targets'
import { collectSectionMemberIds } from '../../../workflow-canvas/domain/canvas-sections'
import { isMediaGenerationNode } from '../../../workflow-canvas/domain/canvas-node-types'
import { useCanvasStore } from '../../../workflow-canvas/store/canvas-store'
import { useCanvasUiStore } from '../../../workflow-canvas/store/canvas-ui-store'
import { useWorkflowRuntimeStore } from '../../../workflow-canvas/store/workflow-runtime-store'
import { useNodeRuntimeStore } from '../../../workflow-canvas/store/node-runtime-store'
import { assetsStageStep } from '../../domain/assets-stage-step'
import type { EpisodeStage } from '../../domain/episode-stage'
import { useEpisodeAssetReadiness } from '../../hooks/use-episode-asset-readiness'
import { useEpisodeAssetsGuideLayoutStore } from '../../store/episode-assets-guide-layout'
import { useStoryDocument } from '../../hooks/use-story-document'
import { EpisodeAssetsGuide } from './EpisodeAssetsGuide'
import { AssetReferenceRunButton } from './AssetReferenceRunButton'
import { StageSkipAction } from './EpisodeProductionGuide'
import { useEpisodeShotJoin, useShotVideoExport } from '../../hooks/use-episode-shots'
import type { useStageAction } from '../../hooks/use-stage-action'
import { useStageRunActivity } from '../../hooks/use-stage-run-activity'

interface EpisodeCanvasStageBarProps {
  episodeId: string
  libraryOpen: boolean
  onExtractAssets(): void
  onNextStage(stage: EpisodeStage): void
  onToggleLibrary(): void
  scope: AssetScope
  stage: Extract<EpisodeStage, 'assets' | 'cut'>
  sectionEmpty: boolean
  stageAction: ReturnType<typeof useStageAction>
  threadId: string | undefined
}

const barClassName = 'pointer-events-auto flex min-h-10 w-fit max-w-full flex-none flex-wrap items-center gap-1.5 py-1 rounded-md border border-border bg-surface-container-lowest px-1.5 text-foreground shadow-floating'
const hintClassName = 'min-w-0 max-w-full shrink-0 truncate px-1.5 text-caption text-muted-foreground'
/**
 * The stage's own controls, floating over the canvas beneath the episode
 * nav. The canvas *is* the stage here — the section group is its
 * backdrop, with its own toolbar out of reach — so this carries what the
 * isolated canvas cannot: the asset rail, the whole-section run, the
 * stage's chain actions, and the ordered export.
 */
export function EpisodeCanvasStageBar({
  episodeId,
  libraryOpen,
  onExtractAssets,
  onNextStage,
  onToggleLibrary,
  scope,
  stage,
  stageAction,
  sectionEmpty,
  threadId,
}: EpisodeCanvasStageBarProps) {
  const m = useMessages()
  const join = useEpisodeShotJoin(scope, episodeId)
  const shotExport = useShotVideoExport(episodeId, stage === 'cut' ? join.rows : [])
  const stageRunWorking = useStageRunActivity(
    threadId,
    stage === 'assets' ? 'assets.extract' : 'production.storyboard_to_video',
  )
  // The section group is the stage's backdrop here, so its own toolbar is
  // out of reach: running the whole section belongs in this bar instead.
  const nodes = useCanvasStore((state) => state.nodes)
  const sectionNodeId = useCanvasUiStore((state) => state.focusedSectionNodeId)
  const reflowSectionGroup = useCanvasStore((state) => state.reflowSectionGroup)
  const runtimeActions = useWorkflowRuntimeStore((state) => state.actions)
  const runError = useWorkflowRuntimeStore((state) => state.runError)
  const runningNodeIds = useWorkflowRuntimeStore((state) => state.runningNodeIds)
  const runtimeByNodeId = useNodeRuntimeStore((state) => state.byNodeId)
  const sectionNodes = useMemo(() => {
    const ids = new Set(sectionNodeId ? collectSectionMemberIds(nodes, sectionNodeId) : [])
    return nodes.filter(node => ids.has(node.id))
  }, [nodes, sectionNodeId])
  const runTargets = useMemo(
    () => sectionNodeId ? compileSelectionRunTargets(nodes, [sectionNodeId]) : [],
    [nodes, sectionNodeId],
  )
  // An upstream node can be running before its downstream run target gets a task.
  // Include all section members, and task facts restored when reopening the canvas.
  const sectionRunning = sectionNodes.some(node => runningNodeIds.includes(node.id)
    || isActiveTaskStatus(runtimeByNodeId[node.id]?.status))
  const generationNodes = sectionNodes.filter(isMediaGenerationNode)
  const hasGeneratedReferences = generationNodes.some(node => runtimeByNodeId[node.id]?.latestTaskId || node.data.mediaView?.taskId)

  const assetFacts = useEpisodeAssetReadiness(episodeId)
  const assetsStep = assetsStageStep(assetFacts)
  const onlyReferenceReviewNeeded = assetFacts.issues.length > 0
    && !assetFacts.issues.some(issue => issue.kind === 'missing_image')
  const storyboard = useStoryDocument(scope, 'storyboard', episodeId)
  const storyboardConfirmed = Boolean(storyboard.document && storyboard.document.finalizedVersion === storyboard.document.version)
  const storyboardWorking = useStageRunActivity(threadId, 'writing.storyboard')
  const curationWorking = useStageRunActivity(threadId, 'assets.curation')
  const busy = stageAction.isRunning || stageRunWorking || curationWorking || sectionRunning
  const guideCollapsed = useEpisodeAssetsGuideLayoutStore((state) => state.collapsedEpisodes[episodeId] === true)

  const assetGuide = stage === 'assets' ? (
    <EpisodeAssetsGuide
      busy={busy}
      episodeId={episodeId}
      onContinue={() => onNextStage('storyboard')}
      onExtract={onExtractAssets}
      onReview={() => { if (!libraryOpen) onToggleLibrary() }}
    />
  ) : null

  return (
    <>
      <div className="pointer-events-none flex h-full min-h-0 min-w-0 flex-col items-start gap-3">
        <div className={barClassName} data-testid="episode-canvas-stage-bar">
          <div className="contents">
            {stage === 'assets' ? (
              <>
                {/* Same control as the shot list: the library floats beside the canvas, never over it. */}
                <Button aria-pressed={libraryOpen} onClick={onToggleLibrary} size="sm" variant={libraryOpen ? 'secondary' : 'outline'}>
                  <Library aria-hidden="true" />
                  {m.series_studio_assets_library()}
                </Button>
              </>
            ) : (
              <>
                {/* Same place as the asset rail's toggle: one stage, one list. */}
                <Button
                  aria-pressed={libraryOpen}
                  onClick={onToggleLibrary}
                  size="sm"
                  variant={libraryOpen ? 'secondary' : 'outline'}
                >
                  <Library aria-hidden="true" />
                  {m.series_studio_shots_rail_open()}
                </Button>
                <span className={hintClassName}>
                {m.series_studio_shots_progress({
                  done: join.rows.filter((row) => row.state === 'succeeded').length,
                  total: join.rows.length,
                })}
                </span>
              </>
            )}
            {stageAction.error || runError ? (
              <span className="min-w-0 max-w-sm px-1.5 text-caption text-destructive">
                {stageAction.error ? <StageActionError error={stageAction.error} /> : <span role="alert">{runError}</span>}
              </span>
            ) : null}
          </div>
          <div className="contents">
            {/* Contents added one batch at a time drift into a single tall
                column, which no zoom can show as a group. */}
            <HoverTooltip label={m.series_studio_section_tidy()} side="bottom">
              <Button
                aria-label={m.series_studio_section_tidy()}
                disabled={!sectionNodeId}
                onClick={() => sectionNodeId && reflowSectionGroup(sectionNodeId)}
                size="icon-sm"
                variant="ghost"
              >
                <LayoutGrid aria-hidden="true" />
              </Button>
            </HoverTooltip>
            {stage === 'assets' ? (
              <>
                <Button disabled={stageAction.isRunning || stageRunWorking} onClick={onExtractAssets} size="sm" variant="outline">
                  {stageRunWorking ? <Loader2 aria-hidden className="animate-spin" /> : null}
                  {m.series_studio_assets_extract_action()}
                </Button>
                {onlyReferenceReviewNeeded ? <Button
                  onClick={() => { if (!libraryOpen) onToggleLibrary() }}
                  size="sm"
                  variant="outline"
                >
                  {m.series_studio_assets_review_open()}
                </Button> : <AssetReferenceRunButton
                  count={generationNodes.length}
                  disabled={runTargets.length === 0 || busy || assetFacts.isLoading || Boolean(assetFacts.error)}
                  hasRun={hasGeneratedReferences}
                  key={episodeId}
                  onRun={() => runtimeActions.onRunSelection(runTargets)}
                  primary={assetsStep === 'images'}
                  ready={assetFacts.ready}
                  running={sectionRunning}
                />}
              </>
            ) : (
              <>
                <Button
                  disabled={runTargets.length === 0 || sectionRunning || !storyboardConfirmed || storyboardWorking}
                  onClick={() => runtimeActions.onRunSelection(runTargets)}
                  size="sm"
                  variant="outline"
                >
                  {sectionRunning
                    ? <Loader2 aria-hidden="true" className="animate-spin" />
                    : <Play aria-hidden="true" />}
                  {m.workflow_canvas_run_section({ count: runTargets.length })}
                </Button>
                <Button
                  disabled={shotExport.items.length === 0 || shotExport.isPending || shotExport.isPreparing}
                  onClick={shotExport.run}
                  size="sm"
                  variant="outline"
                >
                  {shotExport.isPending
                    ? <Loader2 aria-hidden="true" className="animate-spin" />
                    : <Download aria-hidden="true" />}
                  {shotExport.items.length === join.rows.length
                    ? m.series_studio_export_shots()
                    : m.series_studio_export_partial({ complete: shotExport.items.length, total: join.rows.length })}
                </Button>
              </>
            )}
          </div>
        </div>
        {stage === 'assets' ? (
          <div className={sectionEmpty && !guideCollapsed
            ? 'pointer-events-none flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto px-3 pb-24 [&>section]:my-auto'
            : 'pointer-events-none w-full'}>
            {assetGuide}
          </div>
        ) : null}
        {stage === 'cut' && !sectionEmpty && !storyboardConfirmed ? (
          <section className="pointer-events-auto max-w-xl rounded-lg border border-border bg-background p-4 shadow-sm">
            <p className="m-0 text-sm font-medium">{m.series_studio_video_review_title()}</p>
            <p className="my-2 text-xs leading-6 text-muted-foreground">{m.series_studio_video_review_body()}</p>
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => onNextStage('storyboard')} size="sm">{m.series_studio_video_review_action()}</Button>
              <StageSkipAction
                description={m.series_studio_video_skip_body()}
                disabled={runTargets.length === 0 || sectionRunning || storyboardWorking}
                label={m.series_studio_video_skip()}
                onContinue={() => runtimeActions.onRunSelection(runTargets)}
              />
            </div>
          </section>
        ) : null}
      </div>
    </>
  )
}
