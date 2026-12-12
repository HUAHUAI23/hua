import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Loader2, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { formatDateTime } from '@mina/i18n'
import {
  RUNTIME_TUNING_LIMITS as LIMITS,
  RuntimeTuningConfigSchema,
  type ReasoningEffortSetting,
  type RuntimeTuningConfig,
  type RuntimeTuningView,
} from '@mina/contracts/modules/admin'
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n, useMessages } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import type { WebMessages } from '../../../lib/i18n-messages'
import { useAuth } from '../../auth/components/auth-provider'
import { UnsavedKnowledgeGuard } from '../knowledge/components/UnsavedKnowledgeGuard'
import { getRuntimeTuning, resetRuntimeTuning, saveRuntimeTuning } from '../api/system-settings.client'
import { AdminPageShell } from './AdminPageShell'

const queryKey = ['admin', 'runtime-tuning'] as const

type Scope = 'replica' | 'global' | 'task'
type NumberKey =
  | 'chat.maxConcurrentRuns' | 'chat.freeChatRunsPerAccount' | 'chat.agentRunsPerAccount'
  | 'platformModel.concurrency' | 'platformModel.maxWaiting'
  | 'userModel.concurrency' | 'userModel.maxWaiting'
  | 'tasks.startConcurrency' | 'tasks.pollConcurrency' | 'tasks.claimBatchSize'
  | 'tasks.pollIntervalSeconds' | 'tasks.pollMaxIntervalSeconds'
  | 'tasks.providerErrorMaxRetries' | 'tasks.maxRunningSeconds'
type EffortKey = 'agent.turnReasoningEffort' | 'agent.chainReasoningEffort'
type SettingKey = NumberKey | 'tasks.startOnCreate' | EffortKey
type SettingValue = number | boolean | string

const read = (config: RuntimeTuningConfig, key: SettingKey): SettingValue => {
  const [group, field] = key.split('.') as [keyof RuntimeTuningConfig, string]
  return (config[group] as Record<string, SettingValue>)[field]!
}
const write = (config: RuntimeTuningConfig, key: SettingKey, value: SettingValue): RuntimeTuningConfig => {
  const [group, field] = key.split('.') as [keyof RuntimeTuningConfig, string]
  return { ...config, [group]: { ...config[group], [field]: value } }
}

const ALL_KEYS: SettingKey[] = [
  'chat.maxConcurrentRuns', 'chat.freeChatRunsPerAccount', 'chat.agentRunsPerAccount', 'platformModel.concurrency', 'platformModel.maxWaiting', 'userModel.concurrency', 'userModel.maxWaiting',
  'tasks.startOnCreate', 'tasks.startConcurrency', 'tasks.pollConcurrency', 'tasks.pollIntervalSeconds', 'tasks.pollMaxIntervalSeconds',
  'tasks.claimBatchSize', 'tasks.providerErrorMaxRetries', 'tasks.maxRunningSeconds',
  'agent.turnReasoningEffort', 'agent.chainReasoningEffort',
]
const EFFORTS: ReasoningEffortSetting[] = ['default', 'low', 'medium', 'high']
const ADVANCED_KEYS: SettingKey[] = ['tasks.claimBatchSize', 'tasks.providerErrorMaxRetries', 'tasks.maxRunningSeconds']
// Typical simultaneous generations used to make the polling interval concrete.
const ESTIMATE_TASKS = 100
// The scheduler checks for due work about every five seconds, so a shorter interval polls no faster.
const SCHEDULER_TICK_SECONDS = 5
const POLL_PRESETS = [5, 10, 20, 30]

export function AdminRuntimeTuningPanel() {
  const m = useMessages()
  const { user } = useAuth()
  const query = useQuery({ queryKey, queryFn: getRuntimeTuning, enabled: user?.role === 'admin', refetchOnWindowFocus: false })
  return <AdminPageShell title={m.admin_runtime_title()} description={m.admin_runtime_description()}>
    {query.isPending ? <LoadingRows /> : null}
    {query.isError ? <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">
      {getErrorMessage(query.error)}<Button variant="outline" size="sm" onClick={() => void query.refetch()}>{m.settings_retry()}</Button>
    </div> : null}
    {query.data ? <RuntimeTuningForm key={query.data.revision} view={query.data} onReload={() => void query.refetch()} /> : null}
  </AdminPageShell>
}

