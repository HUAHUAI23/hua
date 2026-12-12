import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { isReviewableUpstream, reviewUsesConnectionKey, type MediaReviewBinding } from '@mina/contracts/modules/media-review'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import type { MediaReviewScope } from '../api/media-review.client'
import { mediaReviewErrorText, mediaReviewStatusText } from '../domain/media-review-copy'
import { FailureDetail } from './FailureDetail'
import { useMediaReviewMutations } from '../hooks/use-media-review'
import { MediaReviewDialog } from './MediaReviewDialog'

/**
 * One quiet line under a video connection: whether real-person registration works on it, and the way
 * in to set it up. A channel that registers with the connection's own key has nothing to fill in, so
 * the line turns it on directly; one without a registration process says so instead of a button.
 */
export function MediaReviewLine({ binding, connectionId, connectionName, disabled = false, scope, upstream }: {
  binding: MediaReviewBinding | undefined
  connectionId: string
  connectionName: string
  disabled?: boolean
  scope: MediaReviewScope
  upstream: AiUpstream | undefined
}) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  if (reviewUsesConnectionKey(upstream)) return <KeyedReviewLine binding={binding} connectionId={connectionId} disabled={disabled} scope={scope} upstream={upstream!} />
  if (!isReviewableUpstream(upstream)) {
    return <p className="m-0 text-xs text-muted-foreground">{m.media_review_line_label()} · {m.media_review_unsupported_channel()}</p>
  }
  const tone = binding?.status === 'ready' ? 'bg-success' : binding?.status === 'unavailable' ? 'bg-destructive' : binding ? 'bg-warning' : 'bg-foreground-faint'
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs">
      <span className="text-muted-foreground">{m.media_review_line_label()}</span>
      <span className={cn('inline-flex items-center gap-1.5', binding?.status === 'unavailable' ? 'text-destructive' : binding?.status === 'ready' ? 'text-foreground' : 'text-muted-foreground')}>
        <span aria-hidden className={cn('size-1.5 rounded-full', tone)} />
        {mediaReviewStatusText(binding?.status, m)}
      </span>
      <Button className="h-6 px-2 text-xs" disabled={disabled} onClick={() => setOpen(true)} size="sm" type="button" variant="ghost">
        {binding ? m.media_review_manage() : m.media_review_set_up()}
      </Button>
      {open ? (
        <MediaReviewDialog
          {...(binding ? { binding } : {})}
          connectionId={connectionId}
          connectionName={connectionName}
          onClose={() => setOpen(false)}
          scope={scope}
        />
      ) : null}
    </div>
  )
}

/** Registration with the connection's own key: on in one click, rechecked when it stopped working. */
function KeyedReviewLine({ binding, connectionId, disabled, scope, upstream }: {
  binding: MediaReviewBinding | undefined
  connectionId: string
  disabled: boolean
  scope: MediaReviewScope
  upstream: AiUpstream
}) {
  const m = useMessages()
  const mutations = useMediaReviewMutations(scope)
  const pending = mutations.save.isPending || mutations.check.isPending
  const tone = binding?.status === 'ready' ? 'bg-success' : binding?.status === 'unavailable' ? 'bg-destructive' : binding ? 'bg-warning' : 'bg-foreground-faint'
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
      <span className="text-muted-foreground">{m.media_review_line_label()}</span>
      <span className={cn('inline-flex items-center gap-1.5', binding?.status === 'unavailable' ? 'text-destructive' : binding?.status === 'ready' ? 'text-foreground' : 'text-muted-foreground')}>
        <span aria-hidden className={cn('size-1.5 rounded-full', tone)} />
        {mediaReviewStatusText(binding?.status, m)}
      </span>
      {binding?.status === 'unavailable' && binding.errorCode ? <FailureDetail binding={binding}>
        <span className="min-w-0 truncate text-muted-foreground">{mediaReviewErrorText(binding.errorCode, m, binding.upstream)}</span>
      </FailureDetail> : null}
      {!binding || binding.status === 'unavailable' ? (
        <Button
          className="h-6 px-2 text-xs"
          disabled={disabled || pending}
          onClick={() => void (binding ? mutations.check.mutateAsync(connectionId) : mutations.save.mutateAsync({ connectionId, binding: { upstream: upstream as 'mogu', config: {} } })).catch(() => undefined)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {pending ? <Loader2 aria-hidden className="size-3 animate-spin" /> : null}
          {binding ? m.media_review_recheck() : m.media_review_turn_on()}
        </Button>
      ) : null}
    </div>
  )
}
