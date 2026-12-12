import { ArrowRight, Clapperboard, X } from 'lucide-react'

import { cn } from '@mina/ui/lib/utils'

/**
 * The campaign banner, cut in two like the poster's action: an ink capsule that is the action
 * itself, with an embossed inner edge, a tinted seal and an arrow that nudges once on arrival;
 * and a paper end holding the close control. One floating surface (hairline + `shadow-floating`) in
 * product tokens, so ink is near-black in light and cream in dark. Width stays readable and long
 * copy wraps.
 */
export function WorkspacePromotionBanner({ label, onAction, onDismiss, closeLabel, className }: {
  label: string
  onAction(): void
  onDismiss?: (() => void) | undefined
  closeLabel?: string | undefined
  className?: string | undefined
}) {
  return <aside data-slot="workspace-promotion-banner"
    className={cn('mina-promo-banner pointer-events-auto inline-flex w-fit min-w-[min(18rem,calc(100vw-1rem))] max-w-[min(38rem,calc(100vw-1rem))] items-center gap-1 rounded-full border border-border bg-popover p-1 text-popover-foreground shadow-floating', className)}>
    <button type="button" onClick={onAction}
      className="group/promotion relative flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 whitespace-normal rounded-full bg-foreground py-1.5 pl-1.5 pr-5 text-left text-background outline-none transition-colors hover:bg-foreground/90 focus-visible:ring-2 focus-visible:ring-(--ring-soft)">
      <span aria-hidden="true" className="pointer-events-none absolute inset-[3px] rounded-full border border-background/15" />
      <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-background/12 text-background/90 transition-transform duration-500 group-hover/promotion:rotate-[-8deg]">
        <Clapperboard className="size-4" />
      </span>
      <span className="min-w-0 flex-1 break-words text-sm font-medium leading-5 tracking-[0.06em]">{label}</span>
      <ArrowRight aria-hidden="true" className="mina-promo-nudge size-4 shrink-0 text-background/70 transition-[color,transform] duration-300 group-hover/promotion:translate-x-1 group-hover/promotion:text-background" />
    </button>
    {onDismiss && closeLabel
      ? <button type="button" aria-label={closeLabel} title={closeLabel} onClick={onDismiss}
        className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft)">
        <X aria-hidden="true" className="size-4" />
      </button>
      : null}
  </aside>
}
