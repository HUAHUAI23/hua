/** Production status/cancel components against synthetic local requests; no paid model calls. */
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { ScriptRunEvent, ScriptStepRun } from '@mina/contracts/modules/screenwriting'
import { I18nProvider } from '../app/i18n-provider'
import { writeStoredLocale } from '../app/locale-storage'
import { AgentModelProgress } from '../features/workflow-canvas/agent-chat/components/AgentModelProgress'
import { chatKeys } from '../features/workflow-canvas/agent-chat/api/chat-keys'
import { ScriptWorkProcess } from '../features/screenwriting/components/ScriptWorkProcess'
import { screenwritingClient } from '../features/screenwriting/api/screenwriting.client'
import { screenwritingKeys } from '../features/screenwriting/api/keys'
import { ModelFailureDetails } from '../components/ai/ModelCallProgress'

writeStoredLocale('zh-Hans')
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const root = createRoot(document.getElementById('root')!)
const now = new Date().toISOString()
const initial: ChatMessage = { id: 'message', threadId: 'thread', accountId: 'account', createdAt: now, updatedAt: now,
  role: 'assistant', status: 'streaming', orderIndex: 1, parts: [] }
const base = { modelState: 'waiting', modelCallStartedAt: Date.now() - 120_000, modelObservedAt: Date.now(),
  modelTextCharacters: 0, modelReasoningEvents: 0, modelProgressEvents: 0, modelWaitLimitMs: 600_000, modelDeadlineAt: Date.now() + 600_000 }
let progress = base
const pauses = new Set<number>()
const nativeInterval = window.setInterval.bind(window), nativeClear = window.clearInterval.bind(window)
window.setInterval = ((...args: Parameters<typeof window.setInterval>) => { const id = nativeInterval(...args); pauses.add(id); return id }) as typeof window.setInterval
window.clearInterval = ((id: number) => { pauses.delete(id); nativeClear(id) }) as typeof window.clearInterval
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const waitFor = async (condition: () => boolean, label: string) => {
  for (let i = 0; i < 500; i++) { if (condition()) return; await pause(10) }
  throw new Error(`Browser timeout: ${label}; ${document.body.textContent}`)
}
const report = (value: unknown) => fetch('/report', { method: 'POST', body: JSON.stringify(value) })
window.addEventListener('error', event => { void report({ error: event.message }) })
window.addEventListener('unhandledrejection', event => { void report({ error: String(event.reason) }) })
function Chat() {
  const query = useQuery({ queryKey: chatKeys.messages('thread'), queryFn: async () => ({ items: [initial] }), enabled: false, initialData: { items: [initial] } })
  return <AgentModelProgress message={query.data.items[0]!} timeline={{ threadId: 'thread', runId: 'run', messageId: 'message', updatedAt: Date.now(), steps: [
    { stepId: 'generate', kind: 'llm', state: 'running', sequence: 1, lastEventSequence: 1, startedAt: base.modelCallStartedAt, data: progress },
  ] }} />
}
function Script() {
  const query = useQuery({ queryKey: screenwritingKeys.steps('script', 1), queryFn: () => screenwritingClient.stages.steps('script', 1) })
  const run = query.data?.items[0] as ScriptStepRun | undefined
  const events: ScriptRunEvent[] = [{ id: 'event', scriptId: 'script', sequence: 1, createdAt: now, type: 'step.delta',
    payload: { ...base, modelCallId: 'script-call', phase: 'model_progress', stepRunId: 'step' } }]
  return run ? <ScriptWorkProcess events={events} run={run} stepRuns={[run]} scriptId="script" running={run.status === 'running'} /> : null
}
const mount = (child: React.ReactNode) => root.render(<I18nProvider><QueryClientProvider client={client}>{child}</QueryClientProvider></I18nProvider>)
async function run() {
  mount(<Chat />)
  await waitFor(() => !!document.querySelector('[data-model-progress="waiting"]'), 'waiting')
  if (!document.body.textContent?.includes('无法确认模型是否仍在计算')) throw new Error('Silent upstream was shown as confirmed activity')
  progress = { ...base, modelState: 'reasoning', modelLastProgressAt: Date.now(), modelReasoningEvents: 5, modelProgressEvents: 5 } as typeof base
  mount(<Chat />); await waitFor(() => !!document.querySelector('[data-model-progress="reasoning"]'), 'reasoning')
  progress = { ...base, modelState: 'text', modelLastProgressAt: Date.now(), modelTextCharacters: 123, modelProgressEvents: 6 } as typeof base
  mount(<Chat />); await waitFor(() => !!document.querySelector('[data-model-progress="text"]'), 'text')
  if (!document.body.textContent?.includes('123')) throw new Error('Missing text progress')
  progress = { ...progress, modelLastProgressAt: Date.now() - 90_000, modelObservedAt: Date.now() } as typeof base
  mount(<Chat />); await waitFor(() => !!document.querySelector('[data-model-progress="stalled"]'), 'stalled')
  const cancel = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('取消本次任务'))!
  cancel.click(); await waitFor(() => !document.querySelector('[data-agent-model-progress]'), 'chat cancellation settles cache')
  await pause(100)
  if (document.querySelector('[data-agent-model-progress]')) throw new Error('Cancelled chat revived')
  mount(<Script />); await waitFor(() => !!document.querySelector('[data-script-model-progress] button'), 'script cancellation available')
  ;(document.querySelector('[data-script-model-progress] button') as HTMLButtonElement).click()
  await waitFor(() => !document.querySelector('[data-script-model-progress]'), 'script cancellation refreshes durable run')
  mount(<ModelFailureDetails data={{ phase: 'idle', failureSource: 'local_timeout', requestOutcome: 'unknown' }} />)
  await waitFor(() => document.body.textContent?.includes('未自动重新生成') === true, 'unknown result disclosure')
  root.unmount(); await pause(50)
  if (pauses.size) throw new Error(`Leaked progress timers: ${pauses.size}`)
  await report({ passed: true, waiting: true, reasoning: true, text: true, staleTransportCannotClaimActivity: true,
    chatCancelUpdatesCache: true, scriptCancelRefreshesRun: true, unknownOutcomeDisclosed: true, progressTimersAfterUnmount: pauses.size })
}
void run().catch(error => report({ error: String(error) }))
