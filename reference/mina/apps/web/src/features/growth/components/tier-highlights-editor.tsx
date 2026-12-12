import { useState } from 'react'
import { MEMBERSHIP_TIER_HIGHLIGHTS } from '@mina/contracts/modules/growth'
import { Check, Plus, X } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Toggle } from '@mina/ui/components/toggle'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import type { WebMessages } from '../../../lib/i18n-messages'

const presets = (m: WebMessages) => [
  m.membership_highlight_preset_network(),
  m.membership_highlight_preset_workflow(),
  m.membership_highlight_preset_courses(),
  m.membership_highlight_preset_methods(),
  m.membership_highlight_preset_support(),
]

/**
 * A tier's benefits: what the fee pays for beyond the own-key allowance. Common benefits are one
 * click away; anything else is typed, and every line stays editable in place.
 */
export function TierHighlightsEditor({ value, onChange }: { value: readonly string[]; onChange(next: string[]): void }) {
  const { messages: m } = useI18n()
  const [custom, setCustom] = useState('')
  const full = value.length >= MEMBERSHIP_TIER_HIGHLIGHTS.max
  const add = (text: string) => {
    const line = text.trim().slice(0, MEMBERSHIP_TIER_HIGHLIGHTS.length)
    if (!line || full || value.includes(line)) return
    onChange([...value, line])
  }
  const toggle = (text: string) => value.includes(text) ? onChange(value.filter(item => item !== text)) : add(text)
  const addCustom = () => { add(custom); setCustom('') }

  return <div className="grid gap-4">
    <div className="grid gap-2">
      <span className="text-xs text-foreground-secondary">{m.growth_admin_highlights_presets()}</span>
      <div className="flex flex-wrap gap-1.5">
        {presets(m).map(text => {
          const on = value.includes(text)
          return <Toggle key={text} variant="outline" size="sm" pressed={on} disabled={!on && full} onPressedChange={() => toggle(text)}
            className={cn('gap-1.5 text-xs font-normal', on ? 'border-input bg-accent text-foreground' : 'border-border text-foreground-secondary')}>
            {on ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" className="text-muted-foreground" />}{text}
          </Toggle>
        })}
      </div>
    </div>

    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-foreground-secondary">{m.growth_admin_highlights_title()}</span>
        <span className="text-xs tabular-nums text-muted-foreground">{m.growth_admin_highlights_count({ count: value.length, max: MEMBERSHIP_TIER_HIGHLIGHTS.max })}</span>
      </div>
      {value.length ? <ul className="m-0 grid list-none gap-1.5 p-0">
        {value.map((text, index) => <li key={index} className="flex items-center gap-2">
          <Check aria-hidden="true" className="size-3.5 shrink-0 text-foreground-secondary" />
          <Input className="h-8" value={text} maxLength={MEMBERSHIP_TIER_HIGHLIGHTS.length} aria-label={m.growth_admin_highlights_title()}
            onChange={event => onChange(value.map((item, at) => at === index ? event.target.value : item))} />
          <Button type="button" variant="ghost" size="icon-sm" aria-label={m.growth_admin_highlights_remove({ text })}
            onClick={() => onChange(value.filter((_, at) => at !== index))}><X aria-hidden="true" /></Button>
        </li>)}
      </ul> : <p className="m-0 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">{m.growth_admin_highlights_empty()}</p>}
      {!full ? <div className="flex items-center gap-2">
        <Input className="h-8" value={custom} maxLength={MEMBERSHIP_TIER_HIGHLIGHTS.length} placeholder={m.growth_admin_highlights_placeholder()}
          onChange={event => setCustom(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addCustom() } }} />
        <Button type="button" variant="outline" size="sm" className="h-8" disabled={!custom.trim()} onClick={addCustom}>
          <Plus aria-hidden="true" />{m.growth_admin_highlights_add()}
        </Button>
      </div> : null}
    </div>
  </div>
}
