import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Loader2, Plus, Settings2, Trash2 } from 'lucide-react'
import { refreshScreenwritingExceptBodies } from '../domain/script-refresh'
import { useQueryClient } from '@tanstack/react-query'
import { SCRIPT_CONTINUITY_MAX,SCRIPT_EPISODE_BATCH_MAX,followedScriptStage,normalizeScriptStage,validateWorkflowStructure,type PlaybookStage,type ScriptPlaybook } from '@mina/contracts/modules/screenwriting'
import { SelectField } from '@mina/ui/components/select-field'
import { Switch } from '@mina/ui/components/switch'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../app/i18n-provider'
import { screenwritingClient } from '../api/screenwriting.client'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { PLAYBOOK_AUTOSAVE_DELAY_MS } from '../hooks/use-playbook-autosave'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { StageCreationGuide } from './StageCreationGuide'
import { playbookIssueLabel } from '../domain/playbook-validation'
import { setEpisodic } from '../domain/stage-authoring'
import { fieldLabelClassName, MethodDialog, wellSelectClassName } from './method-editor-ui'

/**
 * The order of stages, their names and how they advance. What a stage asks of
 * the AI and how it opens are edited on the stage's own page, so they live in
 * one place. The trigger is drawn by the caller as a rail row.
 */
