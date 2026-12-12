import { useState } from 'react'
import type { PlaybookStage, PlaybookStep, ScriptContextSource, ScriptStepContext } from '@mina/contracts/modules/screenwriting'
import { sameScriptContextSource, scriptStepContext, scriptTimelineSources } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Input } from '@mina/ui/components/input'
import { ChevronDown, FileText, Flag, Plus, Search, X } from 'lucide-react'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../app/i18n-provider'
import { episodeRangeChoices, episodeRangeLabel, referenceEpisodeDirection, referenceKey, sameEpisodeRange, stepReferenceOptions, type ScriptEpisodeRange } from '../domain/step-authoring'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { FieldHeader } from './method-editor-ui'

type Props = {
  stages: readonly PlaybookStage[]; stage: PlaybookStage; step: PlaybookStep
  onChange(context: ScriptStepContext): void
  requiredSource?: ScriptContextSource | undefined
}

/**
 * What a step reads, shown as removable chips that are always visible: the
 * read set is one of the two choices that matter most in a step. "Add" opens
 * the inline picker below; nothing here opens a second overlay. A rewrite's or
 * continuation's source text is shown but not removable here.
 */
export function StepContextEditor(props: Props) {
  const { stages, stage, step, onChange, requiredSource } = props
  const m = useMessages()
  const policy = scriptStepContext(step)
  const sources = policy.sources ?? scriptTimelineSources(stages, stage, step)
  const options = stepReferenceOptions(stages, stage, step, m)
  const invalid = sources.some(source => !options.some(option => sameScriptContextSource(option.source, source)))
  const [picking, setPicking] = useState(invalid)
  const titleOf = (source: ScriptContextSource) => options.find(option => sameScriptContextSource(option.source, source))?.title
  const remove = (source: ScriptContextSource) => onChange({ ...policy, sources: sources.filter(item => !sameScriptContextSource(item, source)) })
  const setRange = (source: ScriptContextSource, episodes: ScriptEpisodeRange | undefined) => onChange({ ...policy, sources: sources.map(item => {
    if (!sameScriptContextSource(item, source) || item.kind !== 'stage_final') return item
    const { episodes: _episodes, ...rest } = item
    return episodes ? { ...rest, episodes } : rest
  }) })
  const chips = [
    ...(policy.includeInitialInput ? [{ key: 'initial', title: m.script_authoring_initial_material(), missing: false,
      onRemove: (() => onChange({ ...policy, includeInitialInput: false })) as (() => void) | undefined }] : []),
    ...sources.map(source => {
      const title = titleOf(source)
      // The text a rewrite or continuation works on stays; it is changed where it is chosen.
      const required = Boolean(requiredSource && sameScriptContextSource(requiredSource, source))
      const direction = referenceEpisodeDirection(stages, stage, source)
      return { key: referenceKey(source), title: title ?? m.script_authoring_unavailable_reference(), missing: !title, onRemove: required ? undefined : () => remove(source),
        range: direction && source.kind === 'stage_final' ? { direction, value: source.episodes, onChange: (episodes: ScriptEpisodeRange | undefined) => setRange(source, episodes) } : undefined }
    }),
  ]
  return <section className="grid min-w-0 gap-1.5" aria-label={m.script_authoring_references()}>
    <FieldHeader action={<Button aria-expanded={picking} size="xs" variant="ghost" onClick={() => setPicking(value => !value)}>
      {picking ? <ChevronDown aria-hidden="true" className="rotate-180" /> : <Plus aria-hidden="true" />}{picking ? m.script_step_references_done() : m.script_step_add_reference()}
    </Button>}>{m.script_authoring_references()}</FieldHeader>
    {chips.length ? <ul className="flex min-w-0 flex-wrap gap-1.5">
      {chips.map(chip => <li key={chip.key} className={cn('inline-flex h-7 max-w-full items-center gap-0.5 rounded-md text-xs',
        chip.onRemove ? 'pl-2.5 pr-0.5' : 'px-2.5',
        chip.missing ? 'bg-destructive/10 text-destructive' : 'bg-muted text-foreground')}>
        <span className="min-w-0 truncate" title={chip.title}>{chip.title}</span>
        {'range' in chip && chip.range ? <EpisodeRangeMenu {...chip.range} /> : null}
        {chip.onRemove ? <Button aria-label={m.script_step_remove_reference({ title: chip.title })} className="text-muted-foreground" size="icon-xs" variant="ghost" onClick={chip.onRemove}><X aria-hidden="true" /></Button> : null}
      </li>)}
    </ul> : <p className="text-sm text-foreground-quaternary">{m.script_authoring_step_guidance_and_your_writing_request_only()}</p>}
    {picking ? <div className="mt-1 rounded-md border border-border p-2"><StepReferencePicker {...props} /></div> : null}
  </section>
}

