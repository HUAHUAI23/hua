import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ScriptStepRun } from '@mina/contracts/modules/screenwriting'
import { I18nProvider } from '../../app/i18n-provider'
import { AuthProvider } from '../../features/auth/components/auth-provider'
import { AgentRunTimeline } from '../../features/workflow-canvas/agent-chat/components/AgentRunTimeline'
import { ScriptWorkProcess } from '../../features/screenwriting/components/ScriptWorkProcess'
import { PromptPackageEditor } from '../../features/agent-settings/components/prompt-packages/PromptPackageEditor'
import { CreatePromptPackageDialog } from '../../features/agent-settings/components/prompt-packages/CreatePromptPackageDialog'
import { PromptPackagesSection } from '../../features/agent-settings/components/PromptPackagesSection'
import '@mina/ui/globals.css'
import '../../app/styles.css'

const query = new URLSearchParams(location.search)
const visible = query.get('details') === 'full'
const now = '2026-09-08T12:00:00.000Z'
const step: ScriptStepRun = {
  detailsVisible: visible, id: 'script_step', accountId: 'account', stageRunId: 'stage', stage: 1, step: 1,
  cursorFrom: 0, cursorTo: 0, attempt: 0, status: 'succeeded', startedAt: now, finishedAt: now,
  moduleKeys: [], moduleFingerprints: {}, violations: [],
}
// An older turn from the polled step list: its routing verdicts were left out and are read when it is expanded.
const olderStep: ScriptStepRun = {
  ...step, id: 'script_step_older', detailsVisible: true, promptSource: 'user', routingOmitted: true,
  moduleKeys: ['M01', 'M07'], moduleNames: { M01: '梗概结构', M07: '主角塑造' },
}
const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
function Harness() {
  const [open, setOpen] = useState(false)
  const [created, setCreated] = useState('')
  return <main className="mx-auto grid max-w-5xl gap-8 p-6">
    <div data-testid="canvas-process"><AgentRunTimeline timeline={{ threadId: 'thread', messageId: 'message', runId: 'run', updatedAt: Date.parse(now),
      steps: [{ data: { detailsVisible: visible, ...(visible ? { internalValue: 'DETAIL SECRET' } : {}) }, kind: 'llm', stepId: 'chain.generate',
        sequence: 1, lastEventSequence: 1, startedAt: Date.parse(now), finishedAt: Date.parse(now), state: 'complete' }] }} /></div>
    <div data-testid="script-process"><ScriptWorkProcess scriptId="script" run={step} stepRuns={[step]} running={false} events={[{
      id: 'event', scriptId: 'script', sequence: 1, type: 'step.started', createdAt: now,
      payload: { stepRunId: step.id, stepTitle: '创作梗概', detailsVisible: visible, ...(visible ? { internalValue: 'DETAIL SECRET' } : {}) },
    }]} /></div>
    {query.get('routing') === 'omitted' ? <div data-testid="older-process"><ScriptWorkProcess scriptId="script" run={olderStep} stepRuns={[olderStep]} running={false} events={[]} /></div> : null}
    {query.get('packages') === '1' ? <PromptPackagesSection /> : null}
    {query.get('editor') === 'edit' ? <PromptPackageEditor activePackage={{ id: 'mine', accountId: 'account', name: '短剧口吻', description: '更口语的分镜与台词', isActive: true, isSystem: false, moduleCount: 2, createdAt: now, updatedAt: now }} onBack={() => {}} /> : null}
    {query.get('editor') === '1' ? <PromptPackageEditor activePackage={{ id: 'package', accountId: 'account', name: 'System', description: '', isActive: true, isSystem: true, moduleCount: 1, createdAt: now, updatedAt: now }} onBack={() => {}} /> : null}
    <button onClick={() => setOpen(true)}>打开新建</button>
    <output data-testid="created">{created}</output>
    <CreatePromptPackageDialog open={open} onOpenChange={setOpen} onCreated={() => {}} onCreate={async input => { setCreated(JSON.stringify(input)); return { id: 'new' } }} />
  </main>
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><I18nProvider><AuthProvider><Harness /></AuthProvider></I18nProvider></QueryClientProvider>)
