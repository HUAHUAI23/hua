import { SelectField } from '@mina/ui/components/select-field'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Flag } from 'lucide-react'
import type { PlaybookStage } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../app/i18n-provider'
import { screenwritingClient } from '../api/screenwriting.client'
import { createStage, nextStageNumber, stageTemplates } from '../domain/stage-authoring'
import { fieldLabelClassName, wellSelectClassName } from './method-editor-ui'

type Choice = { id: string; title: string; description: string; output: string; guidance: string; template?: PlaybookStage }

export function StageCreationGuide({ stages, locale, initialIndex, onReadyChange, onAdd }: {
  stages: PlaybookStage[]; locale: PlaybookStage['locale']; initialIndex: number
  onReadyChange(ready: boolean): void; onAdd(stage: PlaybookStage, index: number): void
}) {
  const { messages: m, locale: uiLocale } = useI18n()
  const number = nextStageNumber(stages)
  // Episode templates are written by the method pack in the method's language.
  const episodeTemplates = useQuery({ queryKey: ['script-stage-templates', locale, number], queryFn: () => screenwritingClient.playbooks.stageTemplates(locale, number) })
  const local = stageTemplates(locale), labels = stageTemplates(uiLocale)
  const episode = episodeTemplates.data?.items
  const choices: Choice[] = [
    ...local.map(item => ({ ...item, title: labels.find(label => label.id === item.id)!.title, description: labels.find(label => label.id === item.id)!.description })),
    ...(episode ? [
      { id: 'episode_outline', title: episode.episode_outline.title, description: m.script_authoring_episode_outline_template_description(),
        output: episode.episode_outline.deliverable[0]!.title, guidance: episode.episode_outline.instruction, template: episode.episode_outline },
      { id: 'episode_script', title: episode.episode_script.title, description: m.script_authoring_episode_script_template_description(),
        output: episode.episode_script.deliverable[0]!.title, guidance: episode.episode_script.instruction, template: episode.episode_script },
    ] : []),
  ]
  const [choiceId, setChoiceId] = useState('custom')
  const [title, setTitle] = useState('')
  const [guidance, setGuidance] = useState('')
  const [index, setIndex] = useState(initialIndex)
  const [modified, setModified] = useState(false)
  const [pendingChoice, setPendingChoice] = useState<string>()
  const choice = choices.find(item => item.id === choiceId)
  const applyChoice = (id: string) => {
    const item = choices.find(entry => entry.id === id)!
    setChoiceId(id); setTitle(id === 'custom' ? '' : item.title); setGuidance(item.guidance); setModified(false); setPendingChoice(undefined)
  }
  // The stage's one step writes its result and carries its name: the template's result name, else the stage title.
  const resultName = (choiceId !== 'custom' && choice?.output.trim()) || title.trim()
  const ready = Boolean(title.trim() && guidance.trim())
  useEffect(() => onReadyChange(ready), [ready, onReadyChange])
  return <form id="stage-creation-form" className="mx-auto min-h-0 w-full max-w-2xl space-y-5 overflow-y-auto p-5" onSubmit={event => {
    event.preventDefault()
    if (ready) onAdd(createStage(stages, locale, { title, output: resultName, instruction: guidance, template: choice?.template }), index)
  }}>
    <fieldset><legend className={cn(fieldLabelClassName, 'mb-1.5')}>{m.script_authoring_choose_a_starting_point()}</legend><div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">{choices.map(item => <button key={item.id} type="button" aria-pressed={choiceId === item.id} className={cn('rounded-md px-3 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)', choiceId === item.id ? 'bg-accent' : 'bg-muted')} onClick={() => { if (choiceId !== item.id) { if (modified) setPendingChoice(item.id); else applyChoice(item.id) } }}>
      <span className="flex items-center gap-2 text-sm font-medium">{item.title}{item.template?.episodic ? <span className="rounded-sm bg-raised px-1.5 py-0.5 text-micro font-normal text-muted-foreground">{m.script_authoring_advances_by_episode()}</span> : null}</span>
      <span className="mt-1 block text-xs leading-5 text-muted-foreground">{item.description}</span>
    </button>)}</div></fieldset>
    {pendingChoice ? <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md bg-muted p-3 text-xs"><span className="flex-1">{m.script_authoring_this_template_will_replace_the_names_and()}</span><Button type="button" size="xs" variant="ghost" onClick={() => setPendingChoice(undefined)}>{m.script_authoring_keep_current()}</Button><Button type="button" size="xs" onClick={() => applyChoice(pendingChoice)}>{m.script_authoring_use_template()}</Button></div> : null}
    <label className="grid gap-1.5"><span className={fieldLabelClassName}>{m.script_authoring_stage_title()}</span><Input autoFocus maxLength={200} value={title} placeholder={m.script_authoring_for_example_characters_and_relationships()} onChange={event => { setTitle(event.target.value); setModified(true) }} /></label>
    <label className="grid gap-1.5"><span className={fieldLabelClassName}>{m.script_authoring_what_should_this_stage_accomplish()}</span><Textarea className="field-sizing-fixed min-h-24 resize-y leading-6" rows={4} maxLength={100000} value={guidance} placeholder={m.script_authoring_describe_the_goal_story_constraints_and_creative()} onChange={event => { setGuidance(event.target.value); setModified(true) }} /></label>
    <label className="grid gap-1.5"><span className={fieldLabelClassName}>{m.script_authoring_position()}</span><SelectField
      className={wellSelectClassName}
      value={String(index)}
      onValueChange={(nextValue) => setIndex(Number(nextValue))}
      aria-label={m.script_authoring_position()}
      options={[...stages.map((item, position) => ({ value: String(position), label: m.script_authoring_before({ value1: item.title }) })),
        { value: String(stages.length), label: m.script_authoring_at_the_end() }]}
    /></label>
    <p className="flex items-start gap-2 rounded-md bg-muted p-3 text-xs leading-5 text-muted-foreground"><Flag aria-hidden="true" className="mt-0.5 size-4 shrink-0" /><span>{m.script_authoring_new_stage_preview({ title: resultName || m.script_authoring_stage_result() })}</span></p>
  </form>
}
