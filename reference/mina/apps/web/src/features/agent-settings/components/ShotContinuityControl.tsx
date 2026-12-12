import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mina/ui/components/select'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'

type Choice = 'inherit' | 'on' | 'off'

const choiceOf = (value: boolean | null | undefined): Choice => value === null || value === undefined ? 'inherit' : value ? 'on' : 'off'

/**
 * 镜头接续 for a project or canvas: follow the level above, on, or off (docs/design/agent-plaza/36).
 * Off means no shot continues another anywhere on the canvas, and the AI is not told it could.
 */
export function ShotContinuityControl({
  className,
  disabled = false,
  inherited,
  inheritsFromProject,
  onChange,
  value,
}: {
  className?: string
  disabled?: boolean
  /** What following resolves to right now. */
  inherited: boolean
  /** Whether a project sets what is followed; otherwise following means the default, on. */
  inheritsFromProject: boolean
  onChange(next: boolean | null): void
  value: boolean | null | undefined
}) {
  const m = useMessages()
  const followLabel = inheritsFromProject
    ? m.shot_continuity_follow({ state: inherited ? m.shot_continuity_on() : m.shot_continuity_off() })
    : m.shot_continuity_default()
  return (
    <Select disabled={disabled} onValueChange={(next) => onChange(next === 'inherit' ? null : next === 'on')} value={choiceOf(value)}>
      <SelectTrigger aria-label={m.shot_continuity_title()} className={cn('h-8 w-48 rounded-md bg-muted shadow-none', className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end" className="p-1" position="popper">
        <SelectItem className="text-sm" value="inherit">{followLabel}</SelectItem>
        <SelectItem className="text-sm" value="on">{m.shot_continuity_on()}</SelectItem>
        <SelectItem className="text-sm" value="off">{m.shot_continuity_off()}</SelectItem>
      </SelectContent>
    </Select>
  )
}
