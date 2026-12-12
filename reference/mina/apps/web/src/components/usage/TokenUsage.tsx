import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../app/i18n-provider'

/** 12.3k, the way a glance reads a token count. */
export const compactTokenCount = (value: number): string =>
  value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)

/**
 * What one turn cost, in tokens. Shown to everyone who sees the conversation — the prompts and
 * models behind it may stay hidden, the cost is the author's to know. Hovering explains the split
 * between what was sent and what came back.
 */
export function TokenUsage({ total, input, output, cached, className, hint = true }: {
  total: number
  input?: number | undefined
  output?: number | undefined
  cached?: number | undefined
  className?: string
  /** false shows the count alone, for surfaces that keep their summary rows free of hover text. */
  hint?: boolean
}) {
  const m = useMessages()
  if (!(total > 0)) return null
  const parts = [
    input !== undefined ? m.usage_tokens_input({ count: compactTokenCount(input) }) : '',
    output !== undefined ? m.usage_tokens_output({ count: compactTokenCount(output) }) : '',
    cached ? m.usage_tokens_cached({ count: compactTokenCount(cached) }) : '',
  ].filter(Boolean)
  const label = m.usage_tokens_total({ count: compactTokenCount(total) })
  if (!hint) return <span className={cn('ml-auto flex-none tabular-nums text-foreground-quaternary', className)} data-token-usage={total}>{label}</span>
  return <HoverTooltip className={cn('ml-auto flex-none', className)}
    label={<span className="grid gap-0.5">
      <span className="font-medium">{m.usage_tokens_title({ count: total.toLocaleString() })}</span>
      {parts.length ? <span>{parts.join(' · ')}</span> : null}
      <span className="opacity-70">{m.usage_tokens_hint()}</span>
    </span>}>
    <span className="tabular-nums text-foreground-quaternary" data-token-usage={total}>{label}</span>
  </HoverTooltip>
}
