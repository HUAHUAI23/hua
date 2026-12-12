import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import { useI18n, useMessages } from '../../../../app/i18n-provider'
import { useAgentChatUiStore } from '../../../workflow-canvas/agent-chat/store/agent-chat-ui-store'
import { CanvasHost } from '../../../workflow-canvas/host/CanvasHost'
import { EpisodeCanvasLayer } from './EpisodeCanvasLayer'
import { getEpisode } from '../../api/episodes.client'
import { studioKeys } from '../../api/studio-keys'
import { episodeSectionKind, type EpisodeStage } from '../../domain/episode-stage'
import { fillShotPrompt, storyboardToVideoPrompt } from '../../domain/stage-prompts'
import { createEpisodeAssetExtractionAction } from '../../domain/episode-asset-action'
import { useStudioRefreshOnThreadSettle } from '../../hooks/use-document-events'
import { useEpisodes } from '../../hooks/use-episodes'
import { useStageAction } from '../../hooks/use-stage-action'
import { stageActionErrorText } from '../../domain/stage-action-error'
import { useStageRunActivity } from '../../hooks/use-stage-run-activity'
import { StageBinding } from '../../hooks/use-stage-binding'
import { useStudioThread } from '../../hooks/use-studio-thread'
import { useStoryDocument } from '../../hooks/use-story-document'
import { useEpisodeAssetReadiness } from '../../hooks/use-episode-asset-readiness'
import { useDocumentRefNode } from '../../hooks/use-document-ref-node'
import { useStoryboardCanvasOrder } from '../../hooks/use-storyboard-canvas-order'
import { useStageChatLayoutStore } from '../../store/stage-chat-layout'
import { StageChatLauncher, StageChatPanel } from '../StageChatPanel'
import { StageSplit } from '../StageSplit'
import { EpisodeAssetLibrary } from './EpisodeAssetLibrary'
import { EpisodeCanvasStageBar } from './EpisodeCanvasStageBar'
import { EpisodeScriptTab } from './EpisodeScriptTab'
import { EpisodeSectionEmptyState } from './EpisodeSectionEmptyState'
import { EpisodeShotRail } from './EpisodeShotRail'
import { EpisodeStageNav, episodeStageLabel } from './EpisodeStageNav'
import { StoryboardTab } from './StoryboardTab'
import { sectionSurface, stageSurface } from '../../../workflow-canvas/agent-chat/domain/chat-surface'
import { collectSectionMemberIds } from '../../../workflow-canvas/domain/canvas-sections'
import {
  enterCanvasSectionFocus,
  exitCanvasSectionFocus,
  focusCanvasNode,
} from '../../../workflow-canvas/react-flow/canvas-viewport-focus'
import { useCanvasStore } from '../../../workflow-canvas/store/canvas-store'
import { useCanvasUiStore } from '../../../workflow-canvas/store/canvas-ui-store'
import { useWorkflowCanvasSynced } from '../../../workflow-canvas/sync/yjs/use-workflow-canvas-synced'

interface EpisodePageProps {
  episodeId: string
  /** The stage in the address bar; the route owns it so a reload lands here again. */
  onSelectTab(stage: EpisodeStage): void
  projectId: string
  tab: EpisodeStage
}

// `w-full` inside a full-bleed route: `w-screen` ignores the scrollbar
// gutter and pushes absolutely positioned children out of view.
const shellClassName = 'h-dvh w-full min-w-0 overflow-hidden bg-background text-foreground'

/**
 * A document stage covers the canvas rather than sharing the space with
 * it: the canvas layer stays laid out underneath (React Flow must keep
 * measuring), so anything translucent here shows the graph through the
 * page. It follows the nav in normal flow, so a wrapped nav never covers
 * the document. Unlike a canvas, a document cannot be panned out of the
 * way of something laid on top of it.
 */
const documentLayerClassName = 'pointer-events-auto relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background'

/**
 * One episode, four stages of one pipeline. Two of them are documents
 * and two of them *are* the canvas: the asset stage and the shot-video
 * stage open the episode canvas isolated to their own section, with the
 * conversation floating beside it. There is no pipeline/canvas switch —
 * the stage decides which surface it is, so the two never disagree.
 *
 * The canvas runtime mounts once for the whole page (even while a
 * document stage is visible), so the shot table reads live node facts
 * and switching stages never reconnects Yjs.
 */
