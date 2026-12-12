import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  useDefaultLayout,
} from '@mina/ui/components/resizable'

import { useMessages } from '../../../app/i18n-provider'
import { useAgentChatEvents } from '../agent-chat/api/use-agent-chat-events'
import { useAgentChatThread } from '../agent-chat/api/use-agent-chat-thread'
import { CanvasAssistantPanel } from '../assistant/CanvasAssistantPanel'
import { openCanvasAssistant, useCanvasAssistantStore } from '../assistant/assistant-store'
import { registerHelpDestination } from '../../product-help/domain/destinations'
import { useAgentChatUiStore } from '../agent-chat/store/agent-chat-ui-store'
import { useEpisodeForWorkflow } from '../../series-studio/hooks/use-episode-for-workflow'
import { agentReturnSession } from '../../../app/agent-return'
import type { EpisodeStage } from '../../series-studio/domain/episode-stage'
import { CanvasHost, type CanvasHostChromeContext } from '../host/CanvasHost'
import { SaveStatusPill } from './SaveStatusPill'
import { CanvasGenerationSettings } from './CanvasGenerationSettings'

interface WorkflowCanvasPageProps {
  returnTab?: EpisodeStage | undefined
  workflowId: string
}

const pageShellClassName = 'relative h-dvh w-screen min-w-0 overflow-hidden bg-background text-foreground'
const headerClassName = 'pointer-events-auto absolute left-3 top-3 z-30 flex h-10 min-w-0 items-center gap-1 rounded-xl border border-border/80 bg-surface-container-lowest/95 px-1.5 text-foreground shadow-floating backdrop-blur-md'
const headerDividerClassName = 'mx-0.5 h-5 w-px flex-none bg-border/80'
const backLinkClassName = 'flex h-8 flex-none items-center justify-center gap-1.5 rounded-lg px-2 text-muted-foreground transition-[background-color,color] hover:bg-accent hover:text-foreground'
const chatPanelClassName = 'min-w-0 overflow-hidden bg-canvas-background py-3 pr-3'
const canvasOnlyPanelIds = ['canvas']
const canvasWithAgentChatPanelIds = ['canvas', 'agentChat']
const canvasOnlyLayout = { canvas: 100 }
const canvasWithAgentChatLayout = { agentChat: 30, canvas: 70 }

