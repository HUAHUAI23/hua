import { MessageSquare } from 'lucide-react'

import { useMessages } from '../../../app/i18n-provider'
import type { AgentChatThreadController } from '../../workflow-canvas/agent-chat/api/use-agent-chat-thread'
import type { AgentChatSurface } from '../../workflow-canvas/agent-chat/domain/chat-surface'
import { AgentMessageCard } from '../../workflow-canvas/agent-chat/components/AgentMessageCard'
import { useStageChatLayoutStore } from '../store/stage-chat-layout'

interface StageChatPanelProps {
  controller: AgentChatThreadController
  episodeId: string
  /** The stage this conversation belongs to, shown as the title. */
  title: string
  /** A canvas stage runs one chain in place; other stages use the default. */
  surface?: AgentChatSurface
}

const panelClassName = 'flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-border bg-background shadow-floating'
const launcherClassName = 'pointer-events-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface-container-lowest/95 px-3 text-xs font-medium text-foreground-secondary shadow-floating backdrop-blur-sm transition-colors hover:bg-accent hover:text-foreground'

/**
 * Brings the conversation back. It shares the header's wrapping layout
 * with the episode navigation, so the two never cover each other.
 */
export function StageChatLauncher() {
  const m = useMessages()
  const setOpen = useStageChatLayoutStore((state) => state.setOpen)
  return (
    <button
      aria-label={m.series_studio_chat_toggle()}
      className={launcherClassName}
      onClick={() => setOpen(true)}
      type="button"
    >
      <MessageSquare aria-hidden="true" className="size-3.5" />
      {m.series_studio_chat_toggle()}
    </button>
  )
}

/**
 * The workbench conversation, as the right half of the stage's split.
 * It is a panel and not an overlay: a conversation this long-running
 * needs its own width, and the stage underneath needs to keep all of
 * its own.
 */
export function StageChatPanel({ controller, episodeId, surface, title }: StageChatPanelProps) {
  const setOpen = useStageChatLayoutStore((state) => state.setOpen)
  return (
    <aside className={panelClassName}>
      <AgentMessageCard
        controller={controller}
        onClose={() => setOpen(false)}
        planEpisodeId={episodeId}
        surface={surface ?? 'stage'}
        title={title}
      />
    </aside>
  )
}
