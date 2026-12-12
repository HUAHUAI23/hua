import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { HelpActivity, HelpAssistantPart, HelpMessage, HelpMessagePart, HelpProgress, HelpSection, HelpUserPart } from '@mina/contracts/modules/product-help'
import { ArrowUpRight, BookOpen, Loader2, Search, ThumbsDown, ThumbsUp } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import { getErrorMessage } from '../../../lib/http'
import { ChatMarkdown } from '../../chat-core/components/ChatMarkdown'
import { rateHelpMessage } from '../api/help.client'
import { HELP_ROUTES, helpDestinationAction, helpDestinationLabel, recoveryDestination } from '../domain/destinations'
import { useHelpStore } from '../hooks/help-store'

/** A place the answer offers to open; nothing navigates until it is clicked. */
export function HelpGo({ destination }: { destination: string }) {
  const m = useMessages()
  const navigate = useNavigate()
  const action = helpDestinationAction(destination)
  const route = HELP_ROUTES[destination]
  if (!action && !route) return null
  return <Button size="xs" variant="outline" className="my-0.5 mr-1 h-6 gap-1 text-xs"
    onClick={() => { if (action) action(); else void navigate({ to: route! }) }}>
    {helpDestinationLabel(m, destination)}<ArrowUpRight aria-hidden="true" className="size-3" />
  </Button>
}

function SourceChip({ title, headingPath, articleKey }: { title: string; headingPath: string[]; articleKey: string }) {
  const readArticle = useHelpStore(state => state.readArticle)
  const label = [title, ...headingPath].join(' › ')
  return <button type="button" title={label} onClick={() => readArticle(articleKey)}
    className="mx-0.5 inline-flex max-w-56 items-center gap-1 truncate rounded-sm bg-accent px-1.5 align-baseline text-xs text-foreground-secondary hover:text-foreground">
    <BookOpen aria-hidden="true" className="size-3 shrink-0" /><span className="truncate">{label}</span>
  </button>
}

function SectionCard({ section }: { section: HelpSection }) {
  return <div className="grid gap-1 rounded-md border border-border-subtle p-2.5">
    <SourceChip title={section.title} headingPath={section.headingPath} articleKey={section.articleKey} />
    <ChatMarkdown text={section.body} className="text-sm" />
  </div>
}

export function HelpActivityLine({ activity }: { activity: HelpActivity }) {
  const m = useMessages()
  return <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
    <Search aria-hidden="true" className="size-3" />
    <span className="truncate">{activity.tool === 'search_help' ? m.help_activity_search({ query: activity.query }) : m.help_activity_read({ key: activity.key })}</span>
  </div>
}

