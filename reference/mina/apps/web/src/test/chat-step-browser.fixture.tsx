/** Real browser, production hook/query code, local generated events only. */
import { createRoot } from 'react-dom/client'
import { useEffect } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { useAgentChatEvents } from '../features/workflow-canvas/agent-chat/api/use-agent-chat-events'
import { listChatMessages } from '../features/workflow-canvas/agent-chat/api/chat-client'
import { chatKeys } from '../features/workflow-canvas/agent-chat/api/chat-keys'
import { useAgentRunTimelineStore, type AgentRunTimeline } from '../features/workflow-canvas/agent-chat/plan/run-timeline-store'
import { shareChatMessageList } from '../features/chat-core/domain/chat-message-cache'

const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
let timeline: AgentRunTimeline | undefined, timelineNotifications = 0
useAgentRunTimelineStore.subscribe(() => { timelineNotifications++ })
let visible: ChatMessage | undefined, renders = 0, updates = 0
client.getQueryCache().subscribe(event => { if (event.type === 'updated') updates++ })
function Probe({ id }: { id: string }) {
  useAgentChatEvents(id)
  const query = useQuery({ queryKey: chatKeys.messages(id), queryFn: () => listChatMessages(id), structuralSharing: shareChatMessageList })
  const message = query.data?.items[0]
  const currentTimeline = useAgentRunTimelineStore(state => state.timelineByMessageId.message)
  useEffect(() => { timeline = currentTimeline }, [currentTimeline])
  useEffect(() => { visible = message; renders++ }, [message])
  return <output data-status={message?.status}>{message?.parts[0]?.type === 'text' || message?.parts[0]?.type === 'document' ? message.parts[0].text : ''}</output>
}
const root = createRoot(document.getElementById('root')!)
const mount = (id: string) => root.render(<QueryClientProvider client={client}><Probe id={id} /></QueryClientProvider>)
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const waitFor = async (condition: () => boolean | Promise<boolean>, label: string) => {
  for (let i = 0; i < 500; i++) { if (await condition()) return; await pause(10) }
  throw new Error(`Browser timeout: ${label}`)
}
type Stats = { stepPackets: number; open: number; repairs: number; heldReads: number; historyReads: number; packets: number; deltaBytes: number; prefixBytes: number }
const stats = async (): Promise<Stats> => (await fetch('/stats')).json()
const action = (action: string) => fetch('/action', { method: 'POST', body: JSON.stringify({ action }) })
const report = (value: unknown) => fetch('/report', { method: 'POST', body: JSON.stringify(value) })
const body = () => document.querySelector('output')?.textContent
window.addEventListener('error', event => { void report({ error: event.message }) })
window.addEventListener('unhandledrejection', event => { void report({ error: String(event.reason) }) })

async function run() {
  mount('thread-a')
  await waitFor(() => visible?.stream?.length === 0, 'initial snapshot')
  const beforeSteps = timelineNotifications
  await action('steps')
  await waitFor(() => timeline?.steps[0]?.lastEventSequence === 10002 && timeline.steps[0].state === 'complete', 'coalesced step preview')
  const stepNotifications = timelineNotifications - beforeSteps
  const stepPackets = (await stats()).stepPackets
  if (stepPackets !== 3 || stepNotifications > 3) throw new Error(`Step burst not coalesced: ${stepPackets} packets, ${stepNotifications} notifications`)
  const before = { renders, updates }
  await action('burst')
  await waitFor(() => visible?.stream?.length === 60000 && (body()?.length ?? 0) <= 20000, 'long stream tail')
  const tail = visible!.stream!, burstRenders = renders - before.renders, burstCacheUpdates = updates - before.updates
  if (tail.offset <= 0 || body() !== ('段😀'.repeat(16) + '汉字').repeat(1200).slice(tail.offset)) throw new Error('Long preview is not the exact latest tail.')
  if (burstCacheUpdates >= 300) throw new Error(`Unbatched stream: ${burstCacheUpdates} cache updates for 1200 packets.`)
  const initialRepairs = (await stats()).repairs
  await action('gap')
  await waitFor(() => visible?.stream?.length === 60200, 'HTTP gap recovery')
  const repairs = (await stats()).repairs - initialRepairs
  if (repairs < 1 || repairs > 3) throw new Error(`Unexpected gap recovery reads: ${repairs}`)
  await action('retry')
  await waitFor(() => visible?.generation?.attempt === 2 && body() === 'new reply', 'attempt fencing')
  await waitFor(() => timeline?.attempt === 2 && timeline.steps.length === 1 && timeline.steps[0]?.stepId === 'new-step', 'step attempt fencing')
  await action('hold-refresh')
  await waitFor(async () => (await stats()).heldReads === 1, 'reconnect starts authoritative refresh')
  await action('finish')
  await waitFor(() => visible?.status === 'sent' && body()?.length === 60000, 'complete long document')
  await action('release'); await pause(200)
  if (visible?.status !== 'sent' || visible.stream || body()?.length !== 60000) throw new Error('Delayed history overwrote final output.')
  if (timeline?.steps.some(step => step.stepId.startsWith('late-')) || useAgentRunTimelineStore.getState().activeTimelineByThread['thread-a']) throw new Error('Late step revived a completed run.')
  mount('thread-b')
  await waitFor(() => visible?.threadId === 'thread-b' && body() === 'second thread', 'thread switch')
  root.unmount(); await pause(1100)
  const finalStats = await stats()
  if (finalStats.open !== 0) throw new Error('Unmount leaked a connection.')
  await report({ passed: true, browser: navigator.userAgent, rawStepPreviews: 10000, stepPackets, stepNotifications, stepAttemptFencing: true, lateStepCannotReactivate: true, burstPackets: 1200, streamLengthUtf16: 60000,
    tailOffsetUtf16: tail.offset, tailLengthUtf16: tail.length - tail.offset, burstRenders, burstCacheUpdates,
    gapRecoveryReads: repairs, retryFencing: true, delayedHistoryCannotReviveStream: true, finalDocumentChars: 60000,
    switchedWithoutOldEvents: true, openAfterUnmount: finalStats.open, deltaBytes: finalStats.deltaBytes,
    simulatedOldCappedPrefixBytes: finalStats.prefixBytes, serializedBytesNote: 'Sum of UTF-8 JSON event bodies; excludes transport headers/compression. Old 20000-character prefix protocol simulated over the same packets.' })
}
void run().catch(error => report({ error: String(error) }))
