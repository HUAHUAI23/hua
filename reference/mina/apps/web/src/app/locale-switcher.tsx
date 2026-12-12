import { SelectField } from '@mina/ui/components/select-field'
import { Languages } from 'lucide-react'
import { minaLocales, normalizeLocale } from '@mina/i18n'
import type { MinaLocale } from '@mina/i18n'
import { cn } from '@mina/ui/lib/utils'
import { useI18n, useMessages } from './i18n-provider'

const localeLabelByLocale: Record<MinaLocale, string> = {
  en: 'English',
  'zh-Hans': '简体中文',
}

interface LocaleSwitcherProps {
  className?: string
  compact?: boolean
}

export function LocaleSwitcher({ className, compact = false }: LocaleSwitcherProps) {
  const { locale, setLocale } = useI18n()
  const m = useMessages()

  return (
    <label
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-caption text-muted-foreground transition-colors',
        'hover:bg-accent hover:text-foreground focus-within:bg-accent focus-within:text-foreground',
        className,
      )}
    >
      <Languages aria-hidden="true" size={15} />
      <span className={compact ? 'sr-only' : 'max-md:sr-only'}>{m.locale_switcher_label()}</span>
      <SelectField
        aria-label={m.locale_switcher_label()}
        className="min-w-0 appearance-none border-0 bg-transparent text-foreground outline-0"
        onValueChange={(nextValue) => {
          const nextLocale = normalizeLocale(nextValue)
          if (nextLocale) {
            setLocale(nextLocale)
          }
        }}
        value={String(locale)}
        options={[...minaLocales.map((option) => ({ value: String(option), label: localeLabelByLocale[option] }))]}
      />
    </label>
  )
}
