import type { StoryboardContinuation } from '@mina/contracts/modules/series/storyboard-protocol'
import { Input } from '@mina/ui/components/input'
import { Switch } from '@mina/ui/components/switch'
import { useId } from 'react'

import { useMessages } from '../../../../app/i18n-provider'

interface ContinuationFieldProps {
  /** The storyboard's shots in order, by id and the number they show. */
  shots: readonly { shotId?: string | undefined; index: number }[]
  shotId: string
  /** What the shot continues as edited: undefined when it continues none. */
  value: StoryboardContinuation | undefined
  /** null makes the shot a cut. */
  onChange(next: StoryboardContinuation | null): void
}

/**
 * Whether a shot continues the shot before it, that shot's last frame as its image 1 (docs/design/agent-plaza/39, 40):
 * the storyboard's `接续:` line, set without writing it. On names the shot right before; a line naming
 * another earlier shot stays as written until switched off.
 */
export function ContinuationField({ shots, shotId, value, onChange }: ContinuationFieldProps) {
  const m = useMessages()
  const id = useId()
  const position = shots.findIndex(shot => shot.shotId === shotId)
  const previous = position > 0 ? shots[position - 1] : undefined
  const named = value ? shots.find(shot => shot.shotId === value.shotId) : undefined
  if (!previous?.shotId && !value) return null
  return <div className="grid gap-2">
    <div className="flex min-w-0 items-center gap-2">
      <Switch id={id} size="sm" checked={Boolean(value)} disabled={!previous?.shotId && !value}
        onCheckedChange={checked => onChange(checked && previous?.shotId ? { shotId: previous.shotId } : null)} />
      <label htmlFor={id} className="min-w-0 truncate text-xs text-foreground-secondary" title={m.shot_continuation_toggle_hint()}>
        {value && named && named.shotId !== previous?.shotId
          ? m.agent_production_shot_continues({ index: String(named.index) })
          : m.shot_continuation_toggle({ index: String(previous?.index ?? named?.index ?? '') })}
      </label>
    </div>
    {value ? <Input className="h-8 text-xs" aria-label={m.shot_continuation_basis()} placeholder={m.shot_continuation_basis()}
      value={value.basis ?? ''} onChange={event => onChange({ shotId: value.shotId, ...(event.target.value.trim() ? { basis: event.target.value } : {}) })} /> : null}
  </div>
}
