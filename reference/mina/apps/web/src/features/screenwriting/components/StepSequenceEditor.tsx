import { useState } from 'react'
import { AlertCircle, ArrowDown, ArrowUp, ChevronDown, Eye, FilePlus2, Flag, Link2, PencilLine, Plus, Puzzle, Trash2 } from 'lucide-react'
import type { PlaybookStage, PlaybookStep, ScriptModelTier, ScriptPlaybookModuleSummary } from '@mina/contracts/modules/screenwriting'
import { scriptStepIdentity } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { SelectField } from '@mina/ui/components/select-field'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../app/i18n-provider'
import { referenceSummary } from '../domain/step-authoring'
import { setStepModuleParticipation, stepModules, type ModuleParticipation } from '../domain/module-library'
import { playbookIssueLabel, stepIssues } from '../domain/playbook-validation'
import { StepContextEditor } from './StepContextEditor'
import { StepCreationDialog, type StepCreationIntent } from './StepCreationDialog'
import { StepModuleList } from './StepModuleList'
import { StepCompletionChoice } from './StepCompletionChoice'
import { PromptPreviewDialog } from './PromptPreviewDialog'
import { fieldLabelClassName, sectionTitleClassName, wellSelectClassName } from './method-editor-ui'

type StageChange = (stage: PlaybookStage, options?: { structural?: boolean }) => void

/**
 * The steps of one stage. Each expanded step shows, in order, what the author
 * decides: its name and task, what it reads, which modules it runs with, how
 * it continues and which model writes it. Everything saves on its own. Adding
 * a step that builds on this one's result sits in one menu at the step's foot.
 */
