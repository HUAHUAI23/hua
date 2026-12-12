/**
 * 分集条（docs/design/script-episode-serial §5）。
 *
 * 常驻部分是进度与正在看的这一集；展开后是按集排列的网格：每格一个集号，
 * 状态点说明这一集在哪儿，悬停给出状态名。底部一行是自动连写。
 */
import { useState } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import type { ScriptAutoWrite } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { Toggle } from '@mina/ui/components/toggle'
import { cn } from '@mina/ui/lib/utils'
import * as uiMessages from '@mina/i18n/messages'

import { useMessages } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { getErrorMessage } from '../../../lib/http'
import { type CheckLocale } from '../domain/check-presentation'
import { autoWriteReach, episodeScopeMeter, type EpisodeProgressState, type EpisodeScope, type EpisodeScopeEntry } from '../domain/episode-scope'
import { PrimaryAction, QuietAction } from './revision-ui'
import { presetChipClassName } from './ScriptSyncDialog'

export interface EpisodeAutoWriteControl {
  /** The run on this stage, running or paused. */
  state?: Omit<ScriptAutoWrite, 'owner'> | undefined
  /** The cursor's step, to estimate how many generations a run takes. */
  step: number
  totalSteps: number
  /** Auto-write can start now: the stage is being written and nothing else is under way. */
  available: boolean
  onStart(toEpisode: number): Promise<unknown>
  onStop(): Promise<unknown>
}

interface EpisodeScopePickerProps {
  disabled?: boolean | undefined
  locale: CheckLocale
  onSelectEpisode(episode: number): void
  scope: EpisodeScope
  viewedEpisode?: number | undefined
  /** Adds episodes after the last one; absent while writing is in progress. */
  onAppend?: ((count: number) => Promise<unknown>) | undefined
  /** Episodes the stage this one follows has not adopted yet. */
  waiting?: { title: string; episodes: ReadonlySet<number> } | undefined
  autoWrite?: EpisodeAutoWriteControl | undefined
}

/** Solid: adopted. Ring: being written. Accent: waits for you. Faint: not written. */
const dotClassName: Record<EpisodeProgressState, string> = {
  adopted: 'bg-foreground-secondary',
  review: 'bg-foreground-secondary ring-2 ring-primary/35',
  writing: 'border border-foreground',
  confirm: 'bg-primary',
  pending: 'border border-foreground-quaternary/60',
}

export const episodeStateLabel = (m: ReturnType<typeof useMessages>, entry: Pick<EpisodeScopeEntry, 'state' | 'stale'>) => entry.stale
  ? m.script_episode_state_stale()
  : { adopted: m.script_episode_state_adopted(), review: m.script_episode_state_review(), writing: m.script_episode_state_writing(),
    confirm: m.script_episode_state_confirm(), pending: m.script_episode_state_pending() }[entry.state]

/** 已采用的集与游标上的这一集，读作一条连续的进度。 */
function ScopeMeter({ className, scope }: { className?: string; scope: EpisodeScope }) {
  const meter = episodeScopeMeter(scope)
  return (
    <span aria-hidden="true" className={cn('flex h-1.5 overflow-hidden rounded-full bg-border', className)}>
      <span className="bg-foreground-quaternary" style={{ width: `${meter.completed}%` }} />
      <span className="bg-primary" style={{ width: `${meter.current}%` }} />
    </span>
  )
}

export function EpisodeScopePicker({ autoWrite, disabled, locale, onAppend, onSelectEpisode, scope, viewedEpisode, waiting }: EpisodeScopePickerProps) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const waitingLabel = waiting ? m.script_upstream_waiting_episode({ title: waiting.title }) : ''
  // The first waiting episode from where the stage stands: everything before it can be written now.
  const readyThrough = waiting ? (() => {
    const from = scope.current?.from ?? 1
    const first = [...waiting.episodes].filter(episode => episode >= from).sort((a, b) => a - b)[0]
    return first === undefined ? undefined : first - 1
  })() : undefined
  const select = (episode: number) => { setOpen(false); onSelectEpisode(episode) }
  const viewed = viewedEpisode ?? scope.current?.from ?? 1

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button aria-label={m.script_episode_strip_label()} className="gap-2 px-2 font-normal" disabled={disabled} size="sm" variant="ghost">
          <ScopeMeter className="w-10 flex-none max-sm:hidden" scope={scope} />
          <span className="truncate text-xs tabular-nums">{uiMessages.ui_episode_of({ value1: viewed, value2: scope.totalEpisodes }, { locale })}</span>
          {autoWrite?.state?.status === 'running' ? <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-primary motion-safe:animate-pulse" /> : null}
          <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-84 gap-0 p-0">
        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <ScopeMeter className="flex-1" scope={scope} />
          <span className="flex-none text-xs tabular-nums text-muted-foreground">
            {uiMessages.ui_done({ value1: scope.completedEpisodes, value2: scope.totalEpisodes }, { locale })}
          </span>
        </div>
        {waiting && readyThrough !== undefined ? <p className="px-3 pb-1 text-xs text-muted-foreground" title={waitingLabel}>
          {readyThrough > 0 ? m.script_upstream_ready_through({ episode: readyThrough }) : waitingLabel}
        </p> : null}
        <div className="grid max-h-72 grid-cols-8 gap-1 overflow-y-auto p-2" role="list" aria-label={m.script_episode_strip_label()}>
          {scope.episodes.map(entry => {
            const waits = entry.state === 'pending' && Boolean(waiting?.episodes.has(entry.number))
            const current = entry.number === viewed
            return <button key={entry.number} role="listitem" type="button" onClick={() => select(entry.number)}
              aria-current={current ? 'true' : undefined}
              title={m.script_episode_cell({ episode: entry.number, state: waits ? waitingLabel : episodeStateLabel(m, entry) })}
              className={cn('relative h-7 min-w-7 rounded-md text-xs tabular-nums transition-colors hover:bg-accent',
                current ? 'bg-accent font-medium text-foreground' : entry.state === 'pending' ? 'text-foreground-quaternary' : 'text-foreground-secondary',
                waits && !current && 'border border-dashed border-border')}>
              {entry.number}
              <span aria-hidden="true" className={cn('absolute top-1 right-1 size-1 rounded-full', entry.stale ? 'bg-warning' : dotClassName[entry.state])} />
            </button>
          })}
        </div>
        {autoWrite && scope.current ? <AutoWriteRow control={autoWrite} scope={scope} /> : null}
        {onAppend ? <EpisodeAppendForm total={scope.totalEpisodes} onAppend={async count => { await onAppend(count); setOpen(false) }} /> : null}
      </PopoverContent>
    </Popover>
  )
}

