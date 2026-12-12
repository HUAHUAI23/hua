import { useQuery } from '@tanstack/react-query'
import type { ScriptPromptPreview, ScriptPromptPreviewSection } from '@mina/contracts/modules/screenwriting'

import { useI18n } from '../../../app/i18n-provider'
import { formatNumber } from '@mina/i18n'
import { getErrorMessage } from '../../../lib/http'
import { screenwritingClient } from '../api/screenwriting.client'
import { screenwritingKeys } from '../api/keys'
import { fieldLabelClassName, MethodDialog } from './method-editor-ui'

type Messages = ReturnType<typeof useI18n>['messages']

const sectionLabel = (m: Messages, section: ScriptPromptPreviewSection): string => {
  switch (section.kind) {
    case 'system_protocol': return m.script_preview_system_protocol()
    case 'output_protocol': return m.script_preview_output_protocol()
    case 'output_language': return m.script_preview_output_language()
    case 'stage_instruction': return m.script_preview_stage_instruction()
    case 'module': return m.script_preview_module({ name: section.moduleName ?? section.moduleKey ?? '' })
    case 'step_instruction': return m.script_preview_step_instruction()
    case 'step_constraint': return m.script_preview_step_constraint()
    case 'routed_modules': return m.script_preview_routed_modules()
  }
}

const inputLabel = (m: Messages, input: ScriptPromptPreview['inputs'][number]): string => {
  switch (input.kind) {
    case 'initial_input': return m.script_authoring_initial_material()
    case 'reference': return m.script_preview_input_reference({ title: input.title ?? m.script_authoring_unavailable_reference() })
    case 'current_text': return m.script_preview_input_current_text()
    case 'author_request': return m.script_preview_input_author_request()
    case 'prior_requests': return m.script_preview_input_prior_requests()
    case 'creative_notes': return m.script_preview_input_creative_notes()
  }
}

/** Material every step and episode shares, read before the step's own text. */
const SHARED_INPUTS = new Set<ScriptPromptPreview['inputs'][number]['kind']>(['initial_input', 'reference'])

function SectionList({ sections, start, title }: { sections: ScriptPromptPreviewSection[]; start: number; title: string }) {
  const { messages: m, locale } = useI18n()
  if (!sections.length) return null
  return <section className="grid gap-2">
    <h3 className={fieldLabelClassName}>{title}</h3>
    <ol className="grid gap-2">
      {sections.map((section, index) => <li key={`${section.kind}:${section.moduleKey ?? index}`} className="rounded-md border border-border-subtle">
        <details>
          <summary className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent">
            <span className="w-5 flex-none text-micro tabular-nums text-foreground-quaternary">{start + index}</span>
            <span className="min-w-0 flex-1 truncate">{sectionLabel(m, section)}</span>
            <span className="flex-none text-micro tabular-nums text-muted-foreground">{m.script_preview_chars({ count: formatNumber(section.chars, locale) })}</span>
          </summary>
          <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words border-t border-border-subtle px-3 py-2 font-mono text-xs leading-5 text-foreground-secondary">{section.text}</pre>
        </details>
      </li>)}
    </ol>
  </section>
}

function InputList({ hint, inputs, title }: { hint: string; inputs: ScriptPromptPreview['inputs']; title: string }) {
  const { messages: m } = useI18n()
  if (!inputs.length) return null
  return <section className="grid gap-2">
    <h3 className={fieldLabelClassName} title={hint}>{title}</h3>
    <ul className="flex flex-wrap gap-1.5">{inputs.map((input, index) => <li key={`${input.kind}:${index}`} className="rounded-md border border-border px-2 py-0.5 text-xs">{inputLabel(m, input)}</li>)}</ul>
  </section>
}

/**
 * What a step sends to the model, assembled from the saved method without
 * calling it, in reading order: the stage's system message, the shared material,
 * the step's methods and guidance, then what belongs to the call. Material is
 * named but not filled. For debugging a
 * method; it costs no model call.
 */
export function PromptPreviewDialog({ onOpenChange, open, playbookId, stage, step }: {
  onOpenChange(open: boolean): void
  open: boolean
  playbookId: string
  stage: number
  step: number
}) {
  const { messages: m, locale } = useI18n()
  const preview = useQuery({
    enabled: open,
    queryKey: screenwritingKeys.promptPreview(playbookId, stage, step),
    queryFn: () => screenwritingClient.playbooks.previewPrompt(playbookId, stage, step),
    staleTime: 0,
  })
  const sections = preview.data?.sections ?? []
  const systemSections = sections.filter(section => section.placement !== 'step')
  const stepSections = sections.filter(section => section.placement === 'step')
  const inputs = preview.data?.inputs ?? []
  const sharedInputs = inputs.filter(input => SHARED_INPUTS.has(input.kind))
  const callInputs = inputs.filter(input => !SHARED_INPUTS.has(input.kind))
  const tier = preview.data?.modelTier === 'fast' ? m.script_playbook_tier_fast() : preview.data?.modelTier === 'judge' ? m.script_playbook_tier_judge() : m.script_playbook_tier_main()
  if (!open) return null
  return <MethodDialog onOpenChange={onOpenChange} className="sm:max-w-3xl" bodyClassName="space-y-5" title={m.script_preview_title({ step })}>
        {preview.isPending ? <p className="text-sm text-muted-foreground">{m.script_workbench_loading()}</p> : null}
        {preview.error ? <p role="alert" className="text-sm text-destructive">{getErrorMessage(preview.error, m.script_preview_failed())}</p> : null}
        {preview.data ? <>
          <p className="text-xs text-muted-foreground" title={m.script_preview_hint()}>{m.script_preview_summary({ chars: formatNumber(preview.data.systemChars, locale), tier })}</p>
          <SectionList title={m.script_preview_system_message()} sections={systemSections} start={1} />
          <InputList title={m.script_preview_inputs()} hint={m.script_preview_inputs_hint()} inputs={sharedInputs} />
          <SectionList title={m.script_preview_step_text()} sections={stepSections} start={systemSections.length + 1} />
          {preview.data.onDemand.length ? <section className="grid gap-2">
            <h3 className={fieldLabelClassName} title={m.script_preview_on_demand_hint()}>{m.script_preview_on_demand()}</h3>
            <ul className="grid gap-1.5">{preview.data.onDemand.map(module => <li key={module.key} className="rounded-md bg-muted px-3 py-2 text-xs leading-5">
              <span className="font-medium text-foreground">{module.name}</span>
              <span className="block text-muted-foreground">{module.activateWhen.length ? module.activateWhen.join(m.script_list_separator()) : m.script_step_module_conditions_missing()}</span>
            </li>)}</ul>
          </section> : null}
          <InputList title={m.script_preview_call_inputs()} hint={m.script_preview_inputs_hint()} inputs={callInputs} />
        </> : null}
  </MethodDialog>
}
