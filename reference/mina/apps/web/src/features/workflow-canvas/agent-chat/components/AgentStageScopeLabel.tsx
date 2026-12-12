import { TextSelect } from 'lucide-react'

import { useMessages } from '../../../../app/i18n-provider'
import { useAgentChatUiStore } from '../store/agent-chat-ui-store'

/**
 * What this message will change: the selected excerpt, or the whole
 * document. Scope is decided by what the user selected in the panel,
 * so it has to be visible next to the send button — otherwise the
 * difference between rewriting a scene and rewriting the script is
 * invisible until it has already happened.
 */
export function AgentStageScopeLabel() {
  const m = useMessages()
  const target = useAgentChatUiStore((state) => state.stageBinding?.documentTarget)
  if (!target) {
    return null
  }
  const selection = target.selection
  return (
    <span
      className={selection
        ? 'inline-flex min-w-0 items-center gap-1.5 rounded-sm bg-muted px-1.5 py-0.5 text-xs text-foreground-secondary'
        : 'inline-flex min-w-0 items-center gap-1.5 px-1.5 py-0.5 text-xs text-foreground-quaternary'}
    >
      {selection ? <TextSelect aria-hidden="true" className="size-3 flex-none" /> : null}
      <span className="truncate">
        {selection
          ? m.series_studio_scope_selection({ count: selection.end - selection.start })
          : target.docType === 'script_batch'
            ? m.series_studio_scope_batch()
            : m.series_studio_scope_document()}
      </span>
    </span>
  )
}