export function EpisodePage({ episodeId, onSelectTab, projectId, tab }: EpisodePageProps) {
  const m = useMessages()
  const { locale } = useI18n()
  const [libraryOpen, setLibraryOpen] = useState(true)
  // The shot list beside the shot-video canvas; open by default, because this
  // stage is a grid of videos and the list is what says which shot each one is.
  const [shotRailOpen, setShotRailOpen] = useState(true)
  // A shot opened from the storyboard table: entering the section fits the
  // whole group first, so the node is centred right after that, not before.
  const pendingShotNodeIdRef = useRef<string | undefined>(undefined)
  const scope = useMemo<AssetScope>(() => ({ id: projectId, type: 'project' }), [projectId])
  // These queries stay mounted with the episode canvas so the document
  // reference nodes track the latest saved version even from another stage.
  const episodeScript = useStoryDocument(scope, 'episode_script', episodeId)
  const storyboard = useStoryDocument(scope, 'storyboard', episodeId)
  const assetReadiness = useEpisodeAssetReadiness(episodeId)
  const chatOpen = useStageChatLayoutStore((state) => state.open)
  const setChatOpen = useStageChatLayoutStore((state) => state.setOpen)

  const episodeQuery = useQuery({
    queryFn: ({ signal }) => getEpisode(episodeId, signal),
    queryKey: studioKeys.episode(episodeId),
    select: (response) => response.item,
  })
  const episode = episodeQuery.data
  const canvasSynced = useWorkflowCanvasSynced(episode?.workflowId)
  useDocumentRefNode(episodeScript.document, episode?.workflowId)
  useDocumentRefNode(storyboard.document, episode?.workflowId)
  useStoryboardCanvasOrder(storyboard.document, episode?.workflowId)
  const episodesQuery = useEpisodes(projectId)
  const episodes = useMemo(() => episodesQuery.data ?? [], [episodesQuery.data])

  const thread = useStudioThread(
    { purpose: 'episode', ...(episode ? { workflowId: episode.workflowId } : {}) },
    Boolean(episode),
  )
  const stageAction = useStageAction({ projectId, threadId: thread.activeThread?.id })
  const episodeWorking = useStageRunActivity(thread.activeThread?.id)
  useStudioRefreshOnThreadSettle(thread.activeThread?.id, projectId)

  const neighbors = useMemo(() => {
    const index = episodes.findIndex((item) => item.id === episodeId)
    return {
      next: index >= 0 ? episodes[index + 1] : undefined,
      previous: index > 0 ? episodes[index - 1] : undefined,
    }
  }, [episodeId, episodes])

  const activeStage = tab
  const sectionKind = episodeSectionKind(activeStage)

  const selectStage = useCallback((stage: EpisodeStage) => {
    onSelectTab(stage)
    if (episodeSectionKind(stage)) {
      setChatOpen(true)
    }
  }, [onSelectTab, setChatOpen])

  // Owned here because two surfaces offer it: the stage bar, and the
  // empty section's card — which is the only thing on screen when the
  // stage has nothing in it yet.
  const runAssetExtraction = useCallback(() => {
    stageAction.run(createEpisodeAssetExtractionAction(episodeId, locale))
  }, [episodeId, locale, stageAction])

  // A shot added by hand has no node until the storyboard is compiled for it.
  // `fill_gaps` compiles exactly these, so the rest of the section is untouched.
  const planShots = useCallback((shotIds: string[]) => {
    if (shotIds.length === 0) {
      return
    }
    stageAction.run({
      chainKey: 'production.storyboard_to_video',
      documentTarget: { docType: 'storyboard', episodeId },
      runIntent: { mode: 'fill_gaps', targetIds: shotIds },
      text: storyboardToVideoPrompt(locale),
    })
  }, [episodeId, locale, stageAction])

  const aiFillShot = useCallback((shotId: string, index: number, instructions: string) => {
    return stageAction.runAsync({
      chainKey: 'production.storyboard_to_video',
      documentTarget: { docType: 'storyboard', episodeId },
      runIntent: { mode: 'revise', targetIds: [shotId] },
      text: fillShotPrompt({ index, instructions }, locale),
    })
  }, [episodeId, locale, stageAction])

  const openShotOnCanvas = useCallback((nodeId: string) => {
    pendingShotNodeIdRef.current = nodeId
    selectStage('cut')
  }, [selectStage])

  useEffect(() => {
    useAgentChatUiStore.getState().setOpenShotNode(nodeId => {
      if (activeStage === 'cut') focusCanvasNode(nodeId)
      else openShotOnCanvas(nodeId)
    })
    return () => useAgentChatUiStore.getState().setOpenShotNode(undefined)
  }, [openShotOnCanvas, activeStage])

  // A canvas stage is the canvas isolated to its own section: find the
  // section group (creating it on first visit) and focus it. Leaving a
  // canvas stage releases the isolation so the runtime is clean for the
  // next one.
  useEffect(() => {
    if (!sectionKind) {
      if (useCanvasUiStore.getState().focusedSectionNodeId) {
        exitCanvasSectionFocus()
      }
      return
    }
    if (!episode || !canvasSynced) {
      return
    }
    let frame: number | undefined
    const isolateSection = () => {
      // `ensureSectionGroup` resolves against the Yjs document and prunes
      // any empty duplicate a stale client left behind, so the stage always
      // isolates the group the work actually lives in.
      const nodeId = useCanvasStore.getState().ensureSectionGroup(
        { episodeId, kind: sectionKind },
        sectionKind === 'episode_assets'
          ? m.workflow_canvas_section_episode_assets()
          : m.workflow_canvas_section_episode_shots(),
      )
      if (useCanvasUiStore.getState().focusedSectionNodeId === nodeId) {
        return
      }
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
      }
      frame = requestAnimationFrame(() => {
        frame = undefined
        enterCanvasSectionFocus(nodeId, { pinned: true })
        const pendingShotNodeId = pendingShotNodeIdRef.current
        pendingShotNodeIdRef.current = undefined
        if (pendingShotNodeId) {
          focusCanvasNode(pendingShotNodeId)
        }
      })
    }
    isolateSection()
    // The isolation names one node, and a graph that changes underneath it can
    // take that node away — a duplicate section pruned once the document caught
    // up, or a group deleted by a collaborator. The canvas treats an isolation
    // it cannot resolve as no isolation at all and shows the whole graph, which
    // on a stage that *is* its section reads as the stage losing its contents,
    // so re-resolve the group whenever the one in hand is gone.
    const unsubscribe = useCanvasStore.subscribe((state, previous) => {
      if (state.nodes === previous.nodes) {
        return
      }
      const focused = useCanvasUiStore.getState().focusedSectionNodeId
      if (focused && state.nodes.some((node) => node.id === focused)) {
        return
      }
      isolateSection()
    })
    return () => {
      unsubscribe()
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
      }
    }
  }, [canvasSynced, episode, episodeId, m, sectionKind])

  useEffect(() => () => exitCanvasSectionFocus(), [])

  const focusedSectionNodeId = useCanvasUiStore((state) => state.focusedSectionNodeId)
  const sectionEmpty = useCanvasStore((state) =>
    Boolean(focusedSectionNodeId) &&
    collectSectionMemberIds(state.nodes, focusedSectionNodeId ?? '').length <= 1)

  if (!episode) {
    return (
      <div className="grid h-dvh w-full place-items-center bg-background">
        <span className="text-xs text-foreground-quaternary">{m.workflow_canvas_loading()}</span>
      </div>
    )
  }

  // Every stage's conversation is scoped to the chain that stage runs:
  // an episode thread carries all four, and a panel showing all of them
  // buries the turns the stage in front of you is about.
  const chatSurface = sectionKind
    // One assets conversation: each message is routed by what it asks for (extract,
    // curate, plan images or just discuss), so there is no mode to choose first.
    ? sectionSurface(sectionKind)
    : activeStage === 'storyboard'
      ? stageSurface('writing.storyboard')
      : undefined
  // The script stage carries its whole-document conversation inside
  // itself; every other stage works beside its document or canvas.
  const chatAside = chatOpen && activeStage !== 'script' ? (
    <StageChatPanel
      controller={thread}
      episodeId={episodeId}
      {...(chatSurface ? { surface: chatSurface } : {})}
      title={episodeStageLabel(m, activeStage)}
    />
  ) : undefined

  const stageControls = sectionKind ? (
    <EpisodeCanvasStageBar
      episodeId={episodeId}
      libraryOpen={sectionKind === 'episode_shots' ? shotRailOpen : libraryOpen}
      onExtractAssets={runAssetExtraction}
      onNextStage={selectStage}
      onToggleLibrary={() => sectionKind === 'episode_shots'
        ? setShotRailOpen((open) => !open)
        : setLibraryOpen((open) => !open)}
      scope={scope}
      sectionEmpty={sectionEmpty}
      stage={sectionKind === 'episode_assets' ? 'assets' : 'cut'}
      stageAction={stageAction}
      threadId={thread.activeThread?.id}
    />
  ) : null

  return (
    <div className={shellClassName}>
      {sectionKind ? (
        <StageBinding
          chainKey={sectionKind === 'episode_assets'
            ? 'assets.extract'
            : 'production.storyboard_to_video'}
          documentTarget={{
            docType: sectionKind === 'episode_assets' ? 'episode_script' : 'storyboard',
            episodeId,
          }}
          {...(sectionKind === 'episode_shots' ? { runIntent: { mode: 'revise' as const } } : {})}
        />
      ) : null}

      <StageSplit
        {...(chatAside ? { aside: chatAside } : {})}
        id="mina.series-studio.episode"
        tone={sectionKind ? 'canvas' : 'surface'}
        {...(sectionKind === 'episode_assets' && libraryOpen
          ? {
              // The asset library floats beside the canvas like the shot list: what you generate
              // from a card appears as a node right next to it.
              leadDefaultSize: '28%',
              lead: (
                <EpisodeAssetLibrary
                  episodeId={episodeId}
                  onClose={() => setLibraryOpen(false)}
                  onGenerateMissingAssets={(targetIds) => stageAction.run({
                    chainKey: 'assets.extract',
                    documentTarget: { docType: 'episode_script', episodeId },
                    runIntent: { mode: 'fill_gaps', targetIds },
                    text: m.series_studio_episode_variant_fill_prompt(),
                  })}
                  projectId={projectId}
                  scope={scope}
                  workflowId={episode.workflowId}
                />
              ),
            }
          : {})}
        {...(sectionKind === 'episode_shots' && shotRailOpen
          ? {
              lead: (
                <EpisodeShotRail
                  episodeId={episodeId}
                  error={stageAction.error ? stageActionErrorText(stageAction.error, m) : undefined}
                  onAiFillShot={aiFillShot}
                  onClose={() => setShotRailOpen(false)}
                  onPlanShots={planShots}
                  planning={stageAction.isRunning || episodeWorking}
                  scope={scope}
                  workflowId={episode.workflowId}
                />
              ),
            }
          : {})}
      >
        {/* The canvas runtime stays mounted for every stage; only its
            visibility changes, so live node facts feed the document
            stages and Yjs never reconnects on a stage switch. */}
        <EpisodeCanvasLayer active={Boolean(sectionKind)}>
          <CanvasHost
            agentChatLaunchers={false}
            agentChatThreadId={thread.activeThread?.id}
            workflowId={episode.workflowId}
          />
          {sectionKind === 'episode_shots' && sectionEmpty ? (
            <EpisodeSectionEmptyState
              action={{
                label: assetReadiness.confirmed ? m.series_studio_section_empty_shots_action() : m.series_studio_storyboard_back_assets(),
                onClick: () => selectStage(assetReadiness.confirmed ? 'storyboard' : 'assets'),
                pending: false,
              }}
              assetsConfirmed={assetReadiness.confirmed}
              storyboardConfirmed={Boolean(storyboard.document && storyboard.document.finalizedVersion === storyboard.document.version)}
              kind={sectionKind}
            />
          ) : null}
        </EpisodeCanvasLayer>

        <div className="pointer-events-none relative z-30 flex h-full min-h-0 min-w-0 flex-col">
          <div className="flex shrink-0 flex-wrap items-start justify-end gap-3 p-3">
            <div className="min-w-0 flex-[1_1_40rem]">
              <EpisodeStageNav
                activeStage={activeStage}
                assetsConfirmed={assetReadiness.confirmed}
                episode={episode}
                neighbors={neighbors}
                onSelectStage={selectStage}
                projectId={projectId}
                storyboardConfirmed={Boolean(storyboard.document && storyboard.document.finalizedVersion === storyboard.document.version)}
              />
            </div>
            {chatOpen || activeStage === 'script' ? null : <StageChatLauncher />}
          </div>
          {activeStage === 'script' ? (
            // The episode script follows the editable batch interaction:
            // the conversation is the surface and the document sits beside
            // it, so it carries the conversation inline instead of behind
            // the floating panel.
            <div className={documentLayerClassName}>
              <EpisodeScriptTab
                controller={thread}
                episodeId={episodeId}
                onExtractAssets={() => selectStage('assets')}
                scope={scope}
                stageAction={stageAction}
                threadId={thread.activeThread?.id}
              />
            </div>
          ) : null}
          {activeStage === 'storyboard' ? (
            <div className={documentLayerClassName}>
              <StoryboardTab
                episodeId={episodeId}
                episodeTargetSeconds={episode.durationTargetSeconds}
                onGenerateVideos={() => selectStage('cut')}
                onOpenAssets={() => selectStage('assets')}
                onOpenShotOnCanvas={openShotOnCanvas}
                scope={scope}
                stageAction={stageAction}
                threadId={thread.activeThread?.id}
                workflowId={episode.workflowId}
              />
            </div>
          ) : null}

          {stageControls ? <div className="min-h-0 flex-1 px-3">{stageControls}</div> : null}
        </div>
      </StageSplit>
    </div>
  )
}
