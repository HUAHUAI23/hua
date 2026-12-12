import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { I18nProvider } from '../../app/i18n-provider'
import { WorkflowEditor } from '../../features/screenwriting/components/WorkflowEditor'
import { ScriptCastPanel } from '../../features/screenwriting/components/ScriptCastPanel'
import { EpisodeScopePicker } from '../../features/screenwriting/components/EpisodeScopePicker'
import { buildEpisodeScope } from '../../features/screenwriting/domain/episode-scope'
import { ScriptDocumentSchema, ScriptPlaybookSchema, ScriptSchema, validateScriptContextSources, type PlaybookStage } from '@mina/contracts/modules/screenwriting'
import { StepContextEditor } from '../../features/screenwriting/components/StepContextEditor'
import { movePlaybookStep, removePlaybookStep } from '../../features/screenwriting/components/PlaybookEditorPage'
import { Button } from '@mina/ui/components/button'
import { playbookIssueLabel } from '../../features/screenwriting/domain/playbook-validation'
import { ScriptMaterialsPanel } from '../../features/screenwriting/components/ScriptMaterialsPanel'
import { screenwritingClient } from '../../features/screenwriting/api/screenwriting.client'
import '@mina/ui/globals.css'
import '../../app/styles.css'
import { summarizeScriptDocument } from '../../features/screenwriting/domain/script-refresh'
const locale = localStorage.getItem('mina.locale') === 'en' ? 'en' : 'zh-Hans'
const now = '2026-09-07T00:00:00.000Z'
const playbook = ScriptPlaybookSchema.parse({ id: 'playbook', accountId: 'account', locale, name: '自由方法', description: '', isDefault: false, revision: 1, createdAt: now, updatedAt: now })
const document = ScriptDocumentSchema.parse({ id: 'source', scriptId: 'script', accountId: 'account', title: '自由稿件', docType: 'episode_beatsheet', content: '她被叫作阿雨。没有人物标记。', version: 1, actorType: 'human', changeKind: 'manual', createdAt: now, updatedAt: now })
const script = ScriptSchema.parse({ id: 'script', accountId: 'account', title: '测试故事', locale, status: 'drafting', initialInput: '# 作者资料\n\n保留悲剧结局。', createdAt: now, updatedAt: now })
const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
/** 分集条：已采用、待审、需同步与正在写的一集并排，作者能对照着看懂进度语言。 */
function ScopeHarness({ batchSize, cursorFrom, label }: { batchSize: number; cursorFrom: number; label: string }) {
  const [viewed, setViewed] = useState(cursorFrom)
  const scope = buildEpisodeScope({ batchSize, cursorFrom, status: 'running', totalEpisodes: 40, review: new Set([4, 5]), stale: new Set([2]) })
  if (!scope) return null
  return <div className="flex items-center gap-2" data-testid={label}>
    <EpisodeScopePicker locale={locale} onSelectEpisode={setViewed} scope={scope} viewedEpisode={viewed}
      autoWrite={{ available: true, step: 1, totalSteps: 3, onStart: async () => {}, onStop: async () => {} }} />
    <span data-testid={`${label}-viewed`} className="text-xs text-muted-foreground">viewed={viewed}</span>
  </div>
}

function Harness() {
  const workflow = useQuery({ queryKey: ['workflow'], queryFn: () => screenwritingClient.playbooks.workflow(playbook.id) })
  if (new URLSearchParams(location.search).has('context')) return workflow.data ? <ContextHarness stages={workflow.data.stages} /> : null
  return <main className="mx-auto max-w-3xl p-4">
    <ScopeHarness batchSize={5} cursorFrom={6} label="scope-outline" />
    <ScopeHarness batchSize={1} cursorFrom={6} label="scope-script" />
    {workflow.data ? <WorkflowEditor playbook={playbook} stages={workflow.data.stages} onSaved={() => {}} /> : null}
    <ScriptMaterialsPanel script={script} documents={[summarizeScriptDocument(document)]} previousTypes={[]} busy={false} zh={locale === 'zh-Hans'} episodeUpstream />
    <ScriptCastPanel scriptId="script" documents={[summarizeScriptDocument(document)]} zh={locale === 'zh-Hans'} />
  </main>
}
function ContextHarness({ stages }: { stages: PlaybookStage[] }) {
  const [stage, setStage] = useState(stages[0]!)
  const [saved, setSaved] = useState(false)
  const step = stage.steps.find(item => item.id === 'step-four')!
  const issues = validateScriptContextSources([stage, ...stages.slice(1)])
  return <main className="mx-auto max-w-3xl space-y-4 p-4">
    <StepContextEditor stages={[stage, ...stages.slice(1)]} stage={stage} step={step} onChange={context => { setSaved(false); setStage({ ...stage, steps: stage.steps.map(item => item.id === step.id ? { ...item, context } : item) }) }} />
    <div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={() => setStage(movePlaybookStep(stage, 0, 1))}>Move first step down</Button><Button variant="ghost" onClick={() => setStage(removePlaybookStep(stage, stage.steps.findIndex(item => item.id === 'step-one')))}>Remove first source</Button>
      <Button disabled={issues.length > 0} onClick={() => { void screenwritingClient.playbooks.saveStage('playbook', stage).then(() => setSaved(true)) }}>Save context</Button></div>
    {issues.map(issue => <p key={issue} role="alert">{playbookIssueLabel(issue, locale)}</p>)}{saved ? <p role="status">Saved context</p> : null}
  </main>
}
createRoot(window.document.getElementById('root')!).render(<QueryClientProvider client={client}><I18nProvider><Harness /></I18nProvider></QueryClientProvider>)
