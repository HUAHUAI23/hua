import { useState } from 'react'
import { Users } from 'lucide-react'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'

import { useI18n } from '../../../app/i18n-provider'
import { ShareDialog } from './ShareDialog'

/**
 * Circular share entry for the canvas, sitting beside the chat launcher.
 * Opens the share/collaborators dialog (which is permission-aware).
 */
export function CanvasShareLauncher({ workflowId }: { workflowId: string }) {
  const { messages: m } = useI18n()
  const [open, setOpen] = useState(false)
  const label = m.collaboration_share_tooltip()

  return (
    <>
      <HoverTooltip disabled={open} label={label} side="left">
        <button
          aria-label={label}
          className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-surface-container-lowest text-foreground-secondary shadow-sm transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:stroke-[2.25]"
          onClick={() => setOpen(true)}
          type="button"
        >
          <Users aria-hidden="true" className="size-4" />
        </button>
      </HoverTooltip>
      <ShareDialog onOpenChange={setOpen} open={open} resourceId={workflowId} resourceType="workflow" />
    </>
  )
}
