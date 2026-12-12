import { useCallback } from 'react'
import { Panel } from '@xyflow/react'
import { Images } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'

import { useAgentChatUiStore } from '../store/agent-chat-ui-store'
import { useCanvasUiStore } from '../../store/canvas-ui-store'
import { CanvasShareLauncher } from '../../../collaboration/components/CanvasShareLauncher'
import { useMessages } from '../../../../app/i18n-provider'
import { AgentAssetsPortalCard } from './AgentAssetsPortalCard'
import { AgentLauncherButton } from './AgentLauncherButton'
import { AgentSettingsDialog } from './AgentSettingsDialog'

interface AgentChatOverlayProps {
  chatAnchorElement: HTMLElement | null
  /**
   * Whether the canvas offers its own way into the conversation. A host
   * that already shows one (the series studio's stage panel) turns this
   * off: two entry points to the same thread read as two conversations.
   */
  launchers?: boolean
  threadId: string | undefined
  workflowId: string
}

export function AgentChatOverlay({ chatAnchorElement, launchers = true, workflowId }: AgentChatOverlayProps) {
  const m = useMessages()
  const messageCardOpen = useAgentChatUiStore((state) => state.messageCardOpen)
  const closeAll = useAgentChatUiStore((state) => state.closeAll)
  const openChat = useAgentChatUiStore((state) => state.openChat)
  const assetsPanelOpen = useAgentChatUiStore((state) => state.assetsPanelOpen)
  const settingsPanelOpen = useAgentChatUiStore((state) => state.settingsPanelOpen)
  const setAssetsPanelOpen = useAgentChatUiStore((state) => state.setAssetsPanelOpen)
  const setSettingsPanelOpen = useAgentChatUiStore((state) => state.setSettingsPanelOpen)
  const openMediaGallery = useCanvasUiStore((state) => state.openMediaGallery)

  const toggleChat = useCallback(() => {
    if (messageCardOpen) {
      closeAll()
      return
    }
    openChat()
  }, [closeAll, messageCardOpen, openChat])

  return (
    <>
      {launchers ? (
        <Panel
          position="top-right"
          className="mina-wc-agent-panel nodrag nowheel nopan pointer-events-auto"
          data-mina-canvas-ignore="true"
          data-mina-canvas-panel-root="true"
        >
          <div className="flex items-center gap-2">
            <HoverTooltip label={m.workflow_canvas_media_gallery()} side="left">
              <Button
                aria-label={m.workflow_canvas_media_gallery()}
                className="inline-flex size-8 items-center justify-center rounded-lg border border-border/80 bg-surface-container-lowest/95 text-foreground-secondary shadow-floating backdrop-blur-sm transition-[background-color,color,transform] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 active:scale-[0.97] [&_svg]:stroke-[2.1]"
                onClick={openMediaGallery}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <Images aria-hidden="true" className="size-[17px]" />
              </Button>
            </HoverTooltip>
            <CanvasShareLauncher workflowId={workflowId} />
            {messageCardOpen ? null : <AgentLauncherButton active={messageCardOpen} onClick={toggleChat} />}
          </div>
        </Panel>
      ) : null}
      <AgentAssetsPortalCard
        anchorElement={chatAnchorElement}
        onOpenChange={setAssetsPanelOpen}
        open={assetsPanelOpen}
        workflowId={workflowId}
      />
      <AgentSettingsDialog onOpenChange={setSettingsPanelOpen} open={settingsPanelOpen} />
    </>
  )
}