/** 连写 [N] 集 · 到第 X 集 · 约 Y 次生成 — 开始；进行中只剩停止。 */
function AutoWriteRow({ control, scope }: { control: EpisodeAutoWriteControl; scope: EpisodeScope }) {
  const m = useMessages()
  const from = scope.current!.from
  const [count, setCount] = useState(Math.min(scope.defaultRun, scope.totalEpisodes - from + 1))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const state = control.state
  const act = async (action: () => Promise<unknown>) => {
    setPending(true); setError('')
    try { await action() } catch (failure) { setError(getErrorMessage(failure, m.script_workbench_action_failed())) } finally { setPending(false) }
  }
  if (state?.status === 'running') return <div className="flex min-h-11 items-center gap-2 border-t border-border px-3 py-1.5">
    <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-primary motion-safe:animate-pulse" />
    <span className="mr-auto min-w-0 truncate text-xs tabular-nums text-foreground-secondary">
      {m.script_auto_write_running({ from: state.from, to: state.toEpisode, episode: from })}
    </span>
    <QuietAction disabled={pending} onClick={() => void act(control.onStop)}>{m.script_auto_write_stop()}</QuietAction>
    {error ? <p role="alert" className="basis-full text-xs text-destructive">{error}</p> : null}
  </div>
  const reach = autoWriteReach({ count, cursorFrom: from, step: control.step, totalEpisodes: scope.totalEpisodes, totalSteps: control.totalSteps })
  return <div className="grid gap-1 border-t border-border px-3 py-2.5">
    <div className="flex items-center gap-2">
      <span className="flex-none text-xs text-foreground-secondary">{m.script_auto_write_label()}</span>
      <NumberStepper ariaLabel={m.script_auto_write_label()} className="w-24" min={1} max={scope.totalEpisodes - from + 1}
        suffix={m.script_episodes_count_unit()} value={count} onChange={value => setCount(value ?? 1)} disabled={pending} />
      <span className="mr-auto min-w-0 truncate text-xs tabular-nums text-muted-foreground">
        {m.script_auto_write_reach({ episode: reach.toEpisode, count: reach.generations })}
      </span>
      <PrimaryAction pending={pending} disabled={pending || !control.available} onClick={() => void act(() => control.onStart(reach.toEpisode))}>
        {state?.status === 'paused' ? m.script_auto_write_continue() : m.script_auto_write_start()}
      </PrimaryAction>
    </div>
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </div>
}

const APPEND_PRESETS = [5, 10, 20] as const

/** Inline, not a nested overlay: the picker's own popover is the surface. */
function EpisodeAppendForm({ total, onAppend }: { total: number; onAppend(count: number): Promise<void> }) {
  const m = useMessages()
  const [editing, setEditing] = useState(false)
  const [count, setCount] = useState(10)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    setPending(true); setError('')
    try { await onAppend(count); setEditing(false) } catch (failure) { setError(getErrorMessage(failure, m.script_workbench_action_failed())) } finally { setPending(false) }
  }
  if (!editing) return <div className="border-t border-border p-1.5">
    <Button variant="ghost" size="sm" className="w-full justify-start gap-2 px-2 font-normal text-muted-foreground hover:text-foreground" onClick={() => setEditing(true)}>
      <Plus aria-hidden="true" className="size-3.5" />{m.script_episodes_append()}
    </Button>
  </div>
  return <div className="grid gap-3 border-t border-border p-3">
    <div className="grid gap-0.5">
      <p className="text-sm font-medium">{m.script_episodes_append_title()}</p>
      <p className="text-xs leading-5 text-muted-foreground">{m.script_episodes_append_hint()}</p>
    </div>
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={m.script_episodes_append()}>
      {APPEND_PRESETS.map(preset => <Toggle key={preset} size="sm" variant="outline" className={cn(presetChipClassName, 'tabular-nums')} pressed={count === preset} onPressedChange={() => setCount(preset)}>+{preset}</Toggle>)}
      <NumberStepper ariaLabel={m.script_episodes_append_custom()} className="w-28" min={1} max={200} suffix={m.script_episodes_count_unit()} value={count} onChange={value => setCount(value ?? 1)} />
    </div>
    <div className="flex items-center gap-1.5">
      <span className="mr-auto text-xs tabular-nums text-muted-foreground">{m.script_episodes_append_total({ from: total, to: total + count })}</span>
      <QuietAction disabled={pending} onClick={() => setEditing(false)}>{m.script_revision_cancel()}</QuietAction>
      <PrimaryAction pending={pending} disabled={pending} onClick={() => void submit()}>{m.script_episodes_append_confirm({ count })}</PrimaryAction>
    </div>
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </div>
}
