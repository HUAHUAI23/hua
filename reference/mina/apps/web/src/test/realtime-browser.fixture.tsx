/** Real browser probe for production hooks; served only by the isolated local harness. */
import { createRoot } from 'react-dom/client'
import { useEffect } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import type { ChatMessageListResponse } from '@mina/contracts/modules/chat'
import { useScriptEvents } from '../features/screenwriting/hooks/use-script-events'
import { useAgentChatEvents } from '../features/workflow-canvas/agent-chat/api/use-agent-chat-events'
import { chatKeys } from '../features/workflow-canvas/agent-chat/api/chat-keys'

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const invalidations: string[] = []
const invalidate = client.invalidateQueries.bind(client)
client.invalidateQueries = (filters, options) => {
  invalidations.push(JSON.stringify(filters?.queryKey))
  return invalidate(filters, options)
}
let visible: ScriptRunEvent[] = []
function Probe({ id }: { id: string }) {
  const events = useScriptEvents(`script-${id}`)
  useAgentChatEvents(`thread-${id}`)
  useEffect(() => { visible = events }, [events])
  return <output>{events.length}</output>
}
const root = createRoot(document.getElementById('root')!)
const mount = (id: string) => root.render(<QueryClientProvider client={client}><Probe id={id} /></QueryClientProvider>)
const waitFor = async (condition: () => boolean, label: string) => {
  for (let i = 0; i < 800; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
  throw new Error(`Browser timeout: ${label}`)
}
const text = (id: string) => {
  const message = client.getQueryData<ChatMessageListResponse>(chatKeys.messages(`thread-${id}`))?.items[0]
  return message?.parts[0]?.type === 'text' ? message.parts[0].text : undefined
}
const report = (value: unknown) => fetch('/report', { method: 'POST', body: JSON.stringify(value) })
window.addEventListener('error', event => { void report({ error: event.message }) })
window.addEventListener('unhandledrejection', event => { void report({ error: String(event.reason) }) })

async function run() {
  mount('a')
  await waitFor(() => visible.length === 250 && text('a') === 'result-1', 'initial event burst')
  const burstInvalidations = invalidations.filter(key => key === JSON.stringify(['screenwriting', 'script', 'script-a'])).length
  if (burstInvalidations > 5) throw new Error(`Event burst caused ${burstInvalidations} state refreshes.`)
  await fetch('/disconnect', { method: 'POST' })
  await waitFor(() => visible.at(-1)?.sequence === 251 && text('a') === 'result-2', 'reconnect and cursor replay')
  const reconnectRefreshes = (await (await fetch('/stats')).json()).chatRefreshes['thread-a']
  if (reconnectRefreshes < 2) throw new Error('Chat did not request durable state on reconnect.')
  mount('b')
  await waitFor(() => visible.length === 1 && visible[0]?.scriptId === 'script-b' && text('b') === 'result-1', 'switch subscription')
  root.unmount()
  await new Promise(resolve => setTimeout(resolve, 1200))
  const stats = await (await fetch('/stats')).json() as { open: number; cursors: Array<{ id: string; since: number }> }
  if (stats.open !== 0) throw new Error(`Unmount leaked ${stats.open} live subscriptions.`)
  if (!stats.cursors.some(cursor => cursor.id === 'script-a' && cursor.since === 250)) throw new Error('Reconnect did not use the last accepted sequence.')
  await report({ passed: true, browser: navigator.userAgent, burstEvents: 250, burstInvalidations,
    reconnectRefreshes, openAfterUnmount: stats.open, replayCursor: 250, switchedWithoutOldEvents: true })
}
void run().catch(error => report({ error: String(error) }))
