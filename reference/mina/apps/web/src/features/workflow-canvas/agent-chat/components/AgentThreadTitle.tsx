import { useEffect, useRef, useState } from 'react'
import { Input } from '@mina/ui/components/input'

import { useMessages } from '../../../../app/i18n-provider'

interface AgentThreadTitleProps {
  disabled: boolean
  onRename(title: string): void
  title: string | undefined
}

/**
 * Shows the active conversation title and lets the user rename it inline.
 * Commits on Enter or blur and discards on Escape.
 */
export function AgentThreadTitle({ disabled, onRename, title }: AgentThreadTitleProps) {
  const m = useMessages()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const cancelledRef = useRef(false)
  const displayTitle = title ?? m.workflow_canvas_agent_conversation_untitled()

  useEffect(() => {
    if (editing) {
      const input = inputRef.current
      input?.focus()
      input?.select()
    }
  }, [editing])

  const startEditing = () => {
    if (disabled) {
      return
    }
    cancelledRef.current = false
    setDraft(title ?? '')
    setEditing(true)
  }

  const commit = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false
      setEditing(false)
      return
    }
    const next = draft.trim()
    if (next && next !== title) {
      onRename(next)
    }
    setEditing(false)
  }

  if (editing) {
    return (
      <Input
        aria-label={m.workflow_canvas_agent_rename_conversation()}
        className="h-7 w-full max-w-64 text-caption font-medium"
        maxLength={200}
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            inputRef.current?.blur()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            cancelledRef.current = true
            inputRef.current?.blur()
          }
        }}
        ref={inputRef}
        value={draft}
      />
    )
  }

  return (
    <button
      aria-label={m.workflow_canvas_agent_rename_conversation()}
      className="min-w-0 truncate rounded-sm px-1.5 py-1 text-left text-caption font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent"
      disabled={disabled}
      onClick={startEditing}
      title={displayTitle}
      type="button"
    >
      {displayTitle}
    </button>
  )
}