/** Which episodes a reference to another episode stage reads, chosen from a short list. */
function EpisodeRangeMenu({ direction, value, onChange }: { direction: 'forward' | 'reverse'; value: ScriptEpisodeRange | undefined; onChange(value: ScriptEpisodeRange | undefined): void }) {
  const m = useMessages()
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button aria-label={m.script_reference_episodes_label()} className="h-5 gap-0.5 px-1 text-xs font-normal text-muted-foreground" size="xs" variant="ghost">
        <span aria-hidden="true" className="text-border">·</span>{episodeRangeLabel(m, value, direction)}<ChevronDown aria-hidden="true" className="size-3" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start">
      <DropdownMenuRadioGroup value={String(episodeRangeChoices(direction).findIndex(choice => sameEpisodeRange(choice, value)))}
        onValueChange={index => onChange(episodeRangeChoices(direction)[Number(index)])}>
        {episodeRangeChoices(direction).map((choice, index) => <DropdownMenuRadioItem key={index} value={String(index)}>{episodeRangeLabel(m, choice, direction)}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
}

/** Shared inline picker; creation and editing never open a second overlay. */
export function StepReferencePicker({ stages, stage, step, onChange, requiredSource }: Props) {
  const [search, setSearch] = useState('')
  const m = useMessages()
  const policy = scriptStepContext(step)
  const sources = policy.sources ?? scriptTimelineSources(stages, stage, step)
  const options = stepReferenceOptions(stages, stage, step, m)
  const unavailable = sources.filter(source => !options.some(option => sameScriptContextSource(source, option.source)))
  const needle = search.trim().toLocaleLowerCase()
  const matching = options.filter(option => `${option.title} ${option.group}`.toLocaleLowerCase().includes(needle))
  const groups = [...new Set(matching.map(option => option.group))]
  const toggle = (source: ScriptContextSource, checked: boolean) => onChange({ ...policy, sources: checked
    ? [...sources.filter(item => !sameScriptContextSource(item, source)), source]
    : sources.filter(item => !sameScriptContextSource(item, source)) })
  const selectPreceding = () => {
    const all = scriptTimelineSources(stages, stage, step)
    onChange({ includeInitialInput: true, ...(requiredSource && !all.some(source => sameScriptContextSource(source, requiredSource)) ? { sources: [...all, requiredSource] } : {}) })
  }
  const row = (option: typeof options[number]) => {
    const required = Boolean(requiredSource && sameScriptContextSource(requiredSource, option.source))
    return <label key={referenceKey(option.source)} className="flex min-h-8 min-w-0 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
      <Checkbox className="mt-0.5" checked={sources.some(source => sameScriptContextSource(source, option.source))} disabled={required} onCheckedChange={value => toggle(option.source, value === true)} />
      {option.source.kind === 'stage_final' ? <Flag aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" /> : <FileText aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1 break-words">{option.title}</span>
      {required ? <span aria-hidden="true" className="shrink-0 text-xs text-muted-foreground">{m.script_authoring_source()}</span> : option.source.kind === 'stage_final' ? <span aria-hidden="true" className="shrink-0 text-xs text-muted-foreground">{m.script_authoring_stage_result()}</span> : null}
    </label>
  }
  return <div className="grid min-w-0 gap-2">
    <div className="flex flex-wrap items-center gap-1">
      <Button type="button" size="xs" variant="ghost" onClick={selectPreceding}>{m.script_authoring_select_preceding_results()}</Button>
      <Button type="button" size="xs" variant="ghost" onClick={() => onChange({ includeInitialInput: false, sources: requiredSource ? [requiredSource] : [] })}>{requiredSource ? (m.script_authoring_source_only()) : (m.script_authoring_clear_selection())}</Button>
    </div>
    <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-accent"><Checkbox checked={policy.includeInitialInput} onCheckedChange={value => onChange({ ...policy, includeInitialInput: value === true })} />{m.script_authoring_initial_project_material()}</label>
    {unavailable.map(source => <div key={referenceKey(source)} role="alert" className="flex items-center gap-2 text-xs text-destructive"><span className="min-w-0 flex-1">{m.script_authoring_this_reference_was_removed_or_moved_after()}</span><Button type="button" size="icon-xs" variant="ghost" aria-label={m.script_authoring_remove_unavailable_source()} onClick={() => toggle(source, false)}><X /></Button></div>)}
    {options.length > 5 ? <div className="relative"><Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" /><Input className="pl-8" aria-label={m.script_authoring_search_references()} placeholder={m.script_authoring_search_steps_or_stage_results()} value={search} onChange={event => setSearch(event.target.value)} /></div> : null}
    <div className="grid max-h-64 min-w-0 gap-2 overflow-y-auto overscroll-contain">
      {groups.map(group => {
        const items = matching.filter(option => option.group === group), intermediates = items.filter(option => option.intermediate)
        const selected = intermediates.filter(option => sources.some(source => sameScriptContextSource(source, option.source))).length
        return <fieldset key={group} className="min-w-0 border-0 p-0">
          <legend className="mb-1 px-2 text-xs font-medium text-muted-foreground">{group}</legend>
          {items.filter(option => !option.intermediate).map(row)}
          {intermediates.length ? <details open={needle ? true : undefined} className="min-w-0"><summary className="cursor-pointer rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent">{m.script_authoring_intermediate_texts()}{selected ? ` · ${m.script_authoring_selected({ value1: selected })}` : ''}</summary>{intermediates.map(row)}</details> : null}
        </fieldset>
      })}
      {needle && !matching.length ? <p className="px-2 py-3 text-xs text-muted-foreground">{m.script_authoring_no_matching_references_try_a_different_name()}</p> : null}
    </div>
  </div>
}
