import { cn } from '@mina/ui/lib/utils'
import { useI18n } from './i18n-provider'

const englishStyleByVariant = {
  home: 'text-[15px] tracking-[0.22em]',
  workspace: 'text-caption tracking-widest',
  auth: 'text-lg tracking-[0.28em]',
  'auth-mobile': 'text-sm tracking-[0.24em]',
}

/** Chinese has its own wordmark rhythm; English retains the original MINA styling. */
export function BrandWordmark({ className, variant = 'home' }: { className?: string; variant?: keyof typeof englishStyleByVariant }) {
  const { locale, messages: m } = useI18n()
  const isChinese = locale === 'zh-Hans'
  const compact = variant === 'workspace' || variant === 'auth-mobile'

  return (
    <span
      className={cn(
        'inline-block shrink-0 whitespace-nowrap font-sans font-semibold',
        isChinese
          ? [compact ? 'text-base' : 'text-xl', 'leading-tight tracking-[0.12em]']
          : englishStyleByVariant[variant],
        className,
      )}
      data-slot="brand-wordmark"
      lang={locale}
    >
      {m.app_brand_name().toUpperCase()}
      {!isChinese && variant === 'auth' ? <span aria-hidden="true" className="ml-3 inline-block size-1.5 rounded-full bg-white/65 align-middle" /> : null}
    </span>
  )
}
