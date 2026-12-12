import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { MarketListingDetail, MarketReview } from '@mina/contracts/modules/market'
import { formatDate } from '@mina/i18n'
import { Flag, Loader2, MessageSquareReply, Star } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { replyMarketReview, upsertMarketReview } from '../api/market.client'
import { marketKeys } from '../api/market-keys'
import { useMarketReviews } from '../hooks/use-market'

/**
 * Ratings first (a distribution and the average), then reviews newest first. Buyers write or edit
 * their own review at the top; the seller replies under each one.
 */
export function MarketReviews({ listing, onReport }: { listing: MarketListingDetail; onReport(reviewId: string): void }) {
  const { messages: m } = useI18n()
  const reviews = useMarketReviews(listing.id)
  const items = reviews.data?.pages.flatMap(page => page.items) ?? []
  const [writing, setWriting] = useState(false)
  const total = listing.ratingDistribution.reduce((sum, count) => sum + count, 0)
  return <section className="grid gap-5">
    <div className="grid max-w-xl grid-cols-[auto_minmax(0,1fr)] items-center gap-8 rounded-md border border-border px-5 py-4 max-sm:grid-cols-1">
      <div className="grid justify-items-start gap-1">
        <span className="text-3xl font-semibold tabular-nums">{listing.ratingCount ? listing.ratingAvg.toFixed(1) : '—'}</span>
        <Stars value={Math.round(listing.ratingAvg)} />
        <span className="text-xs text-muted-foreground">{m.market_reviews_count({ count: listing.ratingCount })}</span>
      </div>
      <dl className="m-0 grid gap-1">
        {[5, 4, 3, 2, 1].map(rating => {
          const count = listing.ratingDistribution[rating - 1] ?? 0
          return <div key={rating} className="grid grid-cols-[1.5rem_minmax(0,1fr)_2rem] items-center gap-2 text-xs">
            <dt className="text-muted-foreground tabular-nums">{rating}</dt>
            <dd className="m-0 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-foreground-secondary" style={{ width: `${total ? (count / total) * 100 : 0}%` }} /></dd>
            <dd className="m-0 text-right text-muted-foreground tabular-nums">{count}</dd>
          </div>
        })}
      </dl>
    </div>

    {listing.canReview && (writing || !listing.myReview) ? <ReviewForm listing={listing} onDone={() => setWriting(false)} /> : null}
    {listing.canReview && listing.myReview && !writing ? <Button variant="outline" size="sm" className="w-fit" onClick={() => setWriting(true)}>{m.market_review_edit()}</Button> : null}

    <ol className="m-0 grid list-none gap-0 divide-y divide-border border-t border-border p-0">
      {items.map(review => <ReviewItem key={review.id} review={review} isSeller={listing.isSeller} onReport={() => onReport(review.id)} />)}
    </ol>
    {!reviews.isPending && !items.length ? <p className="m-0 text-sm text-muted-foreground">{m.market_reviews_empty()}</p> : null}
    {reviews.hasNextPage ? <Button variant="ghost" size="sm" className="w-fit" disabled={reviews.isFetchingNextPage} onClick={() => void reviews.fetchNextPage()}>{m.market_load_more()}</Button> : null}
  </section>
}

