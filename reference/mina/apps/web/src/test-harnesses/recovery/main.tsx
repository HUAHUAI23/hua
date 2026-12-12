import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '../../app/i18n-provider'
import { ScriptIntegrityPanel } from '../../features/screenwriting/components/ScriptIntegrityPanel'
import { ScriptCheckpointPanel } from '../../features/screenwriting/components/ScriptCheckpointPanel'
import { ScriptDocumentRecoveryDialog } from '../../features/screenwriting/components/ScriptDocumentRecoveryDialog'
import { ScriptStageReopenDialog } from '../../features/screenwriting/components/ScriptStageReopenDialog'
import { ScriptMessageReplayDialog } from '../../features/screenwriting/components/ScriptMessageReplayDialog'
import { ScriptSessionMessageSchema } from '@mina/contracts/modules/screenwriting'
import { ScriptReviewDialog } from '../../features/screenwriting/components/ScriptReviewDialog'
import { useScriptChecks, useScriptDocumentBody, useScriptDocuments, useScriptDocumentVersion, useScriptStageActions } from '../../features/screenwriting/hooks/use-screenwriting'
import { useScriptEvents } from '../../features/screenwriting/hooks/use-script-events'
import '@mina/ui/globals.css'
import '../../app/styles.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
function Harness() {
  const checks = useScriptChecks('script-recovery-test', 4, true), [open, setOpen] = useState(false)
  return <main className="p-4"><ScriptCheckpointPanel scriptId="script-recovery-test" stage={4} run={checks.query.data?.stageRun} busy={false} onOpenChange={setOpen} />
    <ScriptIntegrityPanel checks={checks} busy={false} locale="zh-Hans" onLocate={() => undefined} />
    <button data-testid="run-step" disabled={open}>Run step</button></main>
}
function SingleHarness() {
  const checks = useScriptChecks('script-recovery-test', 4, true), documents = useScriptDocuments('script-recovery-test'), version = useScriptDocumentVersion('document-one', 1)
  const [open, setOpen] = useState(false), [notice, setNotice] = useState('')
  const [reviewOpen, setReviewOpen] = useState(false)
  return <main className="p-4"><button onClick={() => setReviewOpen(true)}>Document history</button>
    <button data-testid="run-step" disabled={open}>Run step</button><p role="status">{notice}</p>
    <ScriptReviewDialog document={reviewOpen ? documents.data?.[0] : undefined} episodes={[]} target={reviewOpen ? { documentId: 'document-one' } : undefined} onOpenChange={setReviewOpen}
      onRecoverVersion={() => { setReviewOpen(false); setOpen(true) }} />
    {open && checks.query.data && documents.data?.[0] && version.data ? <ScriptDocumentRecoveryDialog document={documents.data[0]} version={version.data} run={checks.query.data.stageRun}
      steps={[{ no: 1, title: '规划' }, { no: 4, title: '正文' }, { no: 5, title: '精修' }]} onClose={() => setOpen(false)} onRestored={(run) => setNotice(`step ${run.step}`)} /> : null}
  </main>
}
function ReopenHarness() {
  const checks = useScriptChecks('script-recovery-test', 3, true), actions = useScriptStageActions('script-recovery-test', 3)
  const [open, setOpen] = useState(false), [notice, setNotice] = useState('')
  return <main className="p-4"><button onClick={() => setOpen(true)}>Reopen</button><p role="status">{notice}</p>
    {open && checks.query.data ? <ScriptStageReopenDialog scriptId="script-recovery-test" run={checks.query.data.stageRun}
      target={{ toStep: 1, episodeNumber: 7 }} execute={actions.reopen.mutateAsync} onClose={() => setOpen(false)}
      onReopened={(run, generation) => setNotice(`step ${run.step}; generate=${generation}`)} /> : null}
  </main>
}
function ResendHarness() {
  const checks = useScriptChecks('script-recovery-test', 4, true)
  const [open, setOpen] = useState(false), [notice, setNotice] = useState('')
  const message = ScriptSessionMessageSchema.parse({ id: 'old-message', sessionId: 'session', accountId: 'account-one', sequence: 1, kind: 'user_note', role: 'user', createdAt: '2026-09-05T00:00:00.000Z',
    body: { type: 'text', text: 'Original request', inputScope: { stage: 4, step: 4, cursorFrom: 1, cursorTo: 1, checkpointId: 'checkpoint-one' } } })
  if (new URLSearchParams(location.search).has('legacy') && message.body.type === 'text') delete message.body.inputScope
  return <main className="p-4"><button onClick={() => setOpen(true)}>Resend old message</button><p role="status">{notice}</p>
    {open && checks.query.data ? <ScriptMessageReplayDialog scriptId="script-recovery-test" run={checks.query.data.stageRun} message={message}
      onClose={() => setOpen(false)} onRestored={run => { setNotice(`resend from step ${run.step}`); setOpen(false) }} /> : null}
  </main>
}
function EventsHarness() {
  const events = useScriptEvents('script-recovery-test'), documents = useScriptDocuments('script-recovery-test')
  const body = useScriptDocumentBody(documents.data?.[0])
  return <main className="p-4"><section data-testid="current-manuscript">{body.data?.content}</section>
    <section data-testid="retained-process">{events.map(event => <p key={event.id}>{String(event.payload.stepTitle ?? '')}</p>)}</section>
    <output data-testid="progress-observations">{JSON.stringify(events.filter(event => event.payload.phase === 'model_progress').map(event => event.payload))}</output>
  </main>
}
function HistoryEventsHarness() {
  useScriptEvents('script-recovery-test')
  const documents = useScriptDocuments('script-recovery-test')
  const body = useScriptDocumentBody(documents.data?.[0])
  return <><section data-testid="current-manuscript">{body.data?.content}</section><Harness /></>
}
function DocumentEventsHarness() {
  useScriptEvents('script-recovery-test')
  return <SingleHarness />
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><I18nProvider>{new URLSearchParams(location.search).has('document-events') ? <DocumentEventsHarness /> : new URLSearchParams(location.search).has('history-events') ? <HistoryEventsHarness /> : new URLSearchParams(location.search).has('events') ? <EventsHarness /> : new URLSearchParams(location.search).has('resend') ? <ResendHarness /> : new URLSearchParams(location.search).has('reopen') ? <ReopenHarness /> : new URLSearchParams(location.search).has('single') ? <SingleHarness /> : <Harness />}</I18nProvider></QueryClientProvider>)
