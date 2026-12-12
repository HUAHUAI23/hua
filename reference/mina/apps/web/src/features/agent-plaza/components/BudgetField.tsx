import { useEffect, useState } from 'react'
import { Coins } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'

import { useI18n } from '../../../app/i18n-provider'
import { credits } from '../domain/agent-copy'

/** Optional platform-credit ceiling. BYOK usage never consumes this amount. */
export function BudgetField({ value, onChange, disabled = false, spent, reserved = 0 }: {
  value: number | undefined
  onChange(value: number | undefined): void
  disabled?: boolean
  spent?: number
  /** Estimated credits held by active work or unresolved model usage. */
  reserved?: number
}) {
  const { messages: m, locale } = useI18n()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value === undefined ? '' : String(value))
  useEffect(() => { if (!open) setDraft(value === undefined ? '' : String(value)) }, [open, value])
  const commit = () => {
    const parsed = Number(draft)
    onChange(draft.trim() && Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : undefined)
    setOpen(false)
  }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button variant="ghost" size="sm" disabled={disabled} aria-label={m.agent_budget_label()}
        className="min-w-0 gap-1 px-2 text-foreground-secondary hover:text-foreground">
        <Coins aria-hidden="true" className="size-3.5" />
        <span className="truncate tabular-nums">{value === undefined ? m.agent_budget_none()
          : spent === undefined ? m.agent_budget_value({ amount: credits(value, locale) }) : m.agent_budget_spent_reserved({ spent: credits(spent, locale), reserved: credits(reserved, locale), limit: credits(value, locale) })}</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" className="grid w-64 gap-2 p-3">
      <label className="text-xs text-muted-foreground" htmlFor="agent-budget-input">{m.agent_budget_label()}</label>
      <p className="m-0 text-xs text-muted-foreground">{m.agent_budget_optional_hint()}</p>
      <Input id="agent-budget-input" autoFocus inputMode="decimal" value={draft} placeholder={m.agent_budget_placeholder()} className="tabular-nums"
        onChange={event => setDraft(event.target.value.replace(/[^\d.]/g, ''))}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit() } }} />
      <div className="flex justify-end gap-1.5">
        {value !== undefined ? <Button size="sm" variant="ghost" onClick={() => { onChange(undefined); setOpen(false) }}>{m.agent_budget_clear()}</Button> : null}
        <Button size="sm" onClick={commit}>{m.agent_budget_set()}</Button>
      </div>
    </PopoverContent>
  </Popover>
}
