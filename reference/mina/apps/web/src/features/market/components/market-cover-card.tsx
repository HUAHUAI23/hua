import type { MarketKind, MarketListingCard } from '@mina/contracts/modules/market'
import { Link } from '@tanstack/react-router'
import { ImageIcon, Lock, Star } from 'lucide-react'

import { Badge } from '@mina/ui/components/badge'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import { priceLabel } from '../domain/market-format'
import { MarketPackageGlyph } from './market-geometry'

/**
 * The market's card. It shares the style-template card's language — a 3:2 cover above a fixed
 * information block, a hairline that turns blue on hover — so both libraries read as one product.
 * Only exceptions get a badge: official picks and packages the reader already owns.
 */
export function MarketCoverCard({ item, className }: { item: MarketListingCard; className?: string }) {
  const { messages: m, locale } = useI18n()
  return <Link to="/market/$listingId" params={{ listingId: item.id }}
    className={cn('group grid overflow-hidden rounded-md border border-border bg-background text-left transition-colors hover:border-primary focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none', className)}>
    <div className="relative aspect-[3/2] overflow-hidden bg-muted">
      {item.cover
        ? <MediaImage source={{ type: 'url', url: item.cover.card }} alt="" loading="lazy" className="size-full object-cover"
            fallback={<CoverFallback kind={item.kind} />} />
        : <CoverFallback kind={item.kind} />}
      <div className="absolute top-2 left-2 flex gap-1">
        {item.featured ? <Badge variant="secondary">{m.market_featured_badge()}</Badge> : null}
        {item.owned ? <Badge variant="secondary">{m.market_owned_badge()}</Badge> : null}
      </div>
    </div>
    <div className="grid h-[5.5rem] grid-rows-[1.25rem_2rem_1rem] gap-1 px-3 py-2.5">
      <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
      <span className="line-clamp-2 overflow-hidden text-xs leading-4 text-muted-foreground">{item.summary}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{item.seller.name}</span>
        {item.ratingCount ? <span className="flex shrink-0 items-center gap-0.5 tabular-nums"><Star aria-hidden="true" className="size-3" />{item.ratingAvg.toFixed(1)}<span className="text-foreground-quaternary">({item.ratingCount})</span></span> : null}
        {item.visibility === 'hidden' ? <Lock aria-label={m.market_hidden_hint()} className="size-3 shrink-0" /> : null}
        <span className="ml-auto shrink-0 font-medium text-foreground tabular-nums">{item.owned ? m.market_owned_badge() : priceLabel(item.price, locale, m)}</span>
      </span>
    </div>
  </Link>
}

/** No cover yet: the package's own flat sheet when its kind is known, otherwise a quiet image mark. */
export function CoverFallback({ kind }: { kind?: MarketKind | undefined }) {
  // Capped and centred: a thumbnail is filled by the sheet, a hero keeps it at card scale on the muted ground.
  if (kind) return <div className="grid size-full place-items-center bg-muted"><MarketPackageGlyph kind={kind} className="h-auto w-full max-w-72" /></div>
  return <div className="grid size-full place-items-center text-foreground-faint"><ImageIcon aria-hidden="true" className="size-6" /></div>
}

/** Placeholder cards while a page loads, the same size as real ones so nothing shifts. */
export function MarketCardSkeleton() {
  return <div aria-hidden="true" className="grid overflow-hidden rounded-md border border-border">
    <div className="aspect-[3/2] animate-pulse bg-muted motion-reduce:animate-none" />
    <div className="grid h-[5.5rem] gap-2 px-3 py-2.5">
      <div className="h-4 w-2/3 rounded-sm bg-muted" />
      <div className="h-3 w-full rounded-sm bg-muted" />
      <div className="h-3 w-1/2 rounded-sm bg-muted" />
    </div>
  </div>
}

/** A listing's small 3:2 thumbnail in tables: the card cover, or the package's own flat sheet. */
export function MarketThumb({ cover, kind, className }: { cover: { card: string } | null | undefined; kind: MarketKind; className?: string }) {
  return <span className={cn('aspect-[3/2] w-16 shrink-0 overflow-hidden rounded-sm border border-border-subtle bg-muted', className)}>
    {cover ? <MediaImage source={{ type: 'url', url: cover.card }} alt="" className="size-full object-cover" fallback={<MarketPackageGlyph kind={kind} className="size-full" />} />
      : <MarketPackageGlyph kind={kind} className="size-full" />}
  </span>
}
