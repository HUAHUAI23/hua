import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { FileText, RotateCw } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Spinner } from '@mina/ui/components/spinner'

import { useMessages } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import { MediaVideo } from '../../../components/media/MediaVideo'
import { Link } from '@tanstack/react-router'
import { UpstreamFailureDetails, upstreamFailureFromParams } from '../../../components/ai/UpstreamFailureDetails'
import { messageByKey } from '../../agent-plaza/domain/agent-copy'
import { ChatMarkdown } from '../../chat-core/components/ChatMarkdown'
import { isGenerating, latestArtifactCards, transcriptBlocks, type TranscriptBlock } from '../domain/transcript'
import { ArtifactChip, GateCard, JobRow, NoticeRow } from './TranscriptCards'
import { useSessionController } from './session-context'
import { WorkProcess } from './WorkProcess'

/** The conversation: what the person said, what the agent said and did, and the cards in between. */
export function SessionTranscript() {
  const m = useMessages()
  const c = useSessionController()
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const latestCards = useMemo(() => latestArtifactCards(c.messages), [c.messages])
  const last = c.messages.at(-1)
  const tail = `${c.messages.length}:${last?.id ?? ''}:${last?.status ?? ''}:${last?.parts.length ?? 0}:${last?.parts[0]?.type === 'text' ? last.parts[0].text.length : 0}`

  // Follow the newest content while the reader is at the bottom; leave them alone once they scroll up.
  useLayoutEffect(() => {
    const element = scroller.current
    if (element && pinned.current) element.scrollTop = element.scrollHeight
  }, [tail, c.session?.gates.length, c.session?.jobs.length])
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const onScroll = () => { pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80 }
    element.addEventListener('scroll', onScroll, { passive: true })
    return () => element.removeEventListener('scroll', onScroll)
  }, [])

  return <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" aria-label={m.agent_transcript_label()}>
    <div className="mx-auto grid min-h-full w-full max-w-[680px] content-end gap-5 p-4">
      {c.hasOlder ? <div className="grid place-items-center">
        <Button size="xs" variant="ghost" disabled={c.loadingOlder} className="text-muted-foreground" onClick={() => void c.loadOlder()}>
          {c.loadingOlder ? <Spinner className="size-3.5" /> : null}{m.agent_transcript_older()}
        </Button>
      </div> : null}
      {c.messages.map(message => <Turn key={message.id} message={message} currentCard={key => latestCards.get(key) === message.id} />)}
    </div>
  </div>
}

function Turn({ message, currentCard }: { message: ChatMessage; currentCard(key: string): boolean }) {
  const blocks = transcriptBlocks(message)
  if (message.role === 'user') return <UserTurn blocks={blocks} />
  if (message.role === 'assistant') return <AssistantTurn message={message} blocks={blocks} currentCard={currentCard} />
  // A system message carries events and cards only; one with nothing to read takes no space.
  return blocks.length ? <div className="grid min-w-0 gap-2"><Blocks blocks={blocks} streaming={false} currentCard={currentCard} /></div> : null
}

function UserTurn({ blocks }: { blocks: TranscriptBlock[] }) {
  return <div className="ml-auto grid max-w-[88%] min-w-0 gap-1.5 rounded-md bg-muted px-3 py-2 text-caption leading-6 text-foreground">
    {blocks.map((block, index) => block.kind === 'text' ? <p key={index} className="m-0 break-words whitespace-pre-wrap">{block.text}</p>
      : block.kind === 'image' ? <MediaImage key={index} alt={block.alt} source={{ type: 'media', media: { mediaObjectId: block.mediaObjectId, url: '' } }} className="max-h-48 w-auto max-w-full rounded-sm object-contain" />
        : block.kind === 'file' ? <span key={index} className="inline-flex min-w-0 items-center gap-1.5 text-xs text-foreground-secondary"><FileText aria-hidden="true" className="size-3.5 flex-none" /><span className="truncate">{block.name}</span></span>
          : block.kind === 'video' ? <figure key={index} className="m-0 grid min-w-0 gap-1">
            <MediaVideo controls preload="metadata" aria-label={block.name} className="max-h-56 w-auto max-w-full rounded-sm bg-black"
              resource={{ id: block.mediaObjectId, kind: 'video', role: 'generated_video', index: 0, url: `mina://media/${block.mediaObjectId}`, mediaObjectId: block.mediaObjectId }} />
            <figcaption className="truncate text-xs text-foreground-secondary">{block.name}</figcaption>
          </figure>
          : null)}
  </div>
}