/** One active answer, whether it has a persisted placeholder yet or is still only in the SSE stream. */
export function HelpLiveAnswer({ activities, text, phase, error }: { activities: HelpActivity[]; text: string; phase?: HelpProgress | undefined; error?: string | undefined }) {
  const m = useMessages()
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  useEffect(() => {
    const startedAt = Date.now()
    const timer = window.setInterval(() => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const progressLabel = phase === 'connecting' ? m.help_progress_connecting()
    : phase === 'searching' ? m.help_progress_searching()
      : phase === 'reading' ? m.help_progress_reading()
        : phase === 'generating' ? m.help_progress_generating()
          : m.help_progress_preparing()
  return <div className="grid gap-1.5">
    {activities.map((activity, index) => <HelpActivityLine key={index} activity={activity} />)}
    {text ? <HelpAssistantParts parts={[{ type: 'text', text }]} streaming /> : null}
    {!error ? <div role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 aria-label={m.help_thinking()} className="size-4 animate-spin" /><span>{progressLabel}</span>
      {elapsedSeconds > 0 ? <span aria-live="off" className="ml-auto shrink-0">{m.help_progress_elapsed({ seconds: elapsedSeconds })}</span> : null}
    </div> : null}
    {error ? <p role="alert" className="m-0 text-xs text-destructive">{error}</p> : null}
  </div>
}

/** The answer as written, with its sources and destinations where the model placed them. */
export function HelpAssistantParts({ parts, streaming = false }: { parts: HelpAssistantPart[]; streaming?: boolean }) {
  // Consecutive text runs render as one markdown block; marks sit inline between them.
  const blocks: Array<{ kind: 'text'; text: string } | { kind: 'inline'; parts: HelpAssistantPart[] } | { kind: 'part'; part: HelpAssistantPart }> = []
  for (const part of parts) {
    const last = blocks.at(-1)
    if (part.type === 'text') {
      if (last?.kind === 'text') last.text += part.text
      else blocks.push({ kind: 'text', text: part.text })
    } else if (part.type === 'source' || part.type === 'go') {
      if (last?.kind === 'inline') last.parts.push(part)
      else blocks.push({ kind: 'inline', parts: [part] })
    } else blocks.push({ kind: 'part', part })
  }
  return <div className="grid gap-1.5">
    {blocks.map((block, index) => {
      if (block.kind === 'text') return block.text.trim() ? <ChatMarkdown key={index} text={block.text} streaming={streaming && index === blocks.length - 1} className="text-sm" /> : null
      if (block.kind === 'inline') return <div key={index} className="flex flex-wrap items-center gap-y-1">
        {block.parts.map((part, i) => part.type === 'source'
          ? <SourceChip key={i} title={part.section.title} headingPath={part.section.headingPath} articleKey={part.section.articleKey} />
          : part.type === 'go' ? <HelpGo key={i} destination={part.destination} /> : null)}
      </div>
      const part = block.part
      if (part.type === 'sections') return <div key={index} className="grid gap-2">{part.sections.map(section => <SectionCard key={section.sectionId} section={section} />)}</div>
      if (part.type === 'activity') return <HelpActivityLine key={index} activity={part.activity} />
      return null
    })}
  </div>
}

export function HelpUserParts({ parts }: { parts: HelpMessagePart[] }) {
  return <div className="ml-auto grid max-w-[85%] justify-items-end gap-1.5">
    <div className="flex flex-wrap justify-end gap-1">
      {parts.map(part => part.type === 'image'
        ? <span key={part.mediaObjectId} className="size-14 overflow-hidden rounded-sm bg-background">
          <MediaImage alt="" className="size-full object-cover" source={{ type: 'media', media: { mediaObjectId: part.mediaObjectId, url: `mina://media/${part.mediaObjectId}` } }} />
        </span> : null)}
    </div>
    {parts.filter(part => part.type === 'text').map((part, index) => <div key={index} className="whitespace-pre-wrap rounded-lg bg-accent px-3 py-1.5 text-sm">{part.type === 'text' ? part.text : null}</div>)}
  </div>
}

/** Why the turn had no AI answer, and the page that resolves it. */
export function HelpUnavailableNotice({ code, message }: { code: string; message?: string | undefined }) {
  const m = useMessages()
  const destination = recoveryDestination(code)
  return <div className="flex flex-wrap items-center gap-2 rounded-md bg-warning/10 px-2.5 py-1.5 text-xs text-foreground-secondary">
    <span className="min-w-0 flex-1">{message ?? m.help_search_mode()}</span>
    {destination ? <HelpGo destination={destination} /> : null}
  </div>
}

export function HelpMessageView({ message, onRated }: { message: HelpMessage; onRated(): void }) {
  const m = useMessages()
  if (message.role === 'user') return <HelpUserParts parts={message.parts} />
  const parts = message.parts as HelpAssistantPart[]
  const rate = (rating: 'up' | 'down') => rateHelpMessage(message.id, message.rating === rating ? null : rating)
    .then(onRated, error => toast.error(getErrorMessage(error)))
  return <div className="grid gap-1.5">
    {message.unavailable ? <HelpUnavailableNotice code={message.unavailable.code} message={message.unavailable.message} /> : null}
    <HelpAssistantParts parts={parts} />
    {message.status === 'failed' && !message.unavailable ? <p className="m-0 text-xs text-destructive">{m.help_answer_failed()}</p> : null}
    {message.status === 'cancelled' ? <p className="m-0 text-xs text-muted-foreground">{m.help_answer_stopped()}</p> : null}
    {message.status === 'complete' ? <div className="flex items-center gap-0.5">
      <Button size="icon-xs" variant="ghost" aria-label={m.help_rate_up()} aria-pressed={message.rating === 'up'} onClick={() => void rate('up')}
        className={cn(message.rating === 'up' && 'text-foreground')}><ThumbsUp /></Button>
      <Button size="icon-xs" variant="ghost" aria-label={m.help_rate_down()} aria-pressed={message.rating === 'down'} onClick={() => void rate('down')}
        className={cn(message.rating === 'down' && 'text-foreground')}><ThumbsDown /></Button>
      {message.retrieval?.mode === 'lexical' ? <span className="ml-1 text-[11px] text-muted-foreground" title={message.retrieval.reason}>{m.help_keyword_search()}</span> : null}
    </div> : null}
  </div>
}

/** Keep the active SSE text visible while the server's stored message is still a streaming placeholder. */
export function HelpConversationMessages({ messages, live, onRated }: {
  messages: HelpMessage[]
  live?: { messageId?: string | undefined; question: HelpUserPart[]; text: string; activities: HelpActivity[]; phase?: HelpProgress | undefined; error?: string | undefined } | undefined
  onRated(): void
}) {
  return <>
    {messages.map(message => message.id === live?.messageId && message.role === 'assistant' && message.status === 'streaming'
      ? <HelpLiveAnswer key={message.id} activities={live.activities} text={live.text} phase={live.phase} error={live.error} />
      : <HelpMessageView key={message.id} message={message} onRated={onRated} />)}
    {live && !messages.some(message => message.id === live.messageId) ? <>
      {!messages.some(message => message.role === 'user' && JSON.stringify(message.parts) === JSON.stringify(live.question))
        ? <HelpUserParts parts={live.question} /> : null}
      <HelpLiveAnswer activities={live.activities} text={live.text} phase={live.phase} error={live.error} />
    </> : null}
  </>
}
