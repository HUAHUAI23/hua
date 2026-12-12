import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { HelpRetrieval } from '@mina/contracts/modules/product-help'
import { formatDateTime } from '@mina/i18n'

import { Badge } from '@mina/ui/components/badge'
import { Skeleton } from '@mina/ui/components/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { ChatMarkdown } from '../../../chat-core/components/ChatMarkdown'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { useAdminAccess } from '../../../admin/hooks/use-admin-access'
import { getHelpFeedback, helpAdminKeys } from '../../api/help-admin.client'
import { areaLabel } from './help-admin-shared'

export const retrievalReasonLabel = (m: WebMessages, reason: string): string => ({
  platform_off: m.help_reason_platform_off(), not_configured: m.help_reason_not_configured(), insufficient_credits: m.help_reason_insufficient_credits(),
  index_building: m.help_reason_index_building(), embedding_failed: m.help_reason_embedding_failed(), backing_off: m.help_reason_backing_off(),
  pricing_missing: m.help_reason_pricing_missing(),
} as Record<NonNullable<HelpRetrieval['reason']>, string>)[reason as NonNullable<HelpRetrieval['reason']>] ?? reason

/** Rated answers with the question they answered, and how the last 30 days of answers searched. */
export function AdminHelpFeedbackPage() {
  const { messages: m, locale } = useI18n()
  const allowed = useAdminAccess().operate
  const [rating, setRating] = useState<'up' | 'down'>('down')
  const feedback = useQuery({ queryKey: helpAdminKeys.feedback(rating), queryFn: () => getHelpFeedback(rating), enabled: allowed })
  const stats = feedback.data?.retrieval
  return <AdminPageShell access="operate" title={m.help_admin_feedback_title()}>
    {stats ? <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <Badge variant="outline">{m.help_admin_stat_hybrid({ count: stats.hybrid })}</Badge>
      {Object.entries(stats.lexical).map(([reason, count]) => <Badge key={reason} variant="outline">{m.help_admin_stat_lexical({ reason: retrievalReasonLabel(m, reason), count })}</Badge>)}
      <Badge variant="outline">{m.help_admin_stat_search({ count: stats.search })}</Badge>
    </div> : null}
    <ToggleGroup type="single" variant="outline" size="sm" value={rating} onValueChange={value => { if (value) setRating(value as 'up' | 'down') }} className="justify-self-start">
      <ToggleGroupItem value="down">{m.help_rate_down()}</ToggleGroupItem>
      <ToggleGroupItem value="up">{m.help_rate_up()}</ToggleGroupItem>
    </ToggleGroup>
    {feedback.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(feedback.error)}</p> : null}
    {feedback.isPending && allowed ? <Skeleton className="h-64" /> : null}
    {feedback.data?.items.length === 0 ? <p className="m-0 text-sm text-muted-foreground">{m.help_admin_no_feedback()}</p> : null}
    <div className="grid max-w-4xl gap-3">
      {feedback.data?.items.map(item => <article key={item.messageId} className="grid gap-2 rounded-md border border-border p-4">
        <header className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {item.context ? <Badge variant="secondary">{areaLabel(m, item.context.area)}</Badge> : null}
          {item.context?.errorCode ? <span className="font-mono">{item.context.errorCode}</span> : null}
          {item.retrieval?.mode === 'lexical' ? <span>{m.help_keyword_search()}{item.retrieval.reason ? ` · ${retrievalReasonLabel(m, item.retrieval.reason)}` : ''}</span> : null}
          <span className="ml-auto">{formatDateTime(item.createdAt, locale)}</span>
        </header>
        <p className="m-0 whitespace-pre-wrap text-sm font-medium">{item.question}</p>
        <ChatMarkdown text={item.answer} className="text-sm" />
        {item.sources.length ? <div className="flex flex-wrap gap-1">{item.sources.map(source => <Badge key={source.sectionId} variant="outline">{[source.title, ...source.headingPath].join(' › ')}</Badge>)}</div> : null}
        {item.note ? <p className="m-0 rounded-sm bg-accent px-2 py-1 text-sm">{item.note}</p> : null}
      </article>)}
    </div>
  </AdminPageShell>
}
