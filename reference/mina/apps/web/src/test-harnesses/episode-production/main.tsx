import { useEffect, useState, type ComponentProps } from 'react'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import { I18nProvider } from '../../app/i18n-provider'
import { EpisodeAssetsGuide } from '../../features/series-studio/components/episode/EpisodeAssetsGuide'
import { EpisodeCanvasStageBar } from '../../features/series-studio/components/episode/EpisodeCanvasStageBar'
import { StoryboardTab } from '../../features/series-studio/components/episode/StoryboardTab'
import { ShotDetailDialog } from '../../features/series-studio/components/episode/ShotDetailDialog'
import { EpisodeAssetLibrary } from '../../features/series-studio/components/episode/EpisodeAssetLibrary'
import { EpisodeShotRail } from '../../features/series-studio/components/episode/EpisodeShotRail'
import { EpisodeStageNav } from '../../features/series-studio/components/episode/EpisodeStageNav'
import type { EpisodeStage } from '../../features/series-studio/domain/episode-stage'
import type { EpisodeWithFacts } from '@mina/contracts/modules/series/episode'
import { useStageAction } from '../../features/series-studio/hooks/use-stage-action'
import { fillShotPrompt } from '../../features/series-studio/domain/stage-prompts'
import { useStoryDocument } from '../../features/series-studio/hooks/use-story-document'
import { useStoryboardCanvasOrder } from '../../features/series-studio/hooks/use-storyboard-canvas-order'
import { useStageChatLayoutStore } from '../../features/series-studio/store/stage-chat-layout'
import { StageChatLauncher, StageChatPanel } from '../../features/series-studio/components/StageChatPanel'
import { sectionSurface, stageSurface } from '../../features/workflow-canvas/agent-chat/domain/chat-surface'
import { studioKeys } from '../../features/series-studio/api/studio-keys'
import { useCanvasStore } from '../../features/workflow-canvas/store/canvas-store'
import { useWorkflowRuntimeStore } from '../../features/workflow-canvas/store/workflow-runtime-store'
import { useCanvasUiStore } from '../../features/workflow-canvas/store/canvas-ui-store'
import { createWorkflowYDoc, importWorkflowSnapshotToYjs } from '../../features/workflow-canvas/sync/yjs/yjs-document'
import { exportWorkflowYjsSnapshot } from '../../features/workflow-canvas/sync/yjs/yjs-snapshot'
import { registerWorkflowYjsRuntime } from '../../features/workflow-canvas/sync/yjs/workflow-yjs-store'
import { createSectionGroupNode } from '../../features/workflow-canvas/domain/canvas-sections'
import { isMediaGenerationNode } from '../../features/workflow-canvas/domain/canvas-node-types'
import { AgentMessageCard } from '../../features/workflow-canvas/agent-chat/components/AgentMessageCard'
import { useAgentChatThread } from '../../features/workflow-canvas/agent-chat/api/use-agent-chat-thread'
import { chatKeys } from '../../features/workflow-canvas/agent-chat/api/chat-keys'
import { useAgentChatUiStore } from '../../features/workflow-canvas/agent-chat/store/agent-chat-ui-store'
import { StageBinding } from '../../features/series-studio/hooks/use-stage-binding'
import { node, normalizationMessages, prompt } from './fixtures'
import '@mina/ui/globals.css'
import '../../app/styles.css'
import { StoryAssetsBoard } from '../../features/story-assets/components/story-assets-board'

const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
const mode = new URLSearchParams(location.search).get('mode') ?? 'shot'
const section = { ...createSectionGroupNode({ episodeId: 'episode', kind: 'episode_shots' }, '视频镜头', 0), id: 'section' }
const initialNode: WorkflowCanvasNode = structuredClone(node)
const unbound = new URLSearchParams(location.search).has('unbound')
const nodes = [{ ...initialNode, parentId: section.id }, section]
const shotBindings = unbound ? {} : { 'storyboard-doc:sh_a1b2': { video: initialNode.id } }
const y = createWorkflowYDoc()
importWorkflowSnapshotToYjs(y, { nodes, edges: [], shotBindings })
registerWorkflowYjsRuntime('workflow', y, { nodes, edges: [], shotBindings })
useCanvasStore.getState().hydrateFromServer({ workflowId: 'workflow', nodes, edges: [], shotBindings, name: '本集', version: 1 })
y.ydoc.on('update', () => useCanvasStore.getState().applyRemoteSnapshot({ ...exportWorkflowYjsSnapshot(y), workflowId: 'workflow', allowEmpty: true }))
window.addEventListener('test-server-canvas', event => {
  importWorkflowSnapshotToYjs(y, (event as CustomEvent).detail)
})
useCanvasUiStore.getState().enterSectionFocus('section')
const syncParam = new URLSearchParams(location.search).get('sync')
if (syncParam === 'synced' || syncParam === 'connecting' || syncParam === 'disconnected') useCanvasStore.setState({ yjsConnectionStatus: syncParam })
if (new URLSearchParams(location.search).has('closedChat')) useStageChatLayoutStore.setState({ open: false })
const navEpisode = { id: 'episode', projectId: 'project', workflowId: 'workflow', episodeNumber: 1, title: '第 1 集', hasScript: true, hasStoryboard: true, assetCount: 9 } as EpisodeWithFacts

