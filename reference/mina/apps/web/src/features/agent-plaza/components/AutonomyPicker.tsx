import type { AgentAutonomy, AgentToolPolicy } from '@mina/contracts/modules/agent-kernel'
import { Check, ChevronDown, ShieldCheck } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'

import { useMessages } from '../../../app/i18n-provider'
import { reviewPolicy, spendPolicy } from '../domain/tool-policy'
import { autonomyHint, autonomyLabel } from '../domain/agent-copy'

const LEVELS: readonly AgentAutonomy[] = ['auto', 'checkpoint', 'step']

/** How often the agent stops for the person. A choice of theirs, enforced by the server. */
export function AutonomyPicker({ value, policy, onChange, disabled = false }: { value: AgentAutonomy; policy?: AgentToolPolicy[] | undefined; onChange(value: AgentAutonomy): void; disabled?: boolean }) {
  const m = useMessages()
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="sm" disabled={disabled} aria-label={m.agent_autonomy_label()} className="min-w-0 gap-1 px-2 text-foreground-secondary hover:text-foreground">
        <ShieldCheck aria-hidden="true" className="size-3.5" />
        <span className="truncate">{autonomyLabel(m, value)}</span>
        <ChevronDown aria-hidden="true" className="size-3 opacity-70" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="w-72">
      {LEVELS.map(level => <DropdownMenuItem key={level} onSelect={() => onChange(level)} className="items-start gap-2 py-2">
        <Check aria-hidden="true" className={level === value ? 'mt-0.5 size-3.5 flex-none' : 'mt-0.5 size-3.5 flex-none opacity-0'} />
        <span className="grid min-w-0 gap-0.5">
          <span className="text-sm text-foreground">{autonomyLabel(m, level)}</span>
          <span className="text-xs leading-5 text-muted-foreground">{reviewPolicy(m, level, policy) || autonomyHint(m, level)} {level === value && policy ? spendPolicy(m, policy) : null}</span>
        </span>
      </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
}
