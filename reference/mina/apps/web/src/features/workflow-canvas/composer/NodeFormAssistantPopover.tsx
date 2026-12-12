/** The node form's AI button: opens the canvas assistant pinned to this node (or the new-node draft). */
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { WandSparkles } from 'lucide-react'

import { useMessages } from '../../../app/i18n-provider'
import { openCanvasAssistant } from '../assistant/assistant-store'
import { useComposerSurface } from './composer-surface'
import { useMediaTaskForm } from './media-task-form'
import { useCanvasCanEdit } from '../store/canvas-permissions-store'

export function NodeFormAssistantPopover() {
  const m = useMessages()
  const surface = useComposerSurface()
  const { composerId } = useMediaTaskForm()
  const canEdit = useCanvasCanEdit()
  if (!canEdit) return null

  // A bounded container (a dialog) shows the conversation inside itself;
  // on the canvas the side panel is the one place conversations live.
  if (surface.openAssistant) {
    return (
      <HoverTooltip label={m.node_form_ai_optimize()} side="top" sideOffset={10}>
        <Button
          aria-label={m.node_form_ai_optimize()}
          className="h-9 gap-1.5 px-2 text-xs text-muted-foreground"
          onClick={surface.openAssistant}
          size="sm"
          type="button"
          variant="ghost"
        >
          <WandSparkles aria-hidden="true" />
          {m.node_form_ai_optimize()}
        </Button>
      </HoverTooltip>
    )
  }

  const open = () => openCanvasAssistant(composerId === 'draft'
    ? { kind: 'draft' }
    : { kind: 'node', nodeId: composerId.slice('node:'.length) })
  return (
    <HoverTooltip label={m.node_form_ai_optimize()} side="top" sideOffset={10}>
      <Button
        aria-label={m.node_form_ai_optimize()}
        className="size-9 text-muted-foreground"
        onClick={open}
        size="icon-lg"
        type="button"
        variant="ghost"
      >
        <WandSparkles aria-hidden="true" />
      </Button>
    </HoverTooltip>
  )
}
