import { useRef, useState } from 'react'
import { screenwritingKeys } from '../../features/screenwriting/api/keys'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ScriptDocumentSchema } from '@mina/contracts/modules/screenwriting'
import type { ScriptEditorHandle, ScriptSelectionContext } from '@mina/editor'
import { ScriptEditor } from '../../components/ScriptEditor'
import { I18nProvider, useMessages } from '../../app/i18n-provider'
import { editorLabels } from '../../lib/editor-labels'
import { DocumentPanel } from '../../features/screenwriting/components/DocumentPanel'
import { DocumentPanel as StudioDocumentPanel } from '../../features/series-studio/components/script/DocumentPanel'
import { StageActionBar } from '../../features/screenwriting/components/StageActionBar'
import { ScriptIntegrityPanel } from '../../features/screenwriting/components/ScriptIntegrityPanel'
import { ScriptCheckpointPanel } from '../../features/screenwriting/components/ScriptCheckpointPanel'
import { useScriptChecks } from '../../features/screenwriting/hooks/use-screenwriting'
import { canEditStageDocument } from '../../features/screenwriting/domain/document-editability'
import { StageSplit } from '../../features/series-studio/components/StageSplit'
import { useScriptLiveTextStore } from '../../features/screenwriting/store/live-text'
import { CheckpointHarness } from './CheckpointHarness'
import { RuntimeHarness } from './RuntimeHarness'
import '@mina/ui/globals.css'
import '../../app/styles.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
const params = new URLSearchParams(location.search)
// Browser tests feed the text a model would be writing straight into the store the socket fills.
;(window as unknown as { scriptLiveText?: unknown }).scriptLiveText = useScriptLiveTextStore
const source = params.get('content') ?? '## 第一节 [sec_first]\n\n甲乙丙丁\n\n## 第二节 [sec_second]\n\n第二节正文'
const now = '2026-09-06T00:00:00.000Z'
const initialDocument = ScriptDocumentSchema.parse({ id: 'doc-editor', accountId: 'account', scriptId: 'script-editor', title: '正文',
  docType: 'episode_screenplay', content: source, version: 1, actorType: 'human', changeKind: 'created', createdAt: now, updatedAt: now })
const noop = () => {}
function Toolbar({ onAction }: { onAction(action: string): void }) {
  const checks = useScriptChecks('script-editor', 1, true)
  const run = checks.query.data?.stageRun
  return <StageActionBar attempt={0} busy={false} canExport={false} canHandoff={false} canConfirm={false}
    canRetry={run?.pauseReason === 'runtime_error' && !run.pendingStepRunId} confirmTarget="next_step"
    currentStepTitle="创意检测与受众定位" nextStepTitle="原型定型与驱动匹配" documentOpen episodeCount="10"
    errorText="模型已连接，但本步骤执行失败。请查看具体错误后重试。" hasBlockingViolations={false}
    onConfirm={() => onAction('confirm')} onRun={() => onAction('run')} onRetry={() => onAction('retry')} onHandoff={noop} onEpisodeCount={noop} onExport={noop} onGate={noop} onReopen={noop}
    running={false} status={run?.status ?? 'awaiting_checkpoint'} step={1} totalSteps={5} stageTitle="Synopsis"
    tools={<><ScriptIntegrityPanel locale="en" checks={checks} busy={false} onLocate={noop} />
      <ScriptCheckpointPanel scriptId="script-editor" stage={1} run={run} busy={false} onOpenChange={noop} onNotice={onAction} />
      </>} />
}
function Harness() {
  const m = useMessages()
  const ref = useRef<ScriptEditorHandle>(null)
  const [content, setContent] = useState(source)
  const [readOnly, setReadOnly] = useState(params.has('readonly'))
  const [working, setWorking] = useState(params.has('working'))
  const [expanded, setExpanded] = useState(false)
  const [request, setRequest] = useState<ScriptSelectionContext>()
  const [selection, setSelection] = useState<ScriptSelectionContext>()
  const [submitted, setSubmitted] = useState<unknown>()
  const mode = params.get('mode')
  const [document, setDocument] = useState(initialDocument)
  if (params.has('checkpoint')) return <CheckpointHarness document={initialDocument} showSession={params.has('violations')} />
  if (params.has('runtime')) return <RuntimeHarness document={initialDocument} />
  const editorContent = mode === 'writing' ? <DocumentPanel interactionLocked={working} allowDocumentEdit={!readOnly && canEditStageDocument({ status: 'running', working, transitioning: false })} document={document} episodes={[]}
    expanded={expanded} onClose={noop} onOpenReview={noop} onToggleExpanded={() => setExpanded(current => !current)} />
  : mode === 'studio' ? <StudioDocumentPanel document={{ ...document, docType: 'episode_script' }} heading="Studio document" readOnly={readOnly}
    selectionProjectId="project-editor" showOutline
    onSave={async (next, version) => { setSubmitted({ content: next, version }); setDocument((current) => ({ ...current, content: next, version: version + 1 })); return { version: version + 1 } }}
    onSubmitSelectionInstruction={async (instruction, range, threadId) => {
      setSubmitted({ instruction, range, threadId })
      if (params.has('applySelection')) setDocument(current => ({ ...current,
        content: current.content.slice(0, range.start) + instruction + current.content.slice(range.end), version: current.version + 1 }))
    }} />
  : <ScriptEditor ariaLabel="Editor" content={content} labels={editorLabels(m)} onChange={setContent}
    onRequestAssistant={setRequest} onSelectionChange={(next) => setSelection(next)}
    placeholder="Write, or / to insert" readOnly={readOnly} ref={ref} />
  return <main className="flex h-screen flex-col p-4">
    <div className="flex gap-4">
      <button onClick={() => setContent('## 外部版本 [sec_remote]\n\n远端正文')}>Remote</button>
      <button onClick={() => setReadOnly((current) => !current)}>Readonly</button>
      <button onClick={() => setWorking((current) => !current)}>Toggle generation</button>
      <button onClick={() => ref.current?.scrollToOffset(content.indexOf('[sec_second]'))}>Second section</button>
    </div>
    <div data-testid="viewport" className="min-h-0 flex-1 overflow-y-auto">
      {params.has('split') ? <StageSplit id="editor-harness" aside={editorContent}><p>Session</p></StageSplit> : editorContent}
    </div>
    {params.has('toolbar') ? <Toolbar onAction={setSubmitted} /> : null}
    {request && <textarea aria-label="Ask about selection" />}
    <output data-testid="source" className="hidden">{content}</output>
    <output data-testid="selection" className="hidden">{JSON.stringify(selection)}</output>
    <output data-testid="request" className="hidden">{JSON.stringify(request)}</output>
    <output data-testid="submitted" className="hidden">{JSON.stringify(submitted)}</output>
  </main>
}
// The review dialog reads the listed document's body by version; this fixture has already been read once.
client.setQueryData(screenwritingKeys.documentBody(initialDocument.id, initialDocument.version), { item: initialDocument })
createRoot(window.document.getElementById('root')!).render(<QueryClientProvider client={client}><I18nProvider><Harness /></I18nProvider></QueryClientProvider>)
