import { SelectField } from '@mina/ui/components/select-field'
import { useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ChevronDown, FilePlus2, FileText, Layers, ListChecks, PencilLine } from 'lucide-react'
import type { PlaybookStage, PlaybookStep, ScriptContextSource } from '@mina/contracts/modules/screenwriting'
import { sameScriptContextSource, scriptStepContext, scriptTimelineSources } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../app/i18n-provider'
import { guidedStepInstruction, insertAuthoredStep, referenceKey, stepReferenceOptions, stepTemplates, type ContinuationOutput, type StepTemplate } from '../domain/step-authoring'
import { StepContextEditor } from './StepContextEditor'
import { fieldLabelClassName, MethodDialog, wellSelectClassName } from './method-editor-ui'
import { SegmentedChoice } from './SegmentedChoice'
import { StepCompletionChoice } from './StepCompletionChoice'

const icons = { write: FileText, analyze: ListChecks, rewrite: PencilLine, continue: FilePlus2, combine: Layers }
export type StepCreationIntent = { index: number; template?: StepTemplate; source?: ScriptContextSource }

export function StepCreationDialog({ stage, stages, intent, onClose, onAdd }: {
  stage: PlaybookStage; stages: readonly PlaybookStage[]; intent: StepCreationIntent
  onClose(): void; onAdd(stage: PlaybookStage, stepId: string): void
}) {
  const { messages: m, locale: uiLocale } = useI18n()
  const presets = stepTemplates(stage.locale), choices = stepTemplates(uiLocale)
  const [page, setPage] = useState<'choose' | 'configure'>(intent.template ? 'configure' : 'choose')
  const [template, setTemplate] = useState<StepTemplate>(intent.template ?? 'write')
  const [index, setIndex] = useState(intent.index)
  const [sourceKey, setSourceKey] = useState(intent.source ? referenceKey(intent.source) : '')
  const preset = choices.find(item => item.id === template)!
  const contentPreset = presets.find(item => item.id === template)!
  const initialSource = intent.source ? stepReferenceOptions(stages, stage, { no: intent.index + 1 }).find(item => sameScriptContextSource(item.source, intent.source!)) : undefined
  const [title, setTitle] = useState(initialSource ? `${initialSource.title.replace(/^\d+\. /, '')} · ${contentPreset.title}`.slice(0, 200) : contentPreset.name)
  const templateDrafts = useRef<Partial<Record<StepTemplate, { title: string; guidance: string }>>>({})
  const [guidance, setGuidance] = useState<string>(contentPreset.guidance)
  const [continuation, setContinuation] = useState<ContinuationOutput>('addition')
  const [checkpoint, setCheckpoint] = useState(true)
  const [context, setContext] = useState<PlaybookStep['context']>({ includeInitialInput: true })
  const [showInstruction, setShowInstruction] = useState(false)
  const step: PlaybookStep = { no: index + 1, title, modules: [], mayActivate: [], writes: [], checkpoint: checkpoint ? 'required' : 'auto_if_ready', ...(context ? { context } : {}) }
  const options = stepReferenceOptions(stages, stage, step, m)
  const primary = options.find(item => referenceKey(item.source) === sourceKey)
  const needsSource = template === 'rewrite' || template === 'continue'
  const policy = scriptStepContext({ context })
  const sources = policy.sources ?? scriptTimelineSources(stages, stage, step)
  // A primary manuscript is always part of the actual saved read set, including older intermediate texts.
  const effectiveContext = needsSource && primary
    ? { ...policy, sources: sources.some(source => sameScriptContextSource(source, primary.source)) ? sources : [...sources, primary.source] } : policy
  const effectiveStep = { ...step, context: effectiveContext }
  const effectiveSources = effectiveContext.sources ?? sources
  const unavailable = effectiveSources.some(source => !options.some(item => sameScriptContextSource(source, item.source)))
  const valid = title.trim().length > 0 && guidance.trim().length > 0 && (!needsSource || Boolean(primary)) && !unavailable
  const selectTemplate = (value: StepTemplate) => {
    if (value !== template) {
      const next = presets.find(item => item.id === value)!
      templateDrafts.current[template] = { title, guidance }
      const draft = templateDrafts.current[value]
      setTitle(draft?.title ?? next.name); setGuidance(draft?.guidance ?? next.guidance); setTemplate(value)
    }
    setPage('configure')
  }
  const instruction = guidedStepInstruction({ template, ...(primary ? { sourceTitle: primary.title } : {}), guidance, continuation, locale: stage.locale })
  const add = () => {
    if (!valid) return
    const next = insertAuthoredStep(stage, index, { title, instruction, context: effectiveContext, checkpoint: step.checkpoint })
    if (next !== stage) onAdd(next, next.steps[index]!.id!)
  }
  const guidancePlaceholder = template === 'rewrite' ? m.script_authoring_for_example_keep_the_relationships_replace_monologues()
    : template === 'continue' ? m.script_authoring_for_example_write_the_scene_where_the() : m.script_authoring_add_story_constraints_style_length_and_anything()
  return <MethodDialog onOpenChange={open => { if (!open) onClose() }} className="sm:max-w-2xl" bodyClassName={page === 'choose' ? 'p-2' : undefined}
    title={page === 'choose' ? m.script_authoring_what_should_this_step_do() : m.script_authoring_add_step({ value1: preset.title })}
    footer={page === 'choose' ? <Button variant="ghost" onClick={onClose}>{m.script_workbench_cancel()}</Button> : <>
      <Button className="mr-auto -ml-2.5 text-muted-foreground" variant="ghost" onClick={() => setPage('choose')}><ArrowLeft />{m.settings_back()}</Button>
      <Button disabled={!valid || stage.steps.length >= 100} onClick={add}>{m.script_authoring_add_to_workflow()}</Button>
    </>}>
    {page === 'choose' ? <div className="grid gap-0.5">
      {choices.map(item => {
        const Icon = icons[item.id]
        return <button type="button" key={item.id} className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)" onClick={() => selectTemplate(item.id)}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted"><Icon aria-hidden="true" className="size-4 text-muted-foreground" /></span>
          <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{item.title}</span><span className="block truncate text-xs leading-5 text-muted-foreground">{item.description}</span></span>
          <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-foreground-quaternary" />
        </button>
      })}
    </div> : <div className="grid gap-5">
      <div className={cn('grid gap-4', needsSource && 'sm:grid-cols-2')}>
        <div className="grid min-w-0 gap-1.5">
          <Label className={fieldLabelClassName} htmlFor="new-step-position">{m.script_authoring_place_in_the_sequence()}</Label>
          <SelectField id="new-step-position" className={wellSelectClassName} value={String(index)} onValueChange={nextValue => setIndex(Number(nextValue))}
            options={stage.steps.map((item, position) => ({ value: String(position), label: position === stage.steps.length - 1 ? m.script_authoring_before_stage_result({ value1: item.title }) : m.script_authoring_before_step({ value1: position + 1, value2: item.title }) }))} />
        </div>
        {needsSource ? <div className="grid min-w-0 gap-1.5">
          <Label className={fieldLabelClassName} htmlFor="new-step-source">{template === 'rewrite' ? m.script_authoring_which_text_should_be_rewritten() : m.script_authoring_which_text_should_be_continued()}</Label>
          <SelectField id="new-step-source" className={wellSelectClassName} value={String(primary ? sourceKey : '')} onValueChange={nextValue => setSourceKey(nextValue)}
            options={[{ value: '', label: m.script_authoring_choose_an_earlier_text() }, ...options.map(item => ({ value: String(referenceKey(item.source)), label: <>{item.group} · {item.title}</> }))]} />
          {!options.length ? <p role="status" className="text-xs leading-5 text-muted-foreground">{m.script_authoring_there_is_no_earlier_text_here_place()}</p> : null}
        </div> : null}
      </div>
      <div className="grid gap-1.5">
        <Label className={fieldLabelClassName} htmlFor="new-step-title">{m.script_authoring_step_and_result_name()}</Label>
        <Input id="new-step-title" maxLength={200} value={title} onChange={event => setTitle(event.target.value)} placeholder={m.script_authoring_for_example_second_draft_with_stronger_conflict()} />
      </div>
      <div className="grid gap-1.5">
        <Label className={fieldLabelClassName} htmlFor="new-step-guidance">{m.script_authoring_step_guidance()}</Label>
        <Textarea id="new-step-guidance" className="field-sizing-fixed min-h-28 resize-y leading-6" rows={4} maxLength={90000} value={guidance} placeholder={guidancePlaceholder} onChange={event => setGuidance(event.target.value)} />
      </div>
      <StepContextEditor stages={stages} stage={stage} step={effectiveStep} onChange={setContext} requiredSource={needsSource ? primary?.source : undefined} />
      {unavailable ? <p role="alert" className="-mt-3 text-xs text-destructive">{m.script_authoring_a_selected_reference_comes_after_this_step()}</p> : null}
      {template === 'continue' ? <div className="grid gap-1.5">
        <span className={fieldLabelClassName}>{m.script_authoring_the_result_should_include()}</span>
        <SegmentedChoice<ContinuationOutput> ariaLabel={m.script_authoring_the_result_should_include()} value={continuation} onChange={setContinuation}
          options={[{ value: 'addition', label: m.script_authoring_new_content_only() }, { value: 'complete', label: m.script_authoring_original_continuation_as_a_complete_draft() }]} />
      </div> : null}
      <StepCompletionChoice final={false} value={checkpoint ? 'required' : 'auto_if_ready'} onChange={value => setCheckpoint(value === 'required')} />
      <div className="grid gap-1.5">
        <Button aria-expanded={showInstruction} className="-ml-2 w-fit text-muted-foreground" size="xs" variant="ghost" onClick={() => setShowInstruction(value => !value)}>
          <ChevronDown aria-hidden="true" className={cn('transition-transform', !showInstruction && '-rotate-90')} />{m.script_authoring_preview_the_full_writing_instruction()}
        </Button>
        {showInstruction ? <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-xs leading-6 text-foreground-secondary">{instruction}</p> : null}
      </div>
    </div>}
  </MethodDialog>
}