export function WorkflowEditor({ playbook, stages, onSaved, disabled = false, initialStage, onBeforeOpen, triggerClassName }: {
  playbook: ScriptPlaybook; stages: PlaybookStage[]; onSaved(stage?: number): void; disabled?: boolean; initialStage?: number
  /** Saves the step editor's pending edits first and hands over the revision they produced, so the arrangement starts from what is on screen. */
  onBeforeOpen?: () => Promise<number | undefined>
  triggerClassName?: string
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(stages)
  const [state, setState] = useState<'saved' | 'pending' | 'saving' | 'failed' | 'conflict'>('saved')
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(initialStage ?? stages[0]?.stage)
  const [creating, setCreating] = useState(false)
  const [createReady, setCreateReady] = useState(false)
  const [deletePending, setDeletePending] = useState<number>()
  const { messages: m, locale: uiLocale } = useI18n()
  // The arrangement saves itself like the step editor: shortly after the last change, one save at a time.
  const revision = useRef(playbook.revision)
  const saved = useRef(stages)
  const latest = useRef(draft)
  latest.current = draft
  const timer = useRef<number | undefined>(undefined)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const flush = useCallback((): Promise<void> => {
    window.clearTimeout(timer.current)
    const run = queue.current.then(async () => {
      const next = latest.current
      if (JSON.stringify(next) === JSON.stringify(saved.current)) { setState('saved'); return }
      if (next.some(stage => !stage.title.trim())) { setError(m.script_authoring_enter_a_title_for_every_stage_and()); setState('failed'); return }
      // References that point at a removed stage are fixed in the step editor; they only hold back running.
      const errors = validateWorkflowStructure(next)
      if (errors.length) { setError(errors.map(error => playbookIssueLabel(error, uiLocale)).join(' · ')); setState('failed'); return }
      setState('saving'); setError('')
      try {
        const response = await screenwritingClient.playbooks.saveWorkflow(playbook.id, next, revision.current)
        revision.current = response.revision
        saved.current = next
        setState(JSON.stringify(latest.current) === JSON.stringify(next) ? 'saved' : 'pending')
      } catch (cause) {
        if (cause instanceof ApiClientError && cause.code === 'SCRIPT_PLAYBOOK_VERSION_CONFLICT') {
          // Another window saved first: show its arrangement instead of overwriting it.
          const fresh = await screenwritingClient.playbooks.workflow(playbook.id)
          revision.current = fresh.revision; saved.current = fresh.stages; setDraft(structuredClone(fresh.stages)); setState('conflict')
        } else { setError(getErrorMessage(cause, m.script_authoring_save_failed())); setState('failed') }
      }
    })
    queue.current = run.catch(() => undefined)
    return queue.current
  }, [m, playbook.id, uiLocale])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const changeDraft = (change: (items: PlaybookStage[]) => PlaybookStage[]) => {
    setDraft(change)
    setState(current => current === 'saving' ? current : 'pending')
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), PLAYBOOK_AUTOSAVE_DELAY_MS)
  }
  // Every edit keeps the stage in its one normalized shape, so outputs always follow its granularity.
  const update = (index: number, change: (stage: PlaybookStage) => PlaybookStage) => changeDraft(items => items.map((item, position) => position === index ? change(item) : item))
  const patch = (index: number, value: Partial<PlaybookStage>) => update(index, item => normalizeScriptStage({ ...item, ...value }))
  const move = (index: number, delta: number) => changeDraft(items => {
    const next = [...items], target = index + delta
    if (target < 0 || target >= items.length) return items
    ;[next[index], next[target]] = [next[target]!, next[index]!]
    return next
  })
  /** Closing saves what is pending, then hands the editor the stage to show. */
  const close = async () => {
    await flush()
    if (JSON.stringify(latest.current) !== JSON.stringify(saved.current)) return
    setOpen(false)
    await refreshScreenwritingExceptBodies(queryClient)
    onSaved(selected)
  }
  const current = draft.find(stage => stage.stage === selected) ?? draft[0]
  const index = draft.findIndex(stage => stage.stage === current?.stage)
  // An episode stage can follow any earlier episode stage; a link that no longer holds reads as none.
  const followOptions = current?.episodic ? draft.slice(0, Math.max(0, index)).filter(stage => stage.episodic) : []
  const followed = current ? followedScriptStage(draft, current) : undefined
  const begin = async () => {
    const latestRevision = await (onBeforeOpen?.() ?? Promise.resolve(undefined))
    setDraft(structuredClone(stages)); saved.current = stages; revision.current = latestRevision ?? playbook.revision
    setState('saved'); setSelected(initialStage ?? stages[0]?.stage); setError(''); setCreating(false); setDeletePending(undefined); setOpen(true)
  }
  const statusText = state === 'pending' ? m.script_playbook_save_pending() : state === 'saving' ? m.script_playbook_save_saving()
    : state === 'failed' ? m.script_playbook_save_failed() : state === 'conflict' ? m.script_playbook_save_conflict() : m.script_playbook_saved()
  return <>
    <button type="button" disabled={disabled} className={triggerClassName} onClick={() => void begin()}>
      <Settings2 aria-hidden="true" className="size-3.5 flex-none" />
      <span className="min-w-0 flex-1 truncate">{m.script_authoring_arrange_workflow()}</span>
    </button>
    {open ? <MethodDialog onOpenChange={value => { if (!value) void close() }} className="sm:h-[min(40rem,85dvh)] sm:max-w-3xl" bodyClassName="p-0 flex flex-col"
      title={creating ? m.script_authoring_add_a_creative_stage() : m.script_authoring_arrange_workflow()}
      footer={creating ? <>
        <Button variant="ghost" onClick={() => setCreating(false)}>{m.script_authoring_back_to_workflow()}</Button>
        <Button type="submit" form="stage-creation-form" disabled={!createReady}>{m.script_authoring_add_stage()}</Button>
      </> : <>
        <Button className="mr-auto" variant="outline" onClick={() => { setCreating(true); setCreateReady(false); setDeletePending(undefined); setError('') }} disabled={draft.length >= 100}><Plus />{m.script_authoring_add_stage()}</Button>
        <p className={cn('flex min-w-0 items-center gap-1.5 truncate text-caption', state === 'failed' || state === 'conflict' ? 'text-destructive' : 'text-muted-foreground')} role={state === 'failed' || state === 'conflict' ? 'alert' : 'status'}>
          {state === 'saving' ? <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" /> : null}{statusText}
        </p>
        <Button onClick={() => void close()} disabled={state === 'saving'}>{m.script_workflow_done()}</Button>
      </>}>
      {error ? <p role="alert" className="shrink-0 border-b border-border bg-destructive/5 px-5 py-2 text-xs leading-5 text-destructive">{error}</p> : null}
      <div className={creating ? 'grid min-h-0 flex-1 grid-cols-1' : 'grid min-h-0 flex-1 grid-cols-[14rem_minmax(0,1fr)] max-sm:grid-cols-1 max-sm:grid-rows-[auto_minmax(0,1fr)]'}>
        {!creating ? <nav aria-label={m.script_authoring_workflow_stage_order()} className="grid content-start gap-0.5 overflow-y-auto border-r border-border bg-sidebar p-2 max-sm:flex max-sm:overflow-x-auto max-sm:border-b max-sm:border-r-0">
          {draft.map((stage, position) => <button type="button" key={stage.stage} aria-current={current?.stage === stage.stage ? 'step' : undefined}
            className={cn('flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-2 text-left max-sm:min-w-40', current?.stage === stage.stage ? 'bg-accent' : 'hover:bg-accent')}
            onClick={() => { setSelected(stage.stage); setDeletePending(undefined) }}>
            <span className="w-4 flex-none pt-px text-xs tabular-nums text-foreground-quaternary">{position + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{stage.title || m.script_authoring_stage_title()}</span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">{stage.episodic ? m.script_authoring_advances_by_episode() : m.script_authoring_whole_work()} · {stage.steps.length} {m.script_authoring_steps()}{position === draft.length - 1 ? ` · ${m.script_authoring_work_delivery()}` : ''}</span>
            </span>
          </button>)}
        </nav> : null}
        {creating ? <StageCreationGuide stages={draft} locale={playbook.locale} initialIndex={Math.min(index + 1, draft.length)} onReadyChange={setCreateReady} onAdd={(template, position) => {
          // Episode scripts placed after an episode stage follow it, as in the default method.
          const earlier = draft.slice(0, position).findLast(stage => stage.episodic)
          const added = template.preset === 'episode_script' && template.episodic && earlier ? { ...template, episodic: { ...template.episodic, follows: earlier.stage } } : template
          changeDraft(items => [...items.slice(0, position), added, ...items.slice(position)]); setSelected(added.stage); setCreating(false); setError('')
        }} /> : current ? <div className="grid min-h-0 content-start gap-5 overflow-y-auto p-5" key={current.stage}>
          <div className="grid gap-1.5">
            <div className="flex min-h-7 items-center gap-2">
              <Label className={cn(fieldLabelClassName, 'flex-1')} htmlFor={`stage-title-${current.stage}`}>{m.script_authoring_stage_title()}</Label>
              <div className="-mr-1.5 flex items-center">
                <Button aria-label={m.script_authoring_move_up()} title={m.script_authoring_move_up()} className="text-muted-foreground" size="icon-sm" variant="ghost" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp /></Button>
                <Button aria-label={m.script_authoring_move_down()} title={m.script_authoring_move_down()} className="text-muted-foreground" size="icon-sm" variant="ghost" disabled={index >= draft.length - 1} onClick={() => move(index, 1)}><ArrowDown /></Button>
                <Button aria-label={m.script_authoring_remove_stage()} title={m.script_authoring_remove_stage()} className="text-muted-foreground hover:text-destructive" size="icon-sm" variant="ghost" disabled={draft.length <= 1} onClick={() => setDeletePending(current.stage)}><Trash2 /></Button>
              </div>
            </div>
            <Input id={`stage-title-${current.stage}`} maxLength={200} value={current.title} onChange={event => patch(index, { title: event.target.value })} />
          </div>
          {deletePending === current.stage ? <div role="alert" className="grid gap-2 rounded-md bg-destructive/5 p-3 text-sm">
            <p>{m.script_authoring_remove_and_its_steps_references_to_this({ value1: current.title, value2: current.steps.length })}</p>
            <div className="flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={() => setDeletePending(undefined)}>{m.script_authoring_keep_stage()}</Button><Button size="sm" variant="destructive" onClick={() => { changeDraft(items => items.filter(item => item.stage !== current.stage)); setSelected(draft[index + 1]?.stage ?? draft[0]?.stage); setDeletePending(undefined) }}>{m.script_authoring_confirm_removal()}</Button></div>
          </div> : null}
          <div className="grid divide-y divide-border-subtle rounded-md border border-border">
            <label className="flex min-h-11 items-center justify-between gap-3 px-3 py-2 text-sm">{m.script_authoring_advance_by_episode_label()}<Switch checked={Boolean(current.episodic)} onCheckedChange={value => update(index, stage => setEpisodic(stage, value))} /></label>
            {current.episodic ? <>
              <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-2 text-sm"><span>{m.script_authoring_episodes_per_batch()}</span><NumberStepper className="w-28" ariaLabel={m.script_authoring_episodes_per_batch()} min={1} max={SCRIPT_EPISODE_BATCH_MAX} value={current.episodic.batchSize} onChange={value => patch(index, { episodic: { ...current.episodic!, batchSize: value ?? 1 } })} /></div>
              <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-2 text-sm" title={m.script_authoring_continuity_hint()}><span>{m.script_authoring_continuity()}</span><NumberStepper className="w-28" ariaLabel={m.script_authoring_continuity()} min={0} max={SCRIPT_CONTINUITY_MAX} value={current.episodic.continuity} onChange={value => patch(index, { episodic: { ...current.episodic!, continuity: value ?? 0 } })} /></div>
              {followOptions.length ? <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-2 text-sm" title={m.script_authoring_follows_hint()}>
                <span>{m.script_authoring_follows()}</span>
                <SelectField className={cn(wellSelectClassName, 'w-28')} aria-label={m.script_authoring_follows()}
                  value={followed ? String(followed.stage) : 'none'}
                  onValueChange={value => patch(index, { episodic: { ...current.episodic!, follows: value === 'none' ? undefined : Number(value) } })}
                  options={[{ value: 'none', label: m.script_authoring_follows_none() }, ...followOptions.map(stage => ({ value: String(stage.stage), label: stage.title || m.script_authoring_stage_title() }))]} />
              </div> : null}
            </> : null}
          </div>
        </div> : null}
      </div>
    </MethodDialog> : null}
  </>
}