/** Standalone stage-bar fixtures have no navigation above their controls. */
function FloatingStageBar(props: ComponentProps<typeof EpisodeCanvasStageBar>) {
  return <div className="pointer-events-none absolute inset-x-3 bottom-0 top-16 z-30"><EpisodeCanvasStageBar {...props} /></div>
}

/** The script stage selects a batch as soon as normalization returns its history. */
function NormalizationTranscript() {
  const [batchId, setBatchId] = useState<string>()
  const controller = useAgentChatThread({ projectId: 'project', purpose: 'series_script' }, true)
  return <>
    <div className="flex gap-4 p-4">
      <button onClick={() => {
        client.setQueryData(chatKeys.messages('script-thread'), { items: normalizationMessages })
        setBatchId('batch-1')
      }}>完成规范化</button>
      <button onClick={() => setBatchId('batch-1')}>查看第一批</button>
      <button onClick={() => setBatchId('batch-2')}>查看第二批</button>
      <button onClick={() => client.setQueryData(chatKeys.messages('script-thread'), { items: structuredClone(normalizationMessages) })}>同步相同记录</button>
    </div>
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col p-4">
      <AgentMessageCard closable={false} composerDisabledText="规范化完成后可继续编辑。" controller={controller} documentBatchId={batchId} onClose={() => {}} surface="stage" title="剧本规范化" />
    </div>
  </>
}

