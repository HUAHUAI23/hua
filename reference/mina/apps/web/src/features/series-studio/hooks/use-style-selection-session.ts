import { useCallback, useEffect, useState } from 'react'
import type { ChatThread } from '@mina/contracts/modules/chat'
import type { StyleProfile } from '@mina/contracts/modules/agent/style-profile'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import { useAgentChatThread } from '../../workflow-canvas/agent-chat/api/use-agent-chat-thread'
import { useAgentChatEvents } from '../../workflow-canvas/agent-chat/api/use-agent-chat-events'
import type { StyleSelection } from '../components/style/StyleProfileEditor'
import { draftFrom } from '../domain/style-document'
import { rebaseSelection } from '../domain/selection-rebase'

type SelectionSession = { id: string; selection: StyleSelection; thread?: ChatThread; error?: Error | undefined }

/** Each selected passage owns its conversation, including when reopened after a rewrite. */
export function useStyleSelectionSession(scope: AssetScope) {
  // Explicit creation avoids bootstrapping or adopting an unrelated selection thread.
  const threads = useAgentChatThread({ projectId: scope.id, purpose: 'document_selection' }, false)
  const [sessions, setSessions] = useState<SelectionSession[]>([])
  const [activeId, setActiveId] = useState<string>()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'discuss' | 'rewrite'>('discuss')
  useEffect(() => { setSessions([]); setActiveId(undefined); setOpen(false) }, [scope.id, scope.type])
  const session = sessions.find(item => item.id === activeId)
  const threadId = session?.thread?.id
  // Keep consuming completion events if the user closes the popup during a run.
  useAgentChatEvents(threadId)

  const create = (id: string) => {
    setSessions(items => items.map(item => item.id === id ? { ...item, error: undefined } : item))
    void threads.createThreadAsync().then(thread => {
      setSessions(items => items.map(item => item.id === id ? { ...item, thread } : item))
    }).catch(error => {
      setSessions(items => items.map(item => item.id === id ? { ...item, error: error instanceof Error ? error : new Error(String(error)) } : item))
    })
  }
  const start = (selection: StyleSelection, nextMode: 'discuss' | 'rewrite') => {
    const previous = sessions.find(item => item.selection.field === selection.field && item.selection.start === selection.start && item.selection.end === selection.end
      && item.selection.value.slice(item.selection.start, item.selection.end) === selection.value.slice(selection.start, selection.end))
    const id = previous?.id ?? crypto.randomUUID()
    setActiveId(id); setMode(nextMode); setOpen(true)
    if (!previous) {
      setSessions(items => [...items, { id, selection }])
      create(id)
    }
  }
  const rebase = useCallback((profile: StyleProfile) => {
    const fields = draftFrom(profile)
    setSessions(items => items.map(item => {
      const selected = item.selection, value = fields[selected.field]
      return value === selected.value ? item : { ...item, selection: { ...selected, ...rebaseSelection(selected.value, value, selected), value } }
    }))
  }, [])

  return {
    open, setOpen, mode, setMode, start, rebase, threadId, sessionId: activeId, selection: session?.selection,
    controller: { ...threads, activeThread: session?.thread, error: session?.error ?? null,
      isLoading: Boolean(session && !session.thread && !session.error),
      retry: () => { if (session && !session.thread) create(session.id) },
    },
  }
}
