import { MessageCircle } from 'lucide-react'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'

import { useMessages } from '../../../../app/i18n-provider'

interface AgentLauncherButtonProps {
  active: boolean
  onClick(): void
}

export function AgentLauncherButton({ active, onClick }: AgentLauncherButtonProps) {
  const m = useMessages()
  const label = active ? m.workflow_canvas_agent_close() : m.workflow_canvas_agent_open()

  return (
    <HoverTooltip label={label} side="left">
      <button
        aria-label={label}
        aria-pressed={active}
        className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-surface-container-lowest text-foreground-secondary shadow-sm transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 aria-pressed:bg-foreground aria-pressed:text-background [&_svg]:stroke-[2.25]"
        onClick={onClick}
        type="button"
      >
        <MessageCircle aria-hidden="true" className="size-4" />
      </button>
    </HoverTooltip>
  )
}
