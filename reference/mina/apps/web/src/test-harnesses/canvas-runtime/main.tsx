import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '../../app/i18n-provider'
import { PlacedToaster } from '../../app/PlacedToaster'
import { AuthProvider } from '../../features/auth/components/auth-provider'
import { CanvasHost } from '../../features/workflow-canvas/host/CanvasHost'
import { useNodeRuntimeStore } from '../../features/workflow-canvas/store/node-runtime-store'
import { useWorkflowPresenceStore } from '../../features/workflow-canvas/sync/workflow-presence'
import { useCanvasStore } from '../../features/workflow-canvas/store/canvas-store'
import { useCanvasUiStore } from '../../features/workflow-canvas/store/canvas-ui-store'
import { getWorkflowYjsRuntimeForWorkflow, subscribeWorkflowYjsRuntime } from '../../features/workflow-canvas/sync/yjs/workflow-yjs-store'
import { importWorkflowSnapshotToYjs } from '../../features/workflow-canvas/sync/yjs/yjs-document'
import { useEpisodeAssets } from '../../features/series-studio/hooks/use-episode-assets'
import { EpisodeCanvasStageBar } from '../../features/series-studio/components/episode/EpisodeCanvasStageBar'
import { EpisodeCanvasLayer } from '../../features/series-studio/components/episode/EpisodeCanvasLayer'
import { useStageAction } from '../../features/series-studio/hooks/use-stage-action'
import '@mina/ui/globals.css'
import '../../app/styles.css'
import '../../features/workflow-canvas/workflow-canvas.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
function AssetsChrome() {
  const stageAction = useStageAction({ projectId: 'project', threadId: 'episode-thread' })
  const nodes = useCanvasStore(state => state.nodes)
  useEffect(() => {
    if (nodes.some(node => node.id === 'section')) useCanvasUiStore.getState().enterSectionFocus('section')
  }, [nodes])
  return <EpisodeCanvasStageBar episodeId="episode" libraryOpen={false}
    onExtractAssets={() => {}} onNextStage={() => {}} onToggleLibrary={() => {}}
    scope={{ type: 'project', id: 'project' }} sectionEmpty={false} stage="assets" stageAction={stageAction} threadId="episode-thread" />
}
function Harness() {
  const facts = useNodeRuntimeStore(state => state.byNodeId)
  const peers = useWorkflowPresenceStore(state => state.peers)
  const nodes = useCanvasStore(state => state.nodes)
  const assets = useEpisodeAssets('episode')
  useEffect(() => {
    // No collaboration server in this harness: seed its local document from the mocked HTTP snapshot.
    const seed = () => {
      const runtime = getWorkflowYjsRuntimeForWorkflow('runtime-workflow')
      const snapshot = useCanvasStore.getState()
      if (runtime && runtime.y.nodes.size === 0 && snapshot.nodes.length) {
        importWorkflowSnapshotToYjs(runtime.y, snapshot, 'mina-bootstrap')
      }
    }
    seed()
    return subscribeWorkflowYjsRuntime('runtime-workflow', seed)
  }, [])
  const host = <CanvasHost agentChatLaunchers={false} chrome={() => new URLSearchParams(location.search).has('assets') ? <AssetsChrome /> : null} workflowId="runtime-workflow" />
  // `?documentStage`: the canvas as it sits behind a document stage, under a transparent nav row.
  const documentStage = new URLSearchParams(location.search).has('documentStage')
  return <main className={documentStage ? 'relative h-dvh bg-background' : 'h-dvh'}>
    {documentStage ? <EpisodeCanvasLayer active={false}>{host}</EpisodeCanvasLayer> : host}
    {documentStage ? <div className="pointer-events-none relative z-30 h-16" data-testid="nav-row" /> : null}
    <output data-testid="runtime-facts" hidden>{JSON.stringify(facts)}</output>
    <output data-testid="presence-peers" hidden>{JSON.stringify(peers)}</output>
    <output data-testid="canvas-nodes" hidden>{JSON.stringify(nodes)}</output>
    <output data-testid="asset-images" hidden>{assets.data?.[0]?.asset.images.length ?? 0}</output>
  </main>
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><AuthProvider><I18nProvider><Harness /><PlacedToaster /></I18nProvider></AuthProvider></QueryClientProvider>)
