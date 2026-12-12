import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mina/ui/components/select'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'

type Choice = 'inherit' | 'on' | 'off'

const choiceOf = (value: boolean | null | undefined): Choice => value === null || value === undefined ? 'inherit' : value ? 'on' : 'off'

/**
 * AI 质检 for a project or canvas: follow the level above, on, or off. Off means results written on
 * the canvas are not reviewed automatically; a review the person asks for still runs. While the
 * platform has it switched off, no layer can turn it on.
 */
export function QualityReviewControl({
  className,
  available,
  inherited,
  inheritsFromProject,
  onChange,
  value,
}: {
  className?: string
  /** Whether the platform offers AI quality review at all. */
  available: boolean
  /** What following resolves to right now. */
  inherited: boolean
  /** Whether a project sets what is followed; otherwise following means the default, on. */
  inheritsFromProject: boolean
  onChange(next: boolean | null): void
  value: boolean | null | undefined
}) {
  const m = useMessages()
  const followLabel = inheritsFromProject
    ? m.quality_review_follow({ state: inherited ? m.quality_review_on() : m.quality_review_off() })
    : m.quality_review_default()
  return (
    <Select disabled={!available} onValueChange={(next) => onChange(next === 'inherit' ? null : next === 'on')}
      value={available ? choiceOf(value) : 'off'}>
      <SelectTrigger aria-label={m.quality_review_switch_title()} className={cn('h-8 w-48 rounded-md bg-muted shadow-none', className)}
        title={available ? undefined : m.quality_review_platform_off()}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end" className="p-1" position="popper">
        <SelectItem className="text-sm" value="inherit">{followLabel}</SelectItem>
        <SelectItem className="text-sm" value="on">{m.quality_review_on()}</SelectItem>
        <SelectItem className="text-sm" value="off">{available ? m.quality_review_off() : m.quality_review_platform_off()}</SelectItem>
      </SelectContent>
    </Select>
  )
}