function ReviewForm({ listing, onDone }: { listing: MarketListingDetail; onDone(): void }) {
  const { messages: m } = useI18n()
  const queryClient = useQueryClient()
  const [rating, setRating] = useState(listing.myReview?.rating ?? 0)
  const [body, setBody] = useState(listing.myReview?.body ?? '')
  const save = useMutation({
    mutationFn: () => upsertMarketReview(listing.id, { rating, body }),
    onSuccess: async () => {
      toast.success(m.market_review_saved())
      await Promise.all([queryClient.invalidateQueries({ queryKey: marketKeys.reviews(listing.id) }), queryClient.invalidateQueries({ queryKey: marketKeys.detail(listing.id) })])
      onDone()
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  return <div className="grid gap-2 rounded-md border border-border p-3">
    <span className="text-sm font-medium">{m.market_review_write()}</span>
    <StarPicker value={rating} onChange={setRating} />
    <Textarea aria-label={m.market_review_body()} placeholder={m.market_review_placeholder()} maxLength={500} value={body} onChange={event => setBody(event.target.value)} className="min-h-20" />
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground tabular-nums">{body.length}/500</span>
      <Button size="sm" disabled={!rating || save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.market_review_submit()}
      </Button>
    </div>
  </div>
}

function ReviewItem({ review, isSeller, onReport }: { review: MarketReview; isSeller: boolean; onReport(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const [replying, setReplying] = useState(false)
  const [reply, setReply] = useState(review.sellerReply ?? '')
  const save = useMutation({
    mutationFn: () => replyMarketReview(review.id, reply.trim()),
    onSuccess: async () => { setReplying(false); await queryClient.invalidateQueries({ queryKey: marketKeys.listings() }) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  return <li className="group grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3 py-5">
    <span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-muted text-caption font-medium text-foreground-secondary">{Array.from(review.author.name)[0]?.toUpperCase() ?? '·'}</span>
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <span className="truncate text-caption font-medium text-foreground">{review.author.name}{review.mine ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">{m.market_review_mine()}</span> : null}</span>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <Stars value={review.rating} />
            <span className="tabular-nums">{formatDate(review.createdAt, locale)}</span>
            {review.editedAt ? <span>{m.market_review_edited()}</span> : null}
          </span>
        </div>
        {!review.mine ? <Button size="icon-sm" variant="ghost" aria-label={m.market_report_review()} className="shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={onReport}><Flag aria-hidden="true" /></Button> : null}
      </div>
      {review.body ? <p className="m-0 text-sm leading-6 whitespace-pre-wrap text-foreground">{review.body}</p> : null}
      {review.sellerReply && !replying ? <div className="grid gap-1 rounded-md bg-muted px-3 py-2.5">
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {m.market_review_seller_reply()}{review.sellerRepliedAt ? <span className="tabular-nums">{formatDate(review.sellerRepliedAt, locale)}</span> : null}
        </span>
        <p className="m-0 text-caption leading-6 whitespace-pre-wrap text-foreground-secondary">{review.sellerReply}</p>
      </div> : null}
      {isSeller && !replying ? <Button size="sm" variant="ghost" className="-ml-2 w-fit text-muted-foreground" onClick={() => setReplying(true)}>
        <MessageSquareReply aria-hidden="true" />{review.sellerReply ? m.market_review_reply_edit() : m.market_review_reply()}
      </Button> : null}
      {replying ? <div className="grid gap-2">
        <Textarea aria-label={m.market_review_reply()} placeholder={m.market_review_reply_placeholder()} maxLength={500} value={reply} onChange={event => setReply(event.target.value)} className="min-h-20" />
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-xs text-muted-foreground tabular-nums">{reply.length}/500</span>
          <Button size="sm" variant="ghost" onClick={() => setReplying(false)}>{m.market_cancel()}</Button>
          <Button size="sm" disabled={!reply.trim() || save.isPending} onClick={() => save.mutate()}>{save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.market_review_reply_send()}</Button>
        </div>
      </div> : null}
    </div>
  </li>
}

export function Stars({ value }: { value: number }) {
  return <span className="flex gap-0.5" aria-hidden="true">
    {[1, 2, 3, 4, 5].map(index => <Star key={index} className={cn('size-3', index <= value ? 'fill-current text-foreground-secondary' : 'text-foreground-faint')} />)}
  </span>
}

/** Five stars; the arrow keys move the rating like a slider. */
function StarPicker({ value, onChange }: { value: number; onChange(value: number): void }) {
  const { messages: m } = useI18n()
  return <div role="radiogroup" aria-label={m.market_review_rating()} className="flex gap-1"
    onKeyDown={event => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') { event.preventDefault(); onChange(Math.min(5, value + 1)) }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') { event.preventDefault(); onChange(Math.max(1, value - 1)) }
    }}>
    {[1, 2, 3, 4, 5].map(index => <button key={index} type="button" role="radio" aria-checked={value === index} aria-label={m.market_review_stars({ count: index })}
      tabIndex={value === index || (!value && index === 1) ? 0 : -1} onClick={() => onChange(index)}
      className="grid size-7 place-items-center rounded-md hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
      <Star aria-hidden="true" className={cn('size-4', index <= value ? 'fill-current text-foreground' : 'text-foreground-faint')} />
    </button>)}
  </div>
}