export function WorkflowCanvasPage({ returnTab, workflowId }: WorkflowCanvasPageProps) {
  const m = useMessages()
  const chatOpen = useAgentChatUiStore((state) => state.messageCardOpen || state.composerOpen)
  const closeAgentChat = useAgentChatUiStore((state) => state.closeAll)
  const agentChatLayout = useDefaultLayout({
    id: 'mina.workflow-canvas.agent-chat',
    panelIds: chatOpen ? canvasWithAgentChatPanelIds : canvasOnlyPanelIds,
  })
  const [agentChatAnchorElement, setAgentChatAnchorElement] = useState<HTMLDivElement | null>(null)
  const agentThread = useAgentChatThread({ workflowId }, chatOpen)
  useAgentChatEvents(agentThread.activeThread?.id)
  // 分集画布返回工作台；普通画布返回项目列表，各自只展示一个返回入口。
  const episodeQuery = useEpisodeForWorkflow(workflowId)
  const episode = episodeQuery.data
  // Opened from an agent session, the canvas leads back to that conversation.
  const agentSessionId = useMemo(() => agentReturnSession({ workflowId }), [workflowId])

  useEffect(() => {
    return () => {
      useAgentChatUiStore.getState().closeAll()
      useCanvasAssistantStore.getState().reset()
    }
  }, [workflowId])
  // Closing the panel ends a pin: the next opening follows the selection again.
  // The one place the two assistants meet: an answer may offer to open this canvas's assistant.
  useEffect(() => registerHelpDestination('canvas_assistant.open', () => openCanvasAssistant()), [])
  useEffect(() => {
    if (!chatOpen) useCanvasAssistantStore.getState().pin(undefined)
  }, [chatOpen])

  const handleAgentChatAnchorRef = useCallback((node: HTMLDivElement | null) => {
    setAgentChatAnchorElement(node)
  }, [])

  const renderChrome = useCallback(({ viewerRole, yjsConnectionStatus }: CanvasHostChromeContext) => (
    <header className={headerClassName}>
      {agentSessionId ? (
        <Link
          className="flex h-8 flex-none items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground"
          params={{ sessionId: agentSessionId }}
          to="/agents/s/$sessionId"
        >
          <ArrowLeft aria-hidden="true" size={17} />
          {m.agent_back_to_session()}
        </Link>
      ) : episode ? (
        <Link
          className="flex h-8 flex-none items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground"
          params={{ episodeId: episode.id, projectId: episode.projectId }}
          search={{ tab: returnTab ?? 'script' }}
          to="/studio/$projectId/$episodeId"
        >
          <ArrowLeft aria-hidden="true" size={17} />
          {m.series_studio_back_to_studio()}
        </Link>
      ) : !episodeQuery.isPending ? (
        <Link aria-label={m.workflow_canvas_back_to_list()} className={backLinkClassName} to="/projects">
          <ArrowLeft aria-hidden="true" size={17} />
        </Link>
      ) : null}
      <span aria-hidden="true" className={headerDividerClassName} />
      <SaveStatusPill yjsConnectionStatus={yjsConnectionStatus} />
      {viewerRole !== 'viewer' ? (
        <CanvasGenerationSettings
          before={<span aria-hidden="true" className={headerDividerClassName} />}
          projectId={episode?.projectId}
          workflowId={workflowId}
        />
      ) : null}
      {viewerRole === 'viewer' ? (
        <span className="ml-1 rounded-md bg-muted/70 px-2 py-1 text-xs font-medium text-muted-foreground">
          {m.collaboration_view_only_badge()}
        </span>
      ) : null}
    </header>
  ), [agentSessionId, episode, episodeQuery.isPending, m, returnTab, workflowId])

  return (
    <div className={pageShellClassName}>
      <ResizablePanelGroup
        className="h-full w-full"
        defaultLayout={agentChatLayout.defaultLayout ?? (chatOpen ? canvasWithAgentChatLayout : canvasOnlyLayout)}
        id="workflow-canvas-agent-chat"
        onLayoutChanged={agentChatLayout.onLayoutChanged}
        orientation="horizontal"
      >
        <ResizablePanel
          className="min-w-0"
          defaultSize={chatOpen ? '70%' : '100%'}
          id="canvas"
          minSize={chatOpen ? '55%' : '100%'}
        >
          <CanvasHost
            agentChatAnchorElement={agentChatAnchorElement}
            agentChatThreadId={agentThread.activeThread?.id}
            chrome={renderChrome}
            workflowId={workflowId}
          />
        </ResizablePanel>
        {chatOpen ? (
          <>
            {/* The gutter shows no rule of its own; only a small grip appears on hover. */}
            <ResizableHandle
              className="z-40 w-3 bg-canvas-background [&>div]:h-8 [&>div]:w-1 [&>div]:rounded-full [&>div]:bg-transparent [&>div]:transition-colors hover:[&>div]:bg-input focus-visible:[&>div]:bg-input active:[&>div]:bg-foreground-quaternary"
              withHandle
            />
            <ResizablePanel
              className={chatPanelClassName}
              defaultSize="30%"
              id="agentChat"
              maxSize="45%"
              minSize="30%"
            >
              <div
                className="h-full min-w-0 overflow-hidden rounded-md border border-border bg-background shadow-floating"
                ref={handleAgentChatAnchorRef}
              >
                <CanvasAssistantPanel canvasThread={agentThread} onClose={closeAgentChat} />
              </div>
            </ResizablePanel>
          </>
        ) : null}
      </ResizablePanelGroup>
    </div>
  )
}
