import { toast } from 'sonner'

import type { WebMessages } from '../../../lib/i18n-messages'

export const notifyCanvasNodesRemoved = (
  count: number,
  messages: WebMessages,
  onUndo: () => void,
): void => {
  if (count === 0) {
    return
  }
  toast.success(messages.workflow_canvas_nodes_removed({ count }), {
    action: {
      label: messages.keyboard_guide_edit_undo(),
      onClick: onUndo,
    },
    description: messages.workflow_canvas_nodes_removed_description(),
    duration: 5_000,
  })
}