function LoadingRows() {
  return <div role="status" className="grid max-w-4xl gap-4" aria-busy="true">
    {Array.from({ length: 5 }, (_, index) => <div key={index} className="flex items-center justify-between gap-6 border-b border-border py-3">
      <div className="grid flex-1 gap-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-full max-w-md" /></div>
      <Skeleton className="h-8 w-36" />
    </div>)}
  </div>
}

function RuntimeTuningForm({ view, onReload }: { view: RuntimeTuningView; onReload(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<RuntimeTuningConfig>(() => structuredClone(view.config))
  const [restoreOpen, setRestoreOpen] = useState(false)
  const parsed = RuntimeTuningConfigSchema.safeParse(draft)
  const dirtyKeys = useMemo(() => ALL_KEYS.filter(key => read(draft, key) !== read(view.config, key)), [draft, view.config])
  const dirty = dirtyKeys.length > 0
  const pollCeilingInvalid = draft.tasks.pollMaxIntervalSeconds < draft.tasks.pollIntervalSeconds

  const save = useMutation({
    mutationFn: async () => {
      if (!parsed.success) throw new Error(m.admin_runtime_invalid())
      return saveRuntimeTuning({ expectedRevision: view.revision, config: parsed.data })
    },
    onSuccess: response => { queryClient.setQueryData(queryKey, response); toast.success(m.admin_runtime_saved()) },
  })
  const restore = useMutation({
    mutationFn: () => resetRuntimeTuning(view.revision),
    onSuccess: response => { setRestoreOpen(false); queryClient.setQueryData(queryKey, response); toast.success(m.admin_runtime_restored()) },
  })
  const failure = save.error ?? restore.error
  const conflict = failure instanceof ApiClientError && failure.code === 'SYSTEM_SETTINGS_CONFLICT'
  const pending = save.isPending || restore.isPending
  const canSave = dirty && parsed.success && !pending

  const submit = useCallback(() => { if (canSave) save.mutate() }, [canSave, save])
  // A settings page is edited in bursts; ⌘S / Ctrl+S saves without reaching for the bar.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); submit() }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [submit])

  const field = (key: NumberKey) => ({
    value: read(draft, key) as number,
    saved: read(view.config, key) as number,
    fallback: read(view.defaults, key) as number,
    onChange: (value: number) => setDraft(current => write(current, key, value)),
  })
  const effortLabel = (effort: ReasoningEffortSetting) => ({ default: m.admin_runtime_effort_default(), low: m.admin_runtime_effort_low(), medium: m.admin_runtime_effort_medium(), high: m.admin_runtime_effort_high() })[effort]
  const effort = (key: EffortKey, id: string, label: string, hint: string) => {
    const value = read(draft, key) as ReasoningEffortSetting, fallback = read(view.defaults, key) as ReasoningEffortSetting
    return <SettingRow id={id} label={label} hint={hint} scope="global" dirty={value !== read(view.config, key)} defaultLabel={effortLabel(fallback)}
      onReset={value !== fallback ? () => setDraft(current => write(current, key, fallback)) : undefined}
      control={<ToggleGroup id={id} type="single" size="sm" aria-label={label} aria-describedby={`${id}-hint`} className="gap-0.5 rounded-md bg-muted p-0.5"
        value={value} onValueChange={next => { if (next) setDraft(current => write(current, key, next)) }}>
        {EFFORTS.map(option => <ToggleGroupItem key={option} value={option}
          className="h-6 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">{effortLabel(option)}</ToggleGroupItem>)}
      </ToggleGroup>} />
  }
  const unit = {
    items: m.admin_runtime_unit_items(), replies: m.admin_runtime_unit_replies(), seconds: m.admin_runtime_unit_seconds(),
    minutes: m.admin_runtime_unit_minutes(), times: m.admin_runtime_unit_times(), characters: m.admin_runtime_unit_characters(),
  }
  const advancedChanged = ADVANCED_KEYS.filter(key => read(draft, key) !== read(view.defaults, key)).length
  const claimLimitsConcurrency = draft.tasks.claimBatchSize < Math.max(draft.tasks.startConcurrency, draft.tasks.pollConcurrency)
  const effectiveInterval = Math.max(draft.tasks.pollIntervalSeconds, SCHEDULER_TICK_SECONDS)
  const checksPerSecond = Math.round((ESTIMATE_TASKS / effectiveInterval) * 10) / 10

  return <form className="grid max-w-4xl gap-7" onSubmit={event => { event.preventDefault(); submit() }}>
    <fieldset disabled={pending} className="grid min-w-0 gap-7">
      <Section title={m.admin_runtime_section_chat()} hint={m.admin_runtime_section_chat_hint()}>
        <NumberSetting id="chat-runs" label={m.admin_runtime_chat_runs()} hint={m.admin_runtime_chat_runs_hint()} scope="replica"
          limits={LIMITS.chatMaxConcurrentRuns} suffix={unit.replies} largeStep={8} {...field('chat.maxConcurrentRuns')} />
        <NumberSetting id="free-chat-runs" label={m.admin_runtime_free_chat_runs()} hint={m.admin_runtime_free_chat_runs_hint()} scope="global"
          limits={LIMITS.freeChatRunsPerAccount} suffix={unit.replies} {...field('chat.freeChatRunsPerAccount')} />
        <NumberSetting id="agent-runs" label={m.admin_runtime_agent_runs()} hint={m.admin_runtime_agent_runs_hint()} scope="global"
          limits={LIMITS.freeChatRunsPerAccount} suffix={unit.replies} {...field('chat.agentRunsPerAccount')} />
        <NumberSetting id="platform-concurrency" label={m.admin_runtime_platform_concurrency()} hint={m.admin_runtime_platform_concurrency_hint()} scope="global"
          limits={LIMITS.modelConcurrency} suffix={unit.items} largeStep={8} {...field('platformModel.concurrency')} />
        <NumberSetting id="platform-waiting" label={m.admin_runtime_platform_waiting()} hint={m.admin_runtime_platform_waiting_hint()} scope="global"
          limits={LIMITS.modelMaxWaiting} suffix={unit.items} step={8} largeStep={64} {...field('platformModel.maxWaiting')} />
        <NumberSetting id="user-concurrency" label={m.admin_runtime_user_concurrency()} hint={m.admin_runtime_user_concurrency_hint()} scope="replica"
          limits={LIMITS.userModelConcurrency} suffix={unit.items} {...field('userModel.concurrency')} />
        <NumberSetting id="user-waiting" label={m.admin_runtime_user_waiting()} hint={m.admin_runtime_user_waiting_hint()} scope="replica"
          limits={LIMITS.modelMaxWaiting} suffix={unit.items} step={8} largeStep={64} {...field('userModel.maxWaiting')} />
      </Section>

      <Section title={m.admin_runtime_section_tasks()} hint={m.admin_runtime_section_tasks_hint()}>
        <SettingRow id="start-on-create" label={m.admin_runtime_start_on_create()} hint={m.admin_runtime_start_on_create_hint()} scope="replica"
          dirty={draft.tasks.startOnCreate !== view.config.tasks.startOnCreate}
          defaultLabel={view.defaults.tasks.startOnCreate ? m.admin_runtime_on() : m.admin_runtime_off()}
          onReset={draft.tasks.startOnCreate !== view.defaults.tasks.startOnCreate ? () => setDraft(current => write(current, 'tasks.startOnCreate', view.defaults.tasks.startOnCreate)) : undefined}
          control={<Switch id="start-on-create" aria-describedby="start-on-create-hint" checked={draft.tasks.startOnCreate}
            onCheckedChange={checked => setDraft(current => write(current, 'tasks.startOnCreate', checked))} />} />
        <NumberSetting id="start-concurrency" label={m.admin_runtime_start_concurrency()} hint={m.admin_runtime_start_concurrency_hint()} scope="replica"
          limits={LIMITS.taskConcurrency} suffix={unit.items} largeStep={8} {...field('tasks.startConcurrency')} />
        <NumberSetting id="poll-concurrency" label={m.admin_runtime_poll_concurrency()} hint={m.admin_runtime_poll_concurrency_hint()} scope="replica"
          limits={LIMITS.taskConcurrency} suffix={unit.items} largeStep={8} {...field('tasks.pollConcurrency')} />
        <NumberSetting id="poll-interval" label={m.admin_runtime_poll_interval()} hint={m.admin_runtime_poll_interval_hint()} scope="task"
          limits={LIMITS.taskPollIntervalSeconds} suffix={unit.seconds} largeStep={10} {...field('tasks.pollIntervalSeconds')}
          detail={<div className="grid gap-2">
            {/* A segmented track: the presets read as one choice, the active one lifted on the background. */}
            <ToggleGroup type="single" size="sm" aria-label={m.admin_runtime_poll_interval_presets()} className="gap-0.5 rounded-md bg-muted p-0.5"
              value={POLL_PRESETS.includes(draft.tasks.pollIntervalSeconds) ? String(draft.tasks.pollIntervalSeconds) : ''}
              onValueChange={value => { if (value) setDraft(current => write(current, 'tasks.pollIntervalSeconds', Number(value))) }}>
              {POLL_PRESETS.map(seconds => <ToggleGroupItem key={seconds} value={String(seconds)}
                className="h-6 px-2.5 text-xs font-normal text-muted-foreground tabular-nums data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">{seconds}{unit.seconds}</ToggleGroupItem>)}
            </ToggleGroup>
            <p className="m-0 text-xs text-muted-foreground tabular-nums">{m.admin_runtime_poll_interval_estimate({ count: ESTIMATE_TASKS, rate: checksPerSecond })}</p>
          </div>} />
        <NumberSetting id="poll-max-interval" label={m.admin_runtime_poll_max_interval()} hint={m.admin_runtime_poll_max_interval_hint()} scope="task"
          limits={LIMITS.taskPollMaxIntervalSeconds} suffix={unit.seconds} step={10} largeStep={60} {...field('tasks.pollMaxIntervalSeconds')}
          error={pollCeilingInvalid ? m.admin_runtime_poll_max_interval_invalid() : undefined} />
      </Section>

      <Section title={m.admin_runtime_section_agent()} hint={m.admin_runtime_section_agent_hint()}>
        {effort('agent.turnReasoningEffort', 'agent-turn-effort', m.admin_runtime_agent_turn_effort(), m.admin_runtime_agent_turn_effort_hint())}
        {effort('agent.chainReasoningEffort', 'agent-chain-effort', m.admin_runtime_agent_chain_effort(), m.admin_runtime_agent_chain_effort_hint())}
      </Section>

      <Collapsible defaultOpen={advancedChanged > 0} className="grid gap-3">
        <CollapsibleTrigger className="group flex w-fit items-center gap-2 rounded-md px-1 py-1 text-sm font-semibold hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
          <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
          {m.admin_runtime_section_advanced()}
          <span className="text-xs font-normal text-muted-foreground">{advancedChanged > 0 ? m.admin_runtime_advanced_changed({ count: advancedChanged }) : m.admin_runtime_section_advanced_hint()}</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="grid divide-y divide-border rounded-md border border-border">
            <NumberSetting id="claim-batch" label={m.admin_runtime_claim_batch()} hint={m.admin_runtime_claim_batch_hint()} scope="replica"
              limits={LIMITS.taskClaimBatchSize} suffix={unit.items} largeStep={16} {...field('tasks.claimBatchSize')}
              warning={claimLimitsConcurrency ? m.admin_runtime_claim_batch_warning() : undefined} />
            <NumberSetting id="retries" label={m.admin_runtime_retries()} hint={m.admin_runtime_retries_hint()} scope="task"
              limits={LIMITS.taskProviderErrorMaxRetries} suffix={unit.times} {...field('tasks.providerErrorMaxRetries')} />
            <MinutesSetting id="max-running" label={m.admin_runtime_max_running()} hint={m.admin_runtime_max_running_hint()} m={m}
              suffix={unit.minutes} {...field('tasks.maxRunningSeconds')} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </fieldset>

    <div className="sticky bottom-0 z-10 -mx-6 grid gap-2 border-t border-border bg-surface-container-lowest px-6 py-3 max-md:-mx-4 max-md:px-4">
      {failure || (dirty && !parsed.success) ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        {conflict ? m.admin_runtime_conflict() : failure ? getErrorMessage(failure) : m.admin_runtime_invalid()}
        {conflict ? <Button type="button" size="sm" variant="outline" onClick={onReload}>{m.admin_runtime_reload()}</Button> : null}
      </div> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-0.5">
          <span aria-live="polite" className={cn('text-sm', dirty ? 'font-medium text-foreground' : 'text-muted-foreground')}>
            {dirty ? m.admin_runtime_unsaved_count({ count: dirtyKeys.length }) : m.admin_runtime_all_saved()}
          </span>
          {/* Where the values come from, next to when a save takes effect: both are about the saved state. */}
          <span className="text-xs text-muted-foreground">
            {[view.source === 'database' ? m.admin_runtime_source_database() : m.admin_runtime_source_env(),
              view.updatedAt && view.source === 'database' ? m.admin_runtime_updated({ time: formatDateTime(view.updatedAt, locale) }) : '',
              m.admin_runtime_propagation({ seconds: view.propagationSeconds })].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {view.source === 'database' ? <Button type="button" variant="ghost" disabled={pending} onClick={() => setRestoreOpen(true)}>
            <RotateCcw aria-hidden="true" />{m.admin_runtime_restore_all()}
          </Button> : null}
          <Button type="button" variant="ghost" disabled={!dirty || pending} onClick={() => { setDraft(structuredClone(view.config)); save.reset() }}>{m.admin_runtime_discard()}</Button>
          <HoverTooltip label={m.admin_runtime_save_shortcut()} disabled={!canSave}>
            <Button type="submit" disabled={!canSave}>
              {save.isPending ? <><Loader2 aria-hidden="true" className="animate-spin" />{m.admin_runtime_saving()}</> : m.admin_runtime_save()}
            </Button>
          </HoverTooltip>
        </div>
      </div>
    </div>

    <AlertDialog open={restoreOpen} onOpenChange={open => { if (!restore.isPending) setRestoreOpen(open) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.admin_runtime_restore_title()}</AlertDialogTitle>
          <AlertDialogDescription>{m.admin_runtime_restore_description()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={restore.isPending}>{m.admin_runtime_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={restore.isPending} onClick={event => { event.preventDefault(); restore.mutate() }}>
            {restore.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.admin_runtime_restore_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <UnsavedKnowledgeGuard dirty={dirty && !pending} closing={false} description={m.admin_runtime_unsaved_leave()}
      {...(canSave ? { save: () => save.mutateAsync().then(() => true, () => false) } : {})}
      discard={() => setDraft(structuredClone(view.config))} stay={() => undefined} />
  </form>
}

function Section({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return <section className="grid gap-3">
    <div className="grid gap-1"><h2 className="m-0 text-sm font-semibold">{title}</h2><p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{hint}</p></div>
    <div className="grid divide-y divide-border rounded-md border border-border">{children}</div>
  </section>
}

function ScopeTag({ scope }: { scope: Scope }) {
  const m = useMessages()
  const label = { replica: m.admin_runtime_scope_replica(), global: m.admin_runtime_scope_global(), task: m.admin_runtime_scope_task() }[scope]
  const hint = { replica: m.admin_runtime_scope_replica_hint(), global: m.admin_runtime_scope_global_hint(), task: m.admin_runtime_scope_task_hint() }[scope]
  return <HoverTooltip label={hint}>
    <span tabIndex={0} className="rounded-sm bg-muted px-1.5 py-0.5 text-micro text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)">{label}</span>
  </HoverTooltip>
}

interface SettingRowProps {
  id: string
  label: string
  hint: string
  scope: Scope
  dirty: boolean
  defaultLabel: string
  control: ReactNode
  /** Present only when the value differs from the environment default. */
  onReset?: (() => void) | undefined
  detail?: ReactNode
  warning?: string | undefined
  error?: string | undefined
}

/** One setting: what it controls on the left, the control and a way back to the default on the right. */
function SettingRow({ id, label, hint, scope, dirty, defaultLabel, control, onReset, detail, warning, error }: SettingRowProps) {
  const m = useMessages()
  return <div className="grid gap-x-8 gap-y-3 px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
    <div className="grid min-w-0 gap-1">
      <div className="flex min-h-5 flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm text-foreground">{label}</label>
        <ScopeTag scope={scope} />
        {dirty ? <span className="flex items-center gap-1 text-xs text-warning"><span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />{m.admin_runtime_unsaved()}</span> : null}
      </div>
      <p id={`${id}-hint`} className="m-0 max-w-xl text-xs leading-5 text-muted-foreground">{hint}</p>
      {detail}
      {warning ? <p className="m-0 text-xs leading-5 text-warning">{warning}</p> : null}
      {error ? <p id={`${id}-error`} className="m-0 text-xs leading-5 text-destructive">{error}</p> : null}
    </div>
    <div className="flex items-center gap-1 sm:justify-end">
      {control}
      {/* A fixed slot, so rows keep their alignment whether or not a value can be reset. */}
      <span className="flex size-8 items-center justify-center">
        {onReset ? <HoverTooltip label={m.admin_runtime_reset_field({ value: defaultLabel })}>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={m.admin_runtime_reset_field({ value: defaultLabel })} onClick={onReset}><RotateCcw aria-hidden="true" /></Button>
        </HoverTooltip> : null}
      </span>
    </div>
  </div>
}

interface NumberSettingProps {
  id: string
  label: string
  hint: string
  scope: Scope
  limits: { min: number; max: number }
  suffix: string
  step?: number
  largeStep?: number
  value: number
  saved: number
  fallback: number
  onChange(value: number): void
  detail?: ReactNode
  warning?: string | undefined
  error?: string | undefined
}

function NumberSetting({ id, label, hint, scope, limits, suffix, step, largeStep, value, saved, fallback, onChange, detail, warning, error }: NumberSettingProps) {
  return <SettingRow id={id} label={label} hint={hint} scope={scope} dirty={value !== saved} defaultLabel={`${fallback}${suffix}`}
    onReset={value !== fallback ? () => onChange(fallback) : undefined} detail={detail} warning={warning} error={error}
    control={<NumberStepper id={id} ariaLabel={label} className="w-36" min={limits.min} max={limits.max}
      {...(step ? { step } : {})} {...(largeStep ? { largeStep } : {})}
      suffix={suffix || undefined} value={value} onChange={next => onChange(next ?? limits.min)} />} />
}

/** Long durations are entered in minutes and echoed in hours, but stored in seconds. */
function MinutesSetting({ id, label, hint, m, suffix, value, saved, fallback, onChange }: {
  id: string; label: string; hint: string; m: WebMessages; suffix: string; value: number; saved: number; fallback: number; onChange(value: number): void
}) {
  const minutes = Math.round(value / 60)
  const hours = Math.floor(minutes / 60), rest = minutes % 60
  const echo = rest ? m.admin_runtime_hours_minutes({ hours, minutes: rest }) : m.admin_runtime_hours({ hours })
  return <SettingRow id={id} label={label} hint={hint} scope="task" dirty={value !== saved} defaultLabel={`${Math.round(fallback / 60)}${suffix}`}
    onReset={value !== fallback ? () => onChange(fallback) : undefined}
    detail={minutes >= 60 ? <p className="m-0 text-xs text-muted-foreground">{echo}</p> : undefined}
    control={<NumberStepper id={id} ariaLabel={label} className="w-36" min={LIMITS.taskMaxRunningSeconds.min / 60} max={LIMITS.taskMaxRunningSeconds.max / 60}
      step={30} largeStep={120} suffix={suffix || undefined} value={minutes} onChange={next => onChange((next ?? LIMITS.taskMaxRunningSeconds.min / 60) * 60)} />} />
}