export function StepSequenceEditor({ issues, modules, onChange, onCreateModule, onDelete, onImportModules, onMove, onOpenModule, onBeforePreview, playbookId, stage, stages }: {
  issues: readonly string[]
  modules: readonly ScriptPlaybookModuleSummary[]
  onChange: StageChange
  onCreateModule(stepIndex: number): void
  onDelete(index: number): void
  onImportModules(): void
  onMove(index: number, delta: -1 | 1): void
  onOpenModule(moduleKey: string): void
  /** Saves pending edits so the preview reads what is on screen. */
  onBeforePreview(): Promise<void>
  playbookId: string
  stage: PlaybookStage
  stages: readonly PlaybookStage[]
}) {
  const { messages: m, locale } = useI18n()
  const [expanded, setExpanded] = useState<string>()
  const [creating, setCreating] = useState<StepCreationIntent>()
  const [preview, setPreview] = useState<number>()
  const patch = (index: number, value: Partial<PlaybookStep>, structural = false) =>
    onChange({ ...stage, steps: stage.steps.map((step, position) => index === position ? { ...step, ...value } : step) }, { structural })
  const moduleName = (key: string) => modules.find(module => module.key === key)?.name
  const tiers: Array<{ value: ScriptModelTier; label: string }> = [
    { value: 'main', label: m.script_playbook_tier_main() },
    { value: 'fast', label: m.script_playbook_tier_fast() },
    { value: 'judge', label: m.script_playbook_tier_judge() },
  ]
  const full = stage.steps.length >= 100
  return <section className="mt-6" aria-label={m.script_playbook_orchestration()}>
    <div className="flex items-center justify-between gap-3">
      <h2 className={sectionTitleClassName}>{m.script_playbook_orchestration()}</h2>
      <Button className="shrink-0" disabled={full} size="sm" variant="outline" onClick={() => setCreating({ index: stage.steps.length - 1 })}><Plus />{m.script_playbook_add_step()}</Button>
    </div>
    <ol className="mt-3 grid gap-2">
      {stage.steps.map((step, index) => {
        const id = scriptStepIdentity(stage.stage, step), final = index === stage.steps.length - 1, open = expanded === id
        const ownIssues = stepIssues(issues, stage.stage, step.no)
        const rows = stepModules(step, modules)
        const onDemand = rows.filter(row => row.participation === 'on_demand').length
        const source = { kind: 'step_final' as const, stage: stage.stage, step: step.no, stepId: id }
        return <li key={id} className={cn('min-w-0 rounded-lg border bg-background transition-colors', ownIssues.length ? 'border-destructive/40' : open ? 'border-input' : 'border-border')} data-step-id={id}>
          <div className="flex min-w-0 items-center gap-1 p-1.5">
            <button id={`step-toggle-${id}`} type="button" aria-expanded={open} aria-controls={`step-editor-${id}`} className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)" onClick={() => setExpanded(open ? undefined : id)}>
              <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums', final ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground')}>
                {step.no}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">{step.title || m.script_authoring_untitled_step()}</span>
                  {final ? <span className="inline-flex flex-none items-center gap-1 text-xs text-muted-foreground"><Flag aria-hidden="true" className="size-3" />{m.script_authoring_stage_result()}</span> : null}
                  {ownIssues.length ? <span className="inline-flex flex-none items-center gap-1 text-xs text-destructive"><AlertCircle aria-hidden="true" className="size-3.5" />{m.script_step_issue_count({ count: ownIssues.length })}</span> : null}
                </span>
                <span className="mt-0.5 flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
                  <span className="flex min-w-0 items-center gap-1"><Link2 aria-hidden="true" className="size-3 shrink-0" /><span className="truncate">{referenceSummary(stages, stage, step, m)}</span></span>
                  <span className="flex flex-none items-center gap-1"><Puzzle aria-hidden="true" className="size-3 shrink-0" />{rows.length
                    ? onDemand ? m.script_step_module_count_on_demand({ count: rows.length, onDemand }) : m.script_step_module_count({ count: rows.length })
                    : m.script_step_module_count_none()}</span>
                </span>
              </span>
              <ChevronDown aria-hidden="true" className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
            </button>
            {!final ? <div className="flex shrink-0 items-center">
              <Button aria-label={m.script_authoring_move_step_up()} className="text-muted-foreground" disabled={index === 0} size="icon-sm" variant="ghost" onClick={() => onMove(index, -1)}><ArrowUp /></Button>
              <Button aria-label={m.script_authoring_move_step_down()} className="text-muted-foreground" disabled={index >= stage.steps.length - 2} size="icon-sm" variant="ghost" onClick={() => onMove(index, 1)}><ArrowDown /></Button>
            </div> : <div aria-hidden="true" className="w-14 shrink-0" />}
          </div>
          {open ? <div id={`step-editor-${id}`} className="grid min-w-0 gap-5 border-t border-border-subtle px-4 pb-3 pt-4">
            {ownIssues.length ? <ul role="alert" className="grid gap-1 rounded-md bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive">
              {ownIssues.map(issue => <li key={issue}>{playbookIssueLabel(issue, locale, moduleName)}</li>)}
            </ul> : null}
            <div className="grid gap-1.5">
              <Label className={fieldLabelClassName} htmlFor={`step-title-${id}`}>{final ? m.script_step_result_title() : m.script_playbook_step_title()}</Label>
              <Input id={`step-title-${id}`} maxLength={200} value={step.title} onChange={event => patch(index, { title: event.target.value })} />
            </div>
            <div className="grid gap-1.5">
              <Label className={fieldLabelClassName} htmlFor={`step-guidance-${id}`}>{m.script_authoring_step_guidance()}</Label>
              <Textarea id={`step-guidance-${id}`} className="field-sizing-fixed min-h-32 resize-y leading-6" maxLength={100000} rows={5} value={step.instruction ?? ''} onChange={event => patch(index, { instruction: event.target.value })} placeholder={m.script_authoring_describe_how_to_use_the_references_what()} />
            </div>
            <StepContextEditor stages={stages} stage={stage} step={step} onChange={context => patch(index, { context }, true)} />
            <StepModuleList modules={modules} step={step} onOpen={onOpenModule}
              onChange={(key, participation: ModuleParticipation | 'off') => onChange(setStepModuleParticipation(stage, index, key, participation), { structural: true })}
              onCreate={() => onCreateModule(index)} onImport={onImportModules} />
            <div className="grid items-start gap-4 sm:grid-cols-2">
              <StepCompletionChoice final={final} value={step.checkpoint} onChange={checkpoint => patch(index, { checkpoint }, true)} />
              <div className="grid content-start gap-1.5">
                <Label className={fieldLabelClassName} htmlFor={`step-tier-${id}`}>{m.script_step_model_tier()}</Label>
                <SelectField id={`step-tier-${id}`} className={wellSelectClassName} value={step.modelTier ?? 'main'} options={tiers.map(tier => ({ value: tier.value, label: tier.label }))}
                  onValueChange={value => { const { modelTier: _current, ...rest } = step; onChange({ ...stage, steps: stage.steps.map((item, position) => position === index ? (value === 'main' ? rest : { ...rest, modelTier: value as ScriptModelTier }) : item) }, { structural: true }) }} />
              </div>
            </div>
            <div className="-mx-2 flex min-w-0 items-center gap-1 border-t border-border-subtle pt-2">
              <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => { void onBeforePreview().then(() => setPreview(step.no)) }}><Eye />{m.script_step_preview_prompt()}</Button>
              {!final ? <>
                <span className="flex-1" />
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button disabled={full} size="sm" variant="ghost" className="text-muted-foreground"><Plus />{m.script_authoring_build_on_this_result()}<ChevronDown className="size-3.5" /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuItem onSelect={() => setCreating({ index: index + 1, template: 'rewrite', source })}><PencilLine />{m.script_authoring_rewrite()}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setCreating({ index: index + 1, template: 'continue', source })}><FilePlus2 />{m.script_authoring_continue()}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setCreating({ index: index + 1 })}><Plus />{m.script_authoring_another_step()}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button aria-label={m.script_playbook_delete_step()} className="text-muted-foreground hover:text-destructive" size="icon-sm" variant="ghost" onClick={() => onDelete(index)}><Trash2 /></Button>
              </> : null}
            </div>
          </div> : null}
        </li>
      })}
    </ol>
    {full ? <p className="mt-2 text-xs text-muted-foreground">{m.script_authoring_each_stage_supports_up_to_100_steps()}</p> : null}
    {creating ? <StepCreationDialog stage={stage} stages={stages} intent={creating} onClose={() => setCreating(undefined)} onAdd={(next, id) => {
      onChange(next, { structural: true }); setExpanded(id); setCreating(undefined)
      requestAnimationFrame(() => { const target = document.getElementById(`step-toggle-${id}`); target?.scrollIntoView({ block: 'nearest' }); target?.focus({ preventScroll: true }) })
    }} /> : null}
    {preview !== undefined ? <PromptPreviewDialog open playbookId={playbookId} stage={stage.stage} step={preview} onOpenChange={value => { if (!value) setPreview(undefined) }} /> : null}
  </section>
}