function Harness() {
  const [open, setOpen] = useState(true)
  const [catalogOpen, setCatalogOpen] = useState(true)
  const [destination, setDestination] = useState('')
  const [layoutStage, setLayoutStage] = useState<EpisodeStage>('assets')
  useEffect(() => {
    useAgentChatUiStore.getState().setOpenShotNode(nodeId => setDestination(nodeId))
    return () => useAgentChatUiStore.getState().setOpenShotNode(undefined)
  }, [])
  const [sectionEmpty, setSectionEmpty] = useState(new URLSearchParams(location.search).has('emptyCanvas'))
  const [episodeId, setEpisodeId] = useState('episode')
  const stageAction = useStageAction({ projectId: 'project', threadId: 'episode-thread' })
  const storyboardDocument = useStoryDocument({ type: 'project', id: 'project' }, 'storyboard', 'episode')
  useStoryboardCanvasOrder(storyboardDocument.document, 'workflow')
  const stageThread = useAgentChatThread({ workflowId: 'workflow', purpose: 'episode' }, ['canvas-chat', 'shot-workspace', 'shot-chat', 'storyboard-chat'].includes(mode))
  const chatOpen = useStageChatLayoutStore(state => state.open)
  const currentNode = useCanvasStore((state) => state.nodes.find((item) => item.id === node.id))
  const canvasNodes = useCanvasStore((state) => state.nodes)
  const canvasBindings = useCanvasStore((state) => state.shotBindings)
  useWorkflowRuntimeStore.getState().actions.onRunSelection = () => setDestination('run-videos')
  const row = { body: new URLSearchParams(location.search).has('longSource') ? prompt.repeat(8) : prompt, boundNodeId: node.id, index: 1, shotId: 'sh_a1b2', durationSeconds: 12, state: 'not_generated' as const, summary: prompt }
  return <main className="relative flex h-dvh flex-col bg-background text-foreground">
    {mode === 'canvas-chat' ? <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col">
      <AgentMessageCard closable={false} controller={stageThread} onClose={() => {}} surface="canvas" title="画布聊天" />
    </div> : null}
    {mode === 'normalization' ? <NormalizationTranscript /> : null}
    {mode === 'story-board' ? <div className="h-full w-full max-w-[640px] overflow-y-auto rounded-md border border-border bg-surface-container-lowest p-3"><StoryAssetsBoard scope={{ type: 'project', id: 'project' }} surface="panel" /></div> : null}
    {mode === 'asset-catalog' ? <div className="flex h-full min-h-0 gap-3 bg-canvas-background p-3">
      {/* The real stage: the library floats beside the canvas, and the canvas stays visible. */}
      {catalogOpen ? <div className="h-full w-[400px] max-w-full flex-none"><EpisodeAssetLibrary episodeId="episode" projectId="project" workflowId="workflow" scope={{ type: 'project', id: 'project' }} onClose={() => setCatalogOpen(false)} onGenerateMissingAssets={targets => setDestination(targets.join(','))} /></div> : null}
      <div className="relative min-w-0 flex-1" data-testid="generation-graph">
        <FloatingStageBar episodeId="episode" libraryOpen={catalogOpen} onExtractAssets={() => {}} onNextStage={setDestination} onToggleLibrary={() => setCatalogOpen(value => !value)} scope={{ type: 'project', id: 'project' }} sectionEmpty={false} stage="assets" stageAction={stageAction} threadId="episode-thread" />
      </div>
    </div> : null}
    {mode === 'asset-library' ? <div className="h-full w-full max-w-[380px]"><EpisodeAssetLibrary episodeId="episode" projectId="project" workflowId="workflow" scope={{ type: 'project', id: 'project' }} onClose={() => {}} onGenerateMissingAssets={targets => setDestination(targets.join(','))} /></div> : null}
    {mode === 'shot-rail' ? <div className="h-full w-full max-w-[380px]"><EpisodeShotRail episodeId="episode" workflowId="workflow" scope={{ type: 'project', id: 'project' }} onClose={() => {}} planning={stageAction.isRunning} onPlanShots={() => {}} onAiFillShot={(shotId, index, instructions) => stageAction.runAsync({ chainKey: 'production.storyboard_to_video', documentTarget: { docType: 'storyboard', episodeId: 'episode' }, runIntent: { mode: 'revise', targetIds: [shotId] }, text: fillShotPrompt({ index, instructions }, 'zh-Hans') })} /></div> : null}
    {mode === 'shot-workspace' ? <div className="grid h-full min-h-0 grid-cols-[380px_minmax(0,1fr)] gap-4">
      <EpisodeShotRail episodeId="episode" workflowId="workflow" scope={{ type: 'project', id: 'project' }} onClose={() => {}} planning={stageAction.isRunning} onPlanShots={() => {}} onAiFillShot={(shotId, index, instructions) => stageAction.runAsync({ chainKey: 'production.storyboard_to_video', documentTarget: { docType: 'storyboard', episodeId: 'episode' }, runIntent: { mode: 'revise', targetIds: [shotId] }, text: fillShotPrompt({ index, instructions }, 'zh-Hans') })} />
      {chatOpen ? <StageChatPanel controller={stageThread} episodeId="episode" surface={sectionSurface('episode_shots')} title="分镜视频" /> : null}
    </div> : null}
    {mode === 'shot-chat' ? <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col">
      <StageBinding chainKey="production.storyboard_to_video" documentTarget={{ docType: 'storyboard', episodeId: 'episode' }} runIntent={{ mode: 'revise' }} />
      <StageChatPanel controller={stageThread} episodeId="episode" surface={sectionSurface('episode_shots')} title="分镜视频" /></div> : null}
    {mode === 'assets' ? <div className="grid flex-1 place-items-center p-6"><EpisodeAssetsGuide busy={new URLSearchParams(location.search).has('busy')} episodeId="episode" onContinue={() => setDestination('storyboard')} onExtract={() => setDestination('extract')} onReview={() => setDestination('review-assets')} /></div> : null}
    {mode === 'assets-canvas' ? <>
      <button className="absolute left-10 top-56 h-32 w-52 rounded-xl border border-border bg-muted" data-testid="canvas-target" onClick={() => setDestination('canvas')}>画布节点</button>
      <div className="absolute bottom-4 right-4 flex gap-4">
        <button onClick={() => void client.invalidateQueries({ queryKey: studioKeys.episodeAssets(episodeId) })}>刷新资产状态</button>
        <button onClick={() => setSectionEmpty(!sectionEmpty)}>切换空画布</button>
        <button onClick={() => setEpisodeId(episodeId === 'episode' ? 'other-episode' : 'episode')}>切换集数</button>
      </div>
      <FloatingStageBar episodeId={episodeId} libraryOpen={false} onExtractAssets={() => setDestination('extract')} onNextStage={setDestination} onToggleLibrary={() => setDestination('review-assets')} scope={{ type: 'project', id: 'project' }} sectionEmpty={sectionEmpty} stage="assets" stageAction={stageAction} threadId="episode-thread" />
    </> : null}
    {mode === 'storyboard' ? <StoryboardTab episodeId="episode" onGenerateVideos={() => setDestination('videos')} onOpenAssets={() => setDestination('assets')} onOpenShotOnCanvas={() => setDestination('canvas')} scope={{ type: 'project', id: 'project' }} stageAction={stageAction} threadId="episode-thread" workflowId="workflow" /> : null}
    {mode === 'storyboard-chat' ? <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_400px] gap-4">
      <StoryboardTab episodeId="episode" onGenerateVideos={() => setDestination('videos')} onOpenAssets={() => setDestination('assets')} onOpenShotOnCanvas={() => setDestination('canvas')} scope={{ type: 'project', id: 'project' }} stageAction={stageAction} threadId="episode-thread" workflowId="workflow" />
      <StageChatPanel controller={stageThread} episodeId="episode" surface={stageSurface('writing.storyboard')} title="分镜表" />
    </div> : null}
    {mode === 'cut' ? <FloatingStageBar episodeId="episode" libraryOpen={false} onExtractAssets={() => {}} onNextStage={setDestination} onToggleLibrary={() => {}} scope={{ type: 'project', id: 'project' }} sectionEmpty={false} stage="cut" stageAction={stageAction} threadId="episode-thread" /> : null}
    {mode === 'stage-nav' ? <div className="relative h-24 bg-canvas-background p-3">
      <EpisodeStageNav activeStage={(new URLSearchParams(location.search).get('stage') ?? 'assets') as EpisodeStage} assetsConfirmed episode={navEpisode} neighbors={{ next: { ...navEpisode, id: 'episode-2' } }} onSelectStage={setDestination} projectId="project" storyboardConfirmed={false} />
    </div> : null}
    {mode === 'stage-layout' ? <div className="relative h-full w-full min-w-0 bg-canvas-background" data-testid="episode-stage-panel">
      <button className="absolute bottom-32 left-10 h-24 w-40 border border-border bg-background" data-testid="canvas-target" onClick={() => setDestination('canvas')}>画布节点</button>
      <div className="pointer-events-none relative z-30 flex h-full min-h-0 min-w-0 flex-col">
        <div className="flex shrink-0 flex-wrap items-start justify-end gap-3 p-3">
          <div className="min-w-0 flex-[1_1_40rem]">
            <EpisodeStageNav activeStage={layoutStage} assetsConfirmed episode={{ ...navEpisode, title: new URLSearchParams(location.search).has('shortTitle') ? '第 1 集' : '长剧集标题：重逢之后的故事与尚未揭晓的秘密' }} neighbors={{ previous: { ...navEpisode, id: 'episode-0' }, next: { ...navEpisode, id: 'episode-2' } }} onSelectStage={setLayoutStage} projectId="project" storyboardConfirmed />
          </div>
          {!chatOpen ? <StageChatLauncher /> : null}
        </div>
        {layoutStage === 'assets' || layoutStage === 'cut' ? <div className="min-h-0 flex-1 px-3">
          <EpisodeCanvasStageBar episodeId="episode" libraryOpen={false} onExtractAssets={() => setDestination('extract')} onNextStage={setLayoutStage} onToggleLibrary={() => setDestination('review-assets')} scope={{ type: 'project', id: 'project' }} sectionEmpty={false} stage={layoutStage} stageAction={stageAction} threadId="episode-thread" />
        </div> : <div className="pointer-events-auto relative min-h-0 flex-1 bg-background" data-testid="stage-document">剧本文档</div>}
      </div>
    </div> : null}
    {mode === 'shot' ? <>
      <button onClick={() => setOpen(true)}>打开镜头</button>
      <ShotDetailDialog row={open ? row : undefined} rows={[row]} workflowId="workflow" onClose={() => setOpen(false)} onOpenShotOnCanvas={() => {}} onSelectShot={() => {}} />
      <output data-testid="prompt" hidden>{currentNode && isMediaGenerationNode(currentNode) ? currentNode.data.config.task?.prompt : ''}</output>
    </> : null}
    <output data-testid="destination">{destination}</output>
    <output data-testid="canvas-nodes" hidden>{JSON.stringify(canvasNodes)}</output>
    <output data-testid="canvas-bindings" hidden>{JSON.stringify(canvasBindings)}</output>
  </main>
}
const router = createRouter({ history: createMemoryHistory({ initialEntries: ['/'] }), routeTree: createRootRoute({ component: Harness }) })
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><I18nProvider><RouterProvider router={router as never} /></I18nProvider></QueryClientProvider>)
