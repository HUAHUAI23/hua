import { ArrowRight, Image as ImageIcon } from 'lucide-react'

import { cn } from '@mina/ui/lib/utils'

import { MediaImage } from '../../../components/media/MediaImage'

/**
 * The campaign poster, shown full bleed. The artwork carries the whole message, so the frame adds
 * no mat and no caption: a hairline and the floating shadow hold its edge, and the one action is an
 * ink capsule that rides the bottom edge, set off from the artwork by a ring in the page colour as
 * if cut into it. The close control sits on the top-right corner the same way. The wrapper's
 * padding reserves room for both, so the whole composition stays inside its box.
 * Without `onAction` the action is inert, which is how the admin preview shows it.
 */
export function WorkspacePromotionPoster({ imageUrl, imageAlt = '', label, onAction, className, close }: {
  imageUrl: string | null
  imageAlt?: string | undefined
  label: string
  onAction?: (() => void) | undefined
  className?: string | undefined
  /** The close control, placed on the artwork's top-right corner. */
  close?: React.ReactNode
}) {
  const action = <>
    <span className="min-w-0 truncate">{label}</span>
    <ArrowRight aria-hidden="true" className="size-4 shrink-0 transition-transform duration-300 group-hover/poster-action:translate-x-0.5" />
  </>
  const actionClass = 'mina-promo-action group/poster-action pointer-events-auto inline-flex h-11 min-w-0 max-w-[calc(100%-2rem)] items-center gap-2.5 rounded-full bg-foreground px-6 text-sm font-medium tracking-[0.04em] text-background shadow-[0_0_0_5px_var(--background)] outline-none transition-colors hover:bg-foreground/90 focus-visible:ring-2 focus-visible:ring-(--ring-soft)'
  return <div data-slot="workspace-promotion-poster" className={cn('relative pb-[1.375rem] pr-3 pt-3', className)}>
    <figure className="relative m-0 aspect-[4/3] overflow-hidden rounded-3xl border border-border bg-muted shadow-floating">
      {imageUrl
        ? <MediaImage source={{ type: 'url', url: imageUrl }} alt={imageAlt} className="mina-promo-reveal absolute inset-0 size-full object-cover" />
        : <span className="absolute inset-0 grid place-items-center text-muted-foreground"><ImageIcon aria-hidden="true" className="size-6" /></span>}
    </figure>
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center pr-3">
      {onAction
        ? <button type="button" className={cn(actionClass, 'cursor-pointer')} onClick={onAction}>{action}</button>
        : <span className={actionClass}>{action}</span>}
    </div>
    {close ? <div className="absolute right-0 top-0">{close}</div> : null}
  </div>
}

/** The round close control for the poster's corner; the dialog renders it as its close button. */
export const posterCloseClass = 'grid size-8 cursor-pointer place-items-center rounded-full border border-border bg-popover text-muted-foreground shadow-[0_0_0_4px_var(--background)] outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft)'
