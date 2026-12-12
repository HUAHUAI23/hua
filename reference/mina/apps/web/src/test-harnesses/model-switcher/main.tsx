/**
 * The in-place model switchers on their own: a conversation's (as the canvas and studio composers
 * show it) and a script's (as the script workbench shows it), over a loaded thread list.
 */
import { useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { useQueryClient } from '@tanstack/react-query'
import type { ChatThread } from '@mina/contracts/modules/chat'

import { AppProviders } from '../../app/providers'
import { chatKeys } from '../../features/workflow-canvas/agent-chat/api/chat-keys'
import { ThreadModelSwitcher } from '../../features/workflow-canvas/agent-chat/components/ThreadModelSwitcher'
import type { AgentChatThreadListCache } from '../../features/workflow-canvas/agent-chat/domain/chat-thread-cache'
import { ScriptModelSwitcher } from '../../features/screenwriting/components/ScriptModelSwitcher'
import '@mina/ui/globals.css'
import '../../app/styles.css'

const now = '2026-10-12T08:00:00.000Z'
const thread: ChatThread = { id: 'thread_1', accountId: 'account_1', workflowId: 'workflow_1', status: 'active', createdAt: now, updatedAt: now }
const threadsKey = chatKeys.threads({ workflowId: 'workflow_1' })

function Harness() {
  const queryClient = useQueryClient()
  useState(() => queryClient.setQueryData<AgentChatThreadListCache>(threadsKey, { pageParams: [undefined], pages: [{ items: [thread] }] }))
  const cached = useSyncExternalStore(
    listener => queryClient.getQueryCache().subscribe(listener),
    () => queryClient.getQueryData<AgentChatThreadListCache>(threadsKey)?.pages[0]?.items[0]?.model ?? '',
  )
  return <main className="grid max-w-xl gap-6 p-6">
    <section aria-label="conversation" className="flex h-10 items-center gap-2 rounded-md border border-border px-2">
      <ThreadModelSwitcher threadId="thread_1" />
    </section>
    <output data-testid="thread-model">{cached}</output>
    <section aria-label="script" className="flex h-9 items-center gap-2 rounded-md border border-border px-2">
      <ScriptModelSwitcher script={{ id: 'script_1' }} />
    </section>
  </main>
}

createRoot(document.getElementById('root')!).render(<AppProviders><Harness /></AppProviders>)
