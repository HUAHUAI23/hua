/** Account defaults link to AI assistant settings; connections only describe availability. */
import { Link } from '@tanstack/react-router'
import { Sparkles } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { useMessages } from '../../../app/i18n-provider'
import { useModelPreferences } from '../../language-models/hooks/use-language-models'

export type LanguageModelUse = 'canvas' | 'script'
export function LanguageModelButton({ use }: { use: LanguageModelUse }) {
  const m = useMessages()
  const data = useModelPreferences().data
  const effective = data?.effective[use === 'script' ? 'script' : 'assistant']
  const name = data?.items.find(item => item.id === effective?.model)?.displayName ?? effective?.model ?? m.model_defaults_unset()
  return <HoverTooltip label={m.model_defaults_configure()}>
    <Button asChild variant="ghost" className="max-w-56 gap-1.5 px-2 text-foreground-secondary hover:text-foreground">
      <Link aria-label={`${m.llm_shortcut_label()} · ${name}`} to="/account/agent">
        <Sparkles aria-hidden className="size-4 shrink-0" />
        <span className="max-sm:sr-only">{m.llm_shortcut_label()}</span>
        <span className="truncate text-muted-foreground max-md:sr-only">{name}</span>
      </Link>
    </Button>
  </HoverTooltip>
}
