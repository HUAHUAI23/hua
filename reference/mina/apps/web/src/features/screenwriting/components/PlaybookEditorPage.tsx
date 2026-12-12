import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { AlertCircle, ArrowLeft, Library, Loader2, Plus, Puzzle, Search, Trash2, Undo2 } from 'lucide-react'
import type { PlaybookStage, ScriptPlaybookModule, ScriptPlaybookModuleSummary } from '@mina/contracts/modules/screenwriting'
import { normalizeScriptStage, scriptStepIdentity } from '@mina/contracts/modules/screenwriting'
import {
AlertDialog,
AlertDialogAction,
AlertDialogCancel,
AlertDialogContent,
AlertDialogDescription,
AlertDialogFooter,
AlertDialogHeader,
AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { bindMessages } from '../../../lib/i18n-messages'
import { useI18n,useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { screenwritingKeys } from '../api/keys'
import { screenwritingClient } from '../api/screenwriting.client'
import { matchesModule, moduleUses, setStepModuleParticipation, usedModuleKeys } from '../domain/module-library'
import { usePlaybookAutosave, type PlaybookSaveState } from '../hooks/use-playbook-autosave'
import { usePlaybooks } from '../hooks/use-screenwriting'
import { fieldLabelClassName, MethodDialog, sectionTitleClassName } from './method-editor-ui'
import { SegmentedChoice } from './SegmentedChoice'
import { SimpleMarkdownEditor } from './SimpleMarkdownEditor'
import { WorkflowEditor } from './WorkflowEditor'
import { StepSequenceEditor } from './StepSequenceEditor'

export { setStepModuleParticipation }

type EditorView = { type: 'stage' } | { key: string; type: 'module' } | { type: 'library' }

// The method editor is a workbench, not a form: a quiet rail on the left, one
// scrolling column of hairline-separated sections in the middle, and the save
// status in a bar at the foot — the same shape the script and production
// workbenches use, so moving between them costs nothing. Nothing on a page
// explains itself in prose; names, values and states carry it.
const shellClassName = 'flex h-dvh w-full min-w-0 bg-background text-foreground max-sm:flex-col'
const railClassName = 'flex w-60 min-h-0 flex-none flex-col border-r border-border bg-sidebar max-sm:max-h-48 max-sm:w-full max-sm:border-r-0 max-sm:border-b'
const railCaptionClassName = 'px-2 pb-1 text-micro font-medium text-foreground-quaternary'
const columnClassName = 'mx-auto w-full max-w-3xl px-8 pb-16 pt-8 max-md:px-4 max-md:pt-5'
const sectionClassName = 'mt-10 grid gap-3'
const pageTitleClassName = 'text-xl font-semibold tracking-tight'
// Selection lifts the row to the hover tone instead of tinting it.
const railRowClassName = (active: boolean): string => cn(
  'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors disabled:pointer-events-none disabled:opacity-50',
  active ? 'bg-accent font-medium text-foreground' : 'text-foreground-secondary hover:bg-accent hover:text-foreground',
)
const stageIndexClassName = 'w-3.5 flex-none text-xs tabular-nums text-foreground-quaternary'

export function PlaybookEditorPage({ playbookId, initialStage = 1 }: { playbookId: string; initialStage?: number }) {
  const { messages: m } = useI18n()
  const navigate = useNavigate()
  const playbooks = usePlaybooks()
  const playbook = playbooks.data.find((item) => item.id === playbookId)
  const locale = playbook?.locale ?? 'zh-Hans'
  const readOnly = Boolean(playbook?.isSystem)
  const editor = usePlaybookAutosave(playbookId, readOnly)
  const [view, setView] = useState<EditorView>({ type: 'stage' })
  const [createForStep, setCreateForStep] = useState<number | 'library'>()
  const [importOpen, setImportOpen] = useState(false)
  const [deleteStepIndex, setDeleteStepIndex] = useState<number>()
  const [deleteModuleKey, setDeleteModuleKey] = useState<string>()
  const stages = editor.stages
  const stage = stages?.find(item => item.stage === initialStage)

  useEffect(() => {
    const first = stages?.[0]
    if (first && !stages.some(item => item.stage === initialStage)) void navigate({ params: { playbookId }, search: { stage: first.stage }, replace: true, to: '/script/methods/$playbookId' })
  }, [stages, initialStage, navigate, playbookId])
  useEffect(() => setView(current => current.type === 'stage' ? current : { type: 'stage' }), [initialStage])

  const selectedKey = view.type === 'module' ? view.key : undefined
  const moduleQuery = useQuery({
    enabled: Boolean(selectedKey),
    queryFn: () => screenwritingClient.playbooks.module(playbookId, locale, selectedKey ?? ''),
    queryKey: screenwritingKeys.module(playbookId, selectedKey ?? 'none'),
  })
  const { openModule } = editor
  useEffect(() => { openModule(moduleQuery.data?.item) }, [moduleQuery.data?.item, openModule])

  const setStage = useCallback((next: PlaybookStage, options?: { structural?: boolean }) => editor.updateStage(next, options), [editor])
  // Moving elsewhere saves first, so no edit is ever left behind or asked about.
  const go = (next: EditorView) => { void editor.flush(); setView(next) }
  const chooseStage = (number: number) => {
    void editor.flush()
    setView({ type: 'stage' })
    if (number !== initialStage) void navigate({ params: { playbookId }, search: { stage: number }, to: '/script/methods/$playbookId' })
  }
  const moduleName = (key: string) => editor.modules.find(item => item.key === key)?.name

  useUndoShortcut(!readOnly && editor.undoDepth > 0 ? editor.undo : undefined)

  const createModule = async (name: string, body: string) => {
    const value: ScriptPlaybookModule = {
      activateWhen: [], body: body.trim(), completeness: 'complete', isEnabled: true, key: createModuleKey(name), locale,
      name: name.trim(), params: {}, source: 'custom', stage: initialStage, version: 1,
    }
    const created = await editor.createModule(value)
    if (typeof createForStep === 'number' && stage) setStage(setStepModuleParticipation(stage, createForStep, created.key, 'always'), { structural: true })
    else go({ type: 'module', key: created.key })
    setCreateForStep(undefined)
  }
  const libraryOpen = view.type === 'library' || view.type === 'module'

  return <div className={shellClassName}>
    <aside className={railClassName}>
      <div className="flex h-12 flex-none items-center gap-1 border-b border-border px-2">
        <Button aria-label={m.script_playbook_library_title()} asChild className="text-muted-foreground" size="icon-sm" variant="ghost">
          <Link to="/script/methods"><ArrowLeft aria-hidden="true" /></Link>
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={playbook?.name}>{playbook?.name ?? m.script_playbook_edit()}</span>
      </div>
      <nav aria-label={m.script_playbook_stages()} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-4 max-sm:pb-2 max-sm:pt-2">
        <p className={railCaptionClassName}>{m.script_playbook_stages()}</p>
        <div className="flex flex-col gap-px max-sm:flex-row max-sm:overflow-x-auto">
          {(stages ?? []).map((definition, position) => {
            const active = view.type === 'stage' && definition.stage === initialStage
            const issues = editor.issues.filter(issue => issue.split(':')[1] === String(definition.stage)).length
            return <button aria-current={active ? 'page' : undefined} className={cn(railRowClassName(active), 'max-sm:w-auto max-sm:shrink-0')}
              key={definition.stage} onClick={() => chooseStage(definition.stage)} type="button">
              <span className={stageIndexClassName}>{position + 1}</span>
              <span className="min-w-0 flex-1 truncate">{definition.title}</span>
              {issues ? <AlertCircle aria-label={m.script_step_issue_count({ count: issues })} className="size-3.5 flex-none text-destructive" /> : null}
            </button>
          })}
          {playbook && !readOnly && stages ? <WorkflowEditor initialStage={initialStage} disabled={editor.state === 'saving'}
            onBeforeOpen={async () => { await editor.flush(); return editor.revision() }}
            playbook={{ ...playbook, revision: editor.workflow.data?.revision ?? playbook.revision }}
            triggerClassName={cn(railRowClassName(false), 'text-muted-foreground max-sm:w-auto max-sm:shrink-0')}
            stages={stages} onSaved={async selected => {
              // The stage to show may be new: load it before going there, or the page would fall back to the first stage.
              void playbooks.query.refetch()
              await editor.reload()
              if (selected !== undefined && selected !== initialStage) void navigate({ params: { playbookId }, search: { stage: selected }, to: '/script/methods/$playbookId' })
            }} /> : null}
        </div>
        <div className="mt-3 border-t border-border pt-3 max-sm:hidden">
          <button aria-current={libraryOpen ? 'page' : undefined} className={railRowClassName(libraryOpen)} onClick={() => go({ type: 'library' })} type="button">
            <Library aria-hidden="true" className="size-3.5 flex-none" />
            <span className="min-w-0 flex-1 truncate">{m.script_playbook_module_library()}</span>
            <span className="text-xs tabular-nums text-foreground-quaternary">{editor.modules.length}</span>
          </button>
        </div>
      </nav>
    </aside>

    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {readOnly && view.type === 'stage' ? <SystemStageView modules={editor.modules} stage={stage} /> : null}
        {!readOnly && view.type === 'stage' ? stage && stages ? <div className={columnClassName}>
          <h1 className={pageTitleClassName}>{stage.title}</h1>
          <StepSequenceEditor key={stage.stage} issues={editor.issues} modules={editor.modules} playbookId={playbookId} stage={stage} stages={stages}
            onBeforePreview={editor.flush} onChange={setStage} onDelete={setDeleteStepIndex} onImportModules={() => setImportOpen(true)}
            onMove={(index, delta) => setStage(movePlaybookStep(stage, index, delta), { structural: true })}
            onOpenModule={key => go({ type: 'module', key })} onCreateModule={index => setCreateForStep(index)} />
          <section className={sectionClassName} aria-labelledby="stage-instruction-title">
            <h2 className={sectionTitleClassName} id="stage-instruction-title">{m.script_playbook_stage_instruction()}</h2>
            <SimpleMarkdownEditor ariaLabel={m.script_playbook_stage_instruction()} className="h-72" fontSize={14}
              onChange={(value) => setStage({ ...stage, instruction: value })} value={stage.instruction} />
          </section>
          <section className={sectionClassName}>
            <Label className={sectionTitleClassName} htmlFor="stage-opening-message">{m.script_authoring_stage_opening_message()}</Label>
            <Textarea id="stage-opening-message" className="field-sizing-fixed min-h-24 resize-y leading-6" rows={4} maxLength={10000} value={stage.openingMessage ?? ''}
              placeholder={m.script_authoring_for_example_this_stage_helps_you_enter()} title={m.script_authoring_shown_when_the_stage_starts_with_its()}
              onChange={event => setStage({ ...stage, openingMessage: event.target.value })} />
          </section>
        </div> : <p className="p-8 text-sm text-muted-foreground">{m.script_workbench_loading()}</p> : null}
        {view.type === 'library' ? <ModuleLibraryView modules={editor.modules} readOnly={readOnly} stages={stages ?? []} onOpen={key => go({ type: 'module', key })}
          onCreate={() => setCreateForStep('library')} onImport={() => setImportOpen(true)} /> : null}
        {view.type === 'module' ? editor.module && editor.module.key === view.key ? <ModuleForm module={editor.module} readOnly={readOnly} stages={stages ?? []}
          onBack={() => go({ type: 'library' })} onChange={editor.updateModule} onDelete={() => setDeleteModuleKey(view.key)}
          onOpenStep={number => chooseStage(number)} /> : <p className="p-8 text-sm text-muted-foreground">{moduleQuery.isError ? m.script_playbook_module_empty() : m.script_workbench_loading()}</p> : null}
      </div>
      {!readOnly ? <footer className="flex h-10 flex-none items-center gap-2 border-t border-border px-4">
        <SaveStatus issues={editor.issues.length} state={editor.state} onRetry={() => void editor.flush()} />
        {editor.undoDepth ? <Button className="text-muted-foreground" size="xs" variant="ghost" onClick={editor.undo} title={m.script_playbook_undo_hint()}><Undo2 aria-hidden="true" />{m.script_playbook_undo()}</Button> : null}
      </footer> : null}
    </main>

    {createForStep !== undefined ? <CreateModuleDialog onClose={() => setCreateForStep(undefined)} onCreate={createModule} /> : null}
    {importOpen ? <ImportBuiltinDialog playbookId={playbookId} onClose={() => setImportOpen(false)} onImport={editor.importBuiltinModules} /> : null}

    <ConfirmDialog
      body={m.script_playbook_delete_step_confirm()}
      confirm={m.script_playbook_delete_step()}
      onConfirm={() => {
        if (stage && deleteStepIndex !== undefined) setStage(removePlaybookStep(stage, deleteStepIndex), { structural: true })
        setDeleteStepIndex(undefined)
      }}
      onOpenChange={(open) => { if (!open) setDeleteStepIndex(undefined) }}
      open={deleteStepIndex !== undefined}
      title={m.script_playbook_delete_step()}
    />
    <ConfirmDialog
      body={m.script_playbook_delete_module_confirm({ name: deleteModuleKey ? moduleName(deleteModuleKey) ?? '' : '' })}
      confirm={m.script_playbook_delete_module()}
      onConfirm={() => {
        const key = deleteModuleKey
        setDeleteModuleKey(undefined)
        if (key) void editor.deleteModule(key, locale).then(() => setView({ type: 'library' }))
      }}
      onOpenChange={(open) => { if (!open) setDeleteModuleKey(undefined) }}
      open={deleteModuleKey !== undefined}
      title={m.script_playbook_delete_module()}
    />
  </div>
}

/** Where the draft stands: saved, about to save, saving, or failed with a retry. */
function SaveStatus({ issues, onRetry, state }: { issues: number; onRetry(): void; state: PlaybookSaveState }) {
  const m = useMessages()
  const problem = state === 'failed' || state === 'conflict'
  return <p className="flex min-w-0 flex-1 items-center gap-2 truncate text-caption text-muted-foreground" role={problem ? 'alert' : 'status'}>
    {state === 'saving' ? <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" /> : null}
    <span className={cn('truncate', problem && 'text-destructive')}>
      {state === 'pending' ? m.script_playbook_save_pending() : state === 'saving' ? m.script_playbook_save_saving()
        : state === 'failed' ? m.script_playbook_save_failed() : state === 'conflict' ? m.script_playbook_save_conflict() : m.script_playbook_saved()}
    </span>
    {state === 'failed' ? <Button size="xs" variant="ghost" onClick={onRetry}>{m.script_playbook_save_retry()}</Button> : null}
    {issues ? <span className="inline-flex flex-none items-center gap-1 text-destructive"><AlertCircle aria-hidden="true" className="size-3.5" />{m.script_playbook_issues({ count: issues })}</span> : null}
  </p>
}

/** Cmd/Ctrl+Z undoes the last structural edit, unless the cursor is in a text field that undoes its own typing. */
function useUndoShortcut(undo: (() => void) | undefined) {
  const latest = useRef(undo)
  latest.current = undo
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'z' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"]')) return
      if (!latest.current) return
      event.preventDefault()
      latest.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

function ConfirmDialog({ body, confirm, onConfirm, onOpenChange, open, title }: {
  body: string
  confirm: string
  onConfirm(): void
  onOpenChange(open: boolean): void
  open: boolean
  title: string
}) {
  const m = useMessages()
  return <AlertDialog onOpenChange={onOpenChange} open={open}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{body}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{m.script_workbench_cancel()}</AlertDialogCancel>
        <AlertDialogAction onClick={onConfirm}>{confirm}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

/** The platform's method, read only: each step with its task and the modules it uses, by name. */
function SystemStageView({ modules, stage }: { modules: readonly ScriptPlaybookModuleSummary[]; stage: PlaybookStage | undefined }) {
  const m = useMessages()
  if (!stage) return <p className="p-8 text-sm text-muted-foreground">{m.script_workbench_loading()}</p>
  const nameOf = (key: string) => modules.find(module => module.key === key)?.name ?? key
  return <div className={columnClassName}>
    <p className="mb-3 text-xs text-muted-foreground">{m.prompt_package_system_read_only()}</p>
    <h1 className={pageTitleClassName}>{stage.title}</h1>
    {stage.openingMessage ? <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{stage.openingMessage}</p> : null}
    <pre className="mt-4 whitespace-pre-wrap font-sans text-sm leading-6">{stage.instruction}</pre>
    <ol className="mt-8 grid gap-2">{stage.steps.map(step => <li key={step.no} className="rounded-lg border border-border px-4 py-3">
      <h2 className="flex items-center gap-3 text-sm font-medium">
        <span className="flex size-6 flex-none items-center justify-center rounded-full bg-muted text-xs tabular-nums text-muted-foreground">{step.no}</span>{step.title}
      </h2>
      {step.instruction ? <pre className="mt-2 whitespace-pre-wrap pl-9 font-sans text-sm leading-6 text-foreground-secondary">{step.instruction}</pre> : null}
      {step.modules.length || step.mayActivate.length ? <p className="mt-2 pl-9 text-xs text-muted-foreground">{m.script_reply_methods({ names: [
        ...step.modules.map(nameOf), ...step.mayActivate.map(key => m.script_step_module_on_demand_named({ name: nameOf(key) })),
      ].join(m.script_list_separator()) })}</p> : null}
    </li>)}</ol>
  </div>
}

/** Every module of the method, with where it is used; modules are attached to steps in the step editor. */
function ModuleLibraryView({ modules, onCreate, onImport, onOpen, readOnly, stages }: {
  modules: readonly ScriptPlaybookModuleSummary[]
  onCreate(): void
  onImport(): void
  onOpen(key: string): void
  readOnly: boolean
  stages: readonly PlaybookStage[]
}) {
  const m = useMessages()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'used' | 'unused'>('all')
  const used = useMemo(() => usedModuleKeys(stages), [stages])
  const visible = modules.filter(module => matchesModule(module, query)
    && (filter === 'all' || (filter === 'used' ? used.has(module.key) : !used.has(module.key))))
  return <div className={columnClassName}>
    <header className="flex flex-wrap items-center gap-3">
      <h1 className={cn(pageTitleClassName, 'min-w-0 flex-1')}>{m.script_playbook_module_library()}</h1>
      {!readOnly ? <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={onImport}><Library aria-hidden="true" />{m.script_library_import()}</Button>
        <Button size="sm" variant="outline" onClick={onCreate}><Plus aria-hidden="true" />{m.script_playbook_add_module()}</Button>
      </div> : null}
    </header>
    <div className="mt-6 flex flex-wrap items-center gap-2">
      <div className="relative min-w-48 flex-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
        <Input aria-label={m.script_playbook_search_modules()} className="pl-8" placeholder={m.script_playbook_search_modules()} value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <SegmentedChoice<typeof filter> ariaLabel={m.script_library_filter()} value={filter} onChange={setFilter}
        options={[{ value: 'all', label: m.script_library_filter_all() }, { value: 'used', label: m.script_library_filter_used() }, { value: 'unused', label: m.script_library_filter_unused() }]} />
    </div>
    {visible.length ? <ul className="mt-3 divide-y divide-border-subtle overflow-hidden rounded-lg border border-border">
      {visible.map(module => {
        const uses = moduleUses(module.key, stages)
        const onDemandWithoutConditions = uses.some(use => use.participation === 'on_demand') && !module.activateWhen.some(condition => condition.trim())
        return <li key={module.key}>
          <button type="button" onClick={() => onOpen(module.key)} className="flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
            <Puzzle aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{module.name}</span>
              <span className={cn('block truncate text-xs leading-5', uses.length ? 'text-muted-foreground' : 'text-foreground-quaternary')}>
                {uses.length ? uses.map(use => m.script_module_use({ stage: use.stageTitle, step: use.step, participation: use.participation === 'always' ? m.script_step_module_always() : m.script_step_module_on_demand() })).join(m.script_list_separator()) : m.script_playbook_module_unused()}
              </span>
            </span>
            {onDemandWithoutConditions ? <AlertCircle aria-label={m.script_step_module_conditions_missing()} className="size-4 flex-none text-destructive" /> : null}
          </button>
        </li>
      })}
    </ul> : <p className="mt-3 rounded-lg border border-dashed border-border px-3 py-8 text-center text-sm text-muted-foreground">{modules.length ? m.script_playbook_no_module_matches() : m.script_library_empty()}</p>}
  </div>
}

/** One module: its name (edited as the page title), the instructions it sends, and the conditions that load it on demand. Where it is used is shown, not edited, here. */
function ModuleForm({ module, onBack, onChange, onDelete, onOpenStep, readOnly, stages }: {
  module: ScriptPlaybookModule
  onBack(): void
  onChange(value: ScriptPlaybookModule): void
  onDelete(): void
  onOpenStep(stage: number): void
  readOnly: boolean
  stages: readonly PlaybookStage[]
}) {
  const m = useMessages()
  const uses = moduleUses(module.key, stages)
  return <div className={columnClassName}>
    <Button className="-ml-2.5 mb-3 text-muted-foreground" onClick={onBack} size="sm" variant="ghost"><ArrowLeft aria-hidden="true" />{m.script_library_back()}</Button>
    <h1 className="sr-only">{module.name}</h1>
    <Input aria-label={m.script_playbook_module_name()} disabled={readOnly} maxLength={200} placeholder={m.script_playbook_module_name()}
      className="-ml-2.5 h-10 w-[calc(100%+0.625rem)] bg-transparent px-2.5 text-xl font-semibold tracking-tight disabled:opacity-100"
      onChange={(event) => onChange({ ...module, name: event.target.value })} value={module.name} />
    <section className="mt-6 grid gap-3" aria-labelledby="module-body-title">
      <h2 className={sectionTitleClassName} id="module-body-title" title={m.script_playbook_module_body_hint()}>{m.script_playbook_module_body()}</h2>
      {readOnly ? <pre className="whitespace-pre-wrap font-sans text-sm leading-6">{module.body}</pre>
        : <SimpleMarkdownEditor ariaLabel={m.script_playbook_module_body()} className="h-[32rem]" fontSize={14} onChange={(value) => onChange({ ...module, body: value })} value={module.body} />}
    </section>
    <section className={sectionClassName}>
      <Label className={sectionTitleClassName} htmlFor="module-conditions" title={m.script_authoring_used_by_ai_only_when_this_module()}>{m.script_playbook_activate_when()}</Label>
      <Textarea id="module-conditions" className="field-sizing-fixed min-h-28 resize-y leading-6" disabled={readOnly} placeholder={m.script_module_conditions_placeholder()}
        onChange={(event) => onChange({ ...module, activateWhen: event.target.value.split('\n') })} value={module.activateWhen.join('\n')} />
    </section>
    <section className={sectionClassName}>
      <h2 className={sectionTitleClassName}>{m.script_authoring_where_this_module_is_used()}</h2>
      {uses.length ? <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border">{uses.map(use => <li key={`${use.stage}:${use.step}`}>
        <button type="button" className="flex w-full min-w-0 items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none" onClick={() => onOpenStep(use.stage)}>
          <span className="min-w-0 flex-1 truncate">{m.script_module_use_step({ stage: use.stageTitle, step: use.step, title: use.stepTitle })}</span>
          <span className="flex-none text-xs text-muted-foreground">{use.participation === 'always' ? m.script_step_module_always() : m.script_step_module_on_demand()}</span>
        </button>
      </li>)}</ul> : <p className="text-sm text-foreground-quaternary">{m.script_playbook_module_unused()}</p>}
    </section>
    {!readOnly ? <div className="mt-10 flex flex-wrap items-center gap-3 border-t border-border-subtle pt-4">
      <Button className="-ml-2.5" disabled={uses.length > 0} onClick={onDelete} size="sm" variant="destructive" title={uses.length ? m.api_error_script_playbook_module_in_use() : undefined}>
        <Trash2 aria-hidden="true" />{m.script_playbook_delete_module()}
      </Button>
      {uses.length ? <span className="text-xs text-muted-foreground">{m.api_error_script_playbook_module_in_use()}</span> : null}
    </div> : null}
  </div>
}

function CreateModuleDialog({ onClose, onCreate }: { onClose(): void; onCreate(name: string, body: string): Promise<void> }) {
  const m = useMessages()
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const submit = () => {
    if (!name.trim() || pending) return
    setPending(true); setError('')
    void onCreate(name, body).catch(cause => setError(getErrorMessage(cause, m.script_authoring_save_failed()))).finally(() => setPending(false))
  }
  return <MethodDialog onOpenChange={(open) => { if (!open && !pending) onClose() }} title={m.script_playbook_add_module()}
    footer={<>
      <Button onClick={onClose} type="button" variant="ghost">{m.script_workbench_cancel()}</Button>
      <Button disabled={!name.trim() || pending} form="create-module-form" type="submit">{pending ? <Loader2 className="motion-safe:animate-spin" /> : null}{m.script_playbook_add_module()}</Button>
    </>}>
    <form id="create-module-form" className="grid gap-4" onSubmit={(event) => { event.preventDefault(); submit() }}>
      <div className="grid gap-1.5">
        <Label className={fieldLabelClassName} htmlFor="new-module-name">{m.script_playbook_module_name()}</Label>
        <Input id="new-module-name" autoFocus maxLength={200} onChange={(event) => setName(event.target.value)} value={name} />
      </div>
      <div className="grid gap-1.5">
        <Label className={fieldLabelClassName} htmlFor="new-module-body">{m.script_authoring_how_should_ai_write()}</Label>
        <Textarea id="new-module-body" className="field-sizing-fixed min-h-36 resize-y leading-6" rows={6} value={body} onChange={event => setBody(event.target.value)} placeholder={m.script_authoring_describe_the_method_examples_or_guidance_then()} />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </form>
  </MethodDialog>
}

/** Copies chosen built-in reference modules into the method; the copies belong to it from then on. */
function ImportBuiltinDialog({ onClose, onImport, playbookId }: { onClose(): void; onImport(keys: string[]): Promise<unknown>; playbookId: string }) {
  const m = useMessages()
  const catalogue = useQuery({ queryKey: screenwritingKeys.builtinModules(playbookId), queryFn: () => screenwritingClient.playbooks.builtinModules(playbookId) })
  const [selected, setSelected] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const items = (catalogue.data?.items ?? []).filter(module => matchesModule(module, query))
  return <MethodDialog onOpenChange={(open) => { if (!open && !pending) onClose() }} title={m.script_library_import()} className="sm:max-w-xl" bodyClassName="flex flex-col gap-3 p-0 pt-3"
    footer={<>
      {error ? <p role="alert" className="mr-auto min-w-0 truncate text-xs text-destructive">{error}</p> : null}
      <Button onClick={onClose} type="button" variant="ghost">{m.script_workbench_cancel()}</Button>
      <Button disabled={!selected.length || pending} onClick={() => {
        setPending(true); setError('')
        void onImport(selected).then(onClose, cause => setError(getErrorMessage(cause, m.script_authoring_save_failed()))).finally(() => setPending(false))
      }}>{pending ? <Loader2 className="motion-safe:animate-spin" /> : null}{selected.length ? m.script_library_import_count({ count: selected.length }) : m.script_library_import_submit()}</Button>
    </>}>
    <div className="relative mx-5 flex-none">
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
      <Input aria-label={m.script_playbook_search_modules()} className="pl-8" placeholder={m.script_playbook_search_modules()} value={query} onChange={event => setQuery(event.target.value)} />
    </div>
    <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-border-subtle px-2 py-1.5">
      {items.map(module => <li key={module.key}>
        <label className="flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-3 py-1.5 text-sm hover:bg-accent">
          <Checkbox checked={selected.includes(module.key)} onCheckedChange={value => setSelected(current => value === true ? [...current, module.key] : current.filter(key => key !== module.key))} />
          <span className="min-w-0 flex-1 truncate">{module.name}</span>
        </label>
      </li>)}
      {catalogue.isPending ? <li className="px-3 py-6 text-center text-sm text-muted-foreground">{m.script_workbench_loading()}</li>
        : !catalogue.data?.items.length ? <li className="px-3 py-6 text-center text-sm text-muted-foreground">{m.script_library_import_empty()}</li>
        : !items.length ? <li className="px-3 py-6 text-center text-sm text-muted-foreground">{m.script_playbook_no_module_matches()}</li> : null}
    </ul>
  </MethodDialog>
}

export function addPlaybookStep(stage: PlaybookStage, moduleKey?: string): PlaybookStage {
  const m = bindMessages(stage.locale)
  if (stage.steps.length >= 100) return stage
  const steps = stage.steps.map(step => ({ ...step, id: scriptStepIdentity(stage.stage, step) }))
  steps.splice(Math.max(0, steps.length - 1), 0, {
    id: `step_${crypto.randomUUID()}`, checkpoint: 'required', mayActivate: [], modules: moduleKey ? [moduleKey] : [], no: steps.length,
    title: m.script_authoring_new_step(), writes: [],
  })
  return normalizeScriptStage({ ...stage, steps: steps.map((step, index) => ({ ...step, no: index + 1 })) })
}

export function removePlaybookStep(stage: PlaybookStage, index: number): PlaybookStage {
  if (stage.steps.length <= 1 || index === stage.steps.length - 1) return stage
  return normalizeScriptStage({ ...stage, steps: stage.steps.map(step => ({ ...step, id: scriptStepIdentity(stage.stage, step) }))
    .filter((_step, stepIndex) => stepIndex !== index).map((step, stepIndex) => ({ ...step, no: stepIndex + 1 })) })
}

export function createModuleKey(name: string): string {
  const slug = name.toLowerCase().normalize('NFKD').replaceAll(/[^a-z0-9]+/g, '_').replaceAll(/^_+|_+$/g, '').slice(0, 40)
  return `X_${slug.length >= 2 ? slug : `module_${crypto.randomUUID().slice(0, 8)}`}`
}

export function movePlaybookStep(stage: PlaybookStage, index: number, delta: -1 | 1): PlaybookStage {
  const target = index + delta
  if (index < 0 || index >= stage.steps.length || target < 0 || target >= stage.steps.length - 1 || index === stage.steps.length - 1) return stage
  const steps = stage.steps.map(step => ({ ...step, id: scriptStepIdentity(stage.stage, step) }))
  ;[steps[index], steps[target]] = [steps[target]!, steps[index]!]
  return normalizeScriptStage({ ...stage, steps: steps.map((step, index) => ({ ...step, no: index + 1 })) })
}
