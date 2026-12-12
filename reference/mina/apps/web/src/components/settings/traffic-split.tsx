/**
 * How traffic is shared between AI channels, shown and edited the same way for the platform's
 * channels and an account's own connections. Weights are relative numbers; everything a person
 * reads is the resulting percentage, and 0 is spelled "standby".
 */
import { useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { cn } from '@mina/ui/lib/utils'
import { DEFAULT_ROUTE_WEIGHT, ROUTE_WEIGHT_MAX } from '@mina/contracts/schemas/ai-routing'
import { useMessages } from '../../app/i18n-provider'
import { getErrorMessage } from '../../lib/http'
import { NumberStepper } from '../form/NumberStepper'

const TONES = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-4', 'bg-chart-5'] as const

/** One colour per channel, stable by position, so a channel keeps its colour across bar and list. */
export const channelTone = (index: number): string => TONES[index % TONES.length]!

export interface SplitMember {
  id: string
  name: string
  /** One quiet line under the name: an address, a provider, a key preview. */
  detail?: ReactNode
  /** Colour position, usually the member's index in its full list. */
  tone: number
}

/** Integer percentages that add up to 100 (largest remainder), so a legend never reads 99% or 101%. */
export const sharePercents = (weights: readonly number[]): number[] => {
  const total = weights.reduce((sum, weight) => sum + Math.max(0, weight), 0)
  if (!total) return weights.map(() => 0)
  const exact = weights.map(weight => Math.max(0, weight) / total * 100)
  const floors = exact.map(Math.floor)
  let remainder = 100 - floors.reduce((sum, value) => sum + value, 0)
  const order = exact.map((value, index) => ({ index, fraction: value - Math.floor(value) })).sort((a, b) => b.fraction - a.fraction)
  for (const { index } of order) {
    if (remainder <= 0) break
    if (weights[index]! > 0) { floors[index]! += 1; remainder -= 1 }
  }
  return floors
}

export function TrafficSplitBar({ members, weights, className }: { members: readonly SplitMember[]; weights: Readonly<Record<string, number>>; className?: string }) {
  const m = useMessages()
  const shares = sharePercents(members.map(member => weights[member.id] ?? 0))
  const summary = members.map((member, index) => `${member.name} ${shares[index] ? `${shares[index]}%` : m.ai_split_standby()}`).join(', ')
  return <div role="img" aria-label={m.ai_split_bar_label({ summary })} className={cn('flex h-1.5 w-full min-w-0 gap-px overflow-hidden rounded-full bg-muted', className)}>
    {members.map((member, index) => shares[index] ? <span key={member.id} className={cn('h-full first:rounded-l-full last:rounded-r-full transition-[width] duration-200 motion-reduce:transition-none', channelTone(member.tone))} style={{ width: `${shares[index]}%` }} /> : null)}
  </div>
}

export function TrafficSplitLegend({ members, weights, className }: { members: readonly SplitMember[]; weights: Readonly<Record<string, number>>; className?: string }) {
  const m = useMessages()
  const shares = sharePercents(members.map(member => weights[member.id] ?? 0))
  return <ul className={cn('m-0 flex min-w-0 list-none flex-wrap gap-x-3 gap-y-1 p-0 text-xs text-muted-foreground', className)}>
    {members.map((member, index) => <li key={member.id} className="flex min-w-0 items-center gap-1.5">
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', shares[index] ? channelTone(member.tone) : 'bg-foreground-faint')} />
      <span className="max-w-40 truncate">{member.name}</span>
      <span className="tabular-nums text-foreground-secondary">{shares[index] ? `${shares[index]}%` : m.ai_split_standby()}</span>
    </li>)}
  </ul>
}

/** Rows of weights with the resulting percentages beside them and above them, updated as you type. */
export function TrafficSplitEditor({ members, value, onChange }: {
  members: readonly SplitMember[]
  value: Readonly<Record<string, number>>
  onChange(value: Record<string, number>): void
}) {
  const m = useMessages()
  const weights = members.map(member => value[member.id] ?? 0)
  const shares = sharePercents(weights)
  const allStandby = members.length > 1 && weights.every(weight => weight <= 0)
  return <div className="grid gap-3">
    <div className="flex items-center gap-3">
      <TrafficSplitBar members={members} weights={value} className="flex-1" />
      <Button type="button" size="xs" variant="ghost" className="shrink-0 text-muted-foreground" disabled={members.length < 2}
        onClick={() => onChange(Object.fromEntries(members.map(member => [member.id, DEFAULT_ROUTE_WEIGHT])))}>{m.ai_split_even()}</Button>
    </div>
    <ul className="m-0 grid list-none gap-1 p-0">
      {members.map((member, index) => <li key={member.id} className="grid grid-cols-[minmax(0,1fr)_auto_3.5rem] items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent">
        <div className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden className={cn('size-2 shrink-0 rounded-full', shares[index] ? channelTone(member.tone) : 'bg-foreground-faint')} />
          <div className="min-w-0">
            <p className="m-0 truncate text-sm">{member.name}</p>
            {member.detail ? <p className="m-0 truncate text-xs text-muted-foreground">{member.detail}</p> : null}
          </div>
        </div>
        <NumberStepper ariaLabel={m.ai_split_weight_label({ name: member.name })} className="w-32" min={0} max={ROUTE_WEIGHT_MAX} step={10} largeStep={100}
          value={weights[index]} onChange={next => onChange({ ...value, [member.id]: next ?? 0 })} />
        <span className={cn('text-right text-sm tabular-nums', shares[index] ? 'text-foreground' : 'text-muted-foreground')}>
          {shares[index] ? `${shares[index]}%` : m.ai_split_standby()}
        </span>
      </li>)}
    </ul>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{allStandby ? m.ai_split_all_standby() : m.ai_split_hint()}</p>
  </div>
}

/** The split editor in a dialog: edit locally, save once. `onReset` offers a way back to defaults. */
export function TrafficSplitDialog({ title, description, members, initial, onClose, onSave, onReset, resetLabel }: {
  title: string
  description: string
  members: readonly SplitMember[]
  initial: Readonly<Record<string, number>>
  onClose(): void
  onSave(weights: Record<string, number>): Promise<unknown>
  onReset?: () => Promise<unknown>
  resetLabel?: string
}) {
  const m = useMessages()
  const [value, setValue] = useState<Record<string, number>>(() => Object.fromEntries(members.map(member => [member.id, initial[member.id] ?? 0])))
  const [busy, setBusy] = useState<'save' | 'reset'>()
  const [error, setError] = useState('')
  const changed = members.some(member => (value[member.id] ?? 0) !== (initial[member.id] ?? 0))
  const run = async (kind: 'save' | 'reset', action: () => Promise<unknown>) => {
    setBusy(kind); setError('')
    try { await action(); onClose() } catch (failure) { setError(getErrorMessage(failure)) } finally { setBusy(undefined) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[560px]" showCloseButton={!busy}>
      <DialogHeader className="px-5 pt-5 pb-4">
        <DialogTitle className="text-base">{title}</DialogTitle>
        <DialogDescription className="leading-6">{description}</DialogDescription>
      </DialogHeader>
      <div className="border-t border-border px-3 py-4"><TrafficSplitEditor members={members} value={value} onChange={setValue} /></div>
      {error ? <p role="alert" className="mx-5 mb-3 rounded-md bg-destructive/5 p-3 text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
        {onReset ? <Button type="button" variant="link" className="h-8 px-0 text-muted-foreground" disabled={!!busy} onClick={() => void run('reset', onReset)}>
          {busy === 'reset' ? <Loader2 className="animate-spin" size={14} /> : null}{resetLabel}
        </Button> : <span />}
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" disabled={!!busy} onClick={onClose}>{m.settings_cancel()}</Button>
          <Button type="button" disabled={!!busy || !changed} onClick={() => void run('save', () => onSave(value))}>
            {busy === 'save' ? <Loader2 className="animate-spin" size={16} /> : null}{m.settings_save()}
          </Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
}
