import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ScriptDocumentSchema, ScriptStageRunSchema, ScriptSessionMessageSchema, ScriptStepRunSchema, ScriptRunEventSchema } from '@mina/contracts/modules/screenwriting'
import { I18nProvider } from '../../app/i18n-provider'
import { ScriptReviewDialog, type ScriptReviewTarget } from '../../features/screenwriting/components/ScriptReviewDialog'
import { SessionPanel } from '../../features/screenwriting/components/SessionPanel'
import '@mina/ui/globals.css'
import '../../app/styles.css'
import { screenwritingKeys } from '../../features/screenwriting/api/keys'
import { summarizeScriptDocument } from '../../features/screenwriting/domain/script-refresh'

const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
const now = '2026-09-05T00:00:00.000Z'
const document = ScriptDocumentSchema.parse({ id: 'doc', accountId: 'account', scriptId: 'script-review-test', title: new URLSearchParams(window.location.search).has('step-result') ? '创意诊断与受众共鸣' : '正文', docType: new URLSearchParams(window.location.search).has('step-result') ? 'step_result' : 'episode_screenplay', content: '她推开门。', version: 1, actorType: 'human', changeKind: 'created', createdAt: now, updatedAt: now })
const run = ScriptStageRunSchema.parse({ id: 'stage', accountId: 'account', scriptId: document.scriptId, stage: 4, step: 4, status: 'awaiting_checkpoint', pendingStepRunId: 'step', attempt: 0, stateRevision: 2, updatedAt: now })
function Harness() {
  const [target, setTarget] = useState<ScriptReviewTarget | undefined>(() => new URLSearchParams(window.location.search).has('history') ? { documentId: document.id } : undefined)
  const [sent, setSent] = useState('')
  const [sentAttachments, setSentAttachments] = useState('')
  const [pendingRevision, setPendingRevision] = useState(false)
  const [revisionStarted, setRevisionStarted] = useState(false)
  const delayedSend = new URLSearchParams(window.location.search).has('delayed-send')
  const chat = new URLSearchParams(window.location.search).has('chat')
  const opening = new URLSearchParams(window.location.search).has('opening')
  const [running, setRunning] = useState(new URLSearchParams(window.location.search).has('running'))
  const messages = [ScriptSessionMessageSchema.parse({ id: 'message', sessionId: 'session', accountId: 'account', sequence: 1, kind: 'proposal', role: 'agent', stepRunId: 'step', body: { type: 'proposal', stepRunId: 'step', proposalIds: ['proposal'], artifacts: [{ documentId: 'doc', docType: document.docType, proposalId: 'proposal', episodeNumber: 1, sectionIds: ['sec_body'] }] }, createdAt: now })]
  const legacy = new URLSearchParams(window.location.search).has('legacy')
  if (chat) messages.unshift(ScriptSessionMessageSchema.parse({ id: 'user-message', sessionId: 'session', accountId: 'account', sequence: 1, kind: 'user_note', role: 'user', body: { type: 'text', text: 'Original request', inputScope: { stage: 4, step: 4, cursorFrom: 1, cursorTo: 1, checkpointId: 'input-checkpoint' } }, createdAt: now }))
  messages.push(ScriptSessionMessageSchema.parse({ id: 'reply', sessionId: 'session', accountId: 'account', sequence: 2, kind: 'step_report', role: 'agent', stepRunId: 'step', body: { type: 'step_report', title: '隐藏的技术步骤名称', status: 'succeeded', moduleKeys: ['M01'], sections: legacy ? [] : [{ id: 'assistant_reply', title: '回复', content: '这次保留了她开门的动作，把冲突落在**门外的声音**上。\n\n- 她先停下来辨认声音，再开门，让动作有了动机。\n- 你可以再决定她是否认出了来人。' }] }, createdAt: now }))
  if (chat) messages.forEach((message, index) => { message.sequence = index + 1 })
  const step = ScriptStepRunSchema.parse({ detailsVisible: true, id: 'step', accountId: 'account', stageRunId: 'stage', stage: 4, step: 4, cursorFrom: 1, cursorTo: 1, attempt: 0, status: running ? 'running' : 'succeeded', moduleKeys: ['M01'], moduleFingerprints: {}, violations: [], startedAt: now, ...(!running ? { finishedAt: now } : {}) })
  const events = [ScriptRunEventSchema.parse({ id: 'event-1', scriptId: document.scriptId, sequence: 1, type: 'step.started', payload: { stepRunId: 'step', stepTitle: '动作与对白', moduleKeys: ['M01'], readSections: [], outputs: [] }, createdAt: now }),
    ScriptRunEventSchema.parse({ id: 'event-2', scriptId: document.scriptId, sequence: 2, type: 'step.delta', payload: { stepRunId: 'step', phase: 'target_started', episodeNumber: 1 }, createdAt: now })]
  const revisionStep = { ...step, id: 'revision-step', status: pendingRevision ? 'running' as const : 'succeeded' as const }
  if (revisionStarted) {
    messages.push(ScriptSessionMessageSchema.parse({ id: 'revision-user', sessionId: 'session', accountId: 'account', sequence: 10, kind: 'user_note', role: 'user', body: { type: 'text', text: sent }, createdAt: now }))
    events.push(ScriptRunEventSchema.parse({ id: 'revision-event', scriptId: document.scriptId, sequence: 10, type: 'step.started', payload: { stepRunId: 'revision-step', stepTitle: '动作与对白', moduleKeys: ['M01'], readSections: [], outputs: [] }, createdAt: now }))
    if (!pendingRevision) messages.push(ScriptSessionMessageSchema.parse({ id: 'revision-reply', sessionId: 'session', accountId: 'account', sequence: 11, kind: 'step_report', role: 'agent', stepRunId: 'revision-step', body: { type: 'step_report', title: '修改完成', status: 'succeeded', moduleKeys: [], sections: [{ id: 'assistant_reply', title: '回复', content: '本轮修改已完成。' }] }, createdAt: now }))
  }
  if (opening) return <main className="h-dvh"><SessionPanel scriptId={document.scriptId} documents={[]} episodes={[]}
    messages={[ScriptSessionMessageSchema.parse({ id: 'opening', sessionId: 'session', accountId: 'account', sequence: 1, kind: 'system', role: 'system', body: { type: 'system', code: 'SCRIPT_STAGE_OPENING', text: '这一阶段帮助你把故事想法整理成可继续推进的梗概。\n\n你可以在下方输入想法并发送，也可以点击“运行”开始。' }, createdAt: now })]}
    events={[]} stepRuns={[]} running={false} status="running" stageRun={{ ...run, status: 'running', pendingStepRunId: undefined }} onOpenArtifact={() => {}}
    onSend={note => { setSent(note); return true }} /><output className="sr-only" data-testid="revision">{sent}</output></main>
  return <main className="h-dvh">{pendingRevision && !revisionStarted ? <button className="fixed right-2 top-2 z-50 bg-background" data-testid="start-revision" onClick={() => setRevisionStarted(true)}>Persist new run</button> : null}{running ? <button className="fixed right-2 top-2 z-50 bg-background" data-testid="finish-step" onClick={() => setRunning(false)}>Complete fixture step</button> : null}<SessionPanel scriptId={document.scriptId} documents={[summarizeScriptDocument(document)]} episodes={[]} messages={running ? [] : messages} events={events} stepRuns={revisionStarted ? [step, revisionStep] : [step]} activeStepRun={revisionStarted ? revisionStep : step} running={running || pendingRevision} onOpenArtifact={artifact => setTarget({ documentId: artifact.documentId, proposalId: artifact.proposalId })} onSend={async (note, attachments, edited) => {
    setSent(note); setSentAttachments(JSON.stringify({ attachments, editedMessageId: edited?.id }));
    if (delayedSend) {
      setPendingRevision(true)
      try { const response = await fetch('/api/test/revision', { method: 'POST' }); return response.ok }
      finally { setPendingRevision(false) }
    }
    return !new URLSearchParams(window.location.search).has('send-fails')
  }} status="awaiting_checkpoint" stageRun={run} /><ScriptReviewDialog document={summarizeScriptDocument(document)} episodes={[]} target={target} onOpenChange={open => { if (!open) setTarget(undefined) }} /><output className="sr-only" data-testid="revision">{sent}</output><output className="sr-only" data-testid="sent-attachments">{sentAttachments}</output></main>
}
// The review dialog reads the listed document's body by version; this fixture has already been read once.
client.setQueryData(screenwritingKeys.documentBody(document.id, document.version), { item: document })
createRoot(window.document.getElementById('root')!).render(<QueryClientProvider client={client}><I18nProvider><Harness /></I18nProvider></QueryClientProvider>)