function AssistantTurn({ message, blocks, currentCard }: { message: ChatMessage; blocks: TranscriptBlock[]; currentCard(key: string): boolean }) {
  return <div className="grid min-w-0 gap-2">
    <WorkProcess message={message} quiet={!blocks.some(block => block.kind === 'text')} />
    <Blocks blocks={blocks} streaming={isGenerating(message)} currentCard={currentCard} messageId={message.id} />
  </div>
}

/**
 * The blocks of one message. What is over and needs nothing from the person (finished work, a
 * settled decision, a produced artifact) flows together on one quiet line; what is live or waits
 * for the person gets a row or a card of its own.
 */
function Blocks({ blocks, streaming, currentCard, messageId }: { blocks: TranscriptBlock[]; streaming: boolean; currentCard(key: string): boolean; messageId?: string }) {
  const m = useMessages()
  const c = useSessionController()
  const settled = (block: TranscriptBlock): boolean => block.kind === 'artifact'
    || (block.kind === 'job' && c.job(block.jobId)?.status !== 'running')
    || (block.kind === 'gate' && c.gate(block.gateId)?.status !== 'open')
  const rows: Array<TranscriptBlock | TranscriptBlock[]> = []
  for (const block of blocks) {
    const last = rows.at(-1)
    if (!settled(block)) rows.push(block)
    else if (Array.isArray(last)) last.push(block)
    else rows.push([block])
  }
  return <>{rows.map((row, index) => {
    if (Array.isArray(row)) return <div key={index} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
      {row.map((block, inner) => block.kind === 'job' ? <JobRow key={inner} jobId={block.jobId} />
        : block.kind === 'gate' ? <GateCard key={inner} gateId={block.gateId} />
          : block.kind === 'artifact' ? <ArtifactChip key={inner} pack={block.pack} artifact={block.artifact} version={block.version} label={block.label} current={currentCard(`${block.pack}:${block.artifact}`)} /> : null)}
    </div>
    if (row.kind === 'text') return <ChatMarkdown key={index} text={row.text} streaming={streaming} className="text-caption leading-6" />
    if (row.kind === 'gate') return <GateCard key={index} gateId={row.gateId} />
    if (row.kind === 'job') return <JobRow key={index} jobId={row.jobId} />
    if (row.kind === 'notice') return <NoticeRow key={index} text={row.text} />
    if (row.kind === 'error') {
      const text = row.part.messageKey ? messageByKey(m, row.part.messageKey) : row.part.message
      // On the person's own connection, what its upstream said (redacted on the server) and where to fix it.
      const upstream = upstreamFailureFromParams(row.part.params)
      const ownConnection = row.part.params?.credentialSource === 'user'
      return <div key={index} role="alert" className="grid min-w-0 gap-1 text-caption leading-6">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 text-destructive">{text === row.part.messageKey ? row.part.message : text}</span>
          {row.part.retryable && row.part.retryState !== 'retrying' && messageId
            ? <Button size="xs" variant="ghost" className="text-foreground-secondary" onClick={() => c.retry(messageId)}><RotateCw />{m.agent_retry()}</Button> : null}
          {ownConnection ? <Button asChild size="xs" variant="link" className="h-auto p-0 text-xs text-foreground-secondary"><Link to="/account/ai-credentials">{m.agent_stop_open_connections()}</Link></Button> : null}
        </div>
        <UpstreamFailureDetails failure={upstream} />
      </div>
    }
    return null
  })}</>
}
