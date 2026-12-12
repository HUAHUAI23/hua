import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Eye, Layers, MessageSquareText, X } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@mina/ui/components/button'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import type { AgentChatMessageListCache } from '../../chat-core/domain/chat-message-cache'
import { freeChatKeys } from '../api/free-chat-keys'
import { compressionIds, contextMarks, isCompressionMessage, latestTurnIds, segmentCarry, segmentTimeline, isGenerating, type ContextMark, type TimelineSegment } from '../domain/timeline'
import { laneTitle } from '../domain/lane-label'
import { CompactionMarker } from './CompactionMarker'
import { CompressionCard } from './CompressionCard'
import { useConversationController } from './conversation-context'
import { LaneDetailsMenu, carryDescription } from './LaneDivider'
import { answerStamp, laneIsOpen } from '../domain/timeline-state'
import { readTimelinePosition, timelinePositionKey } from '../domain/timeline-position'
import { MessageItem } from './MessageItem'
import { PanelEmpty } from './PanelEmpty'

const NEAR_BOTTOM_PX = 120
const MAX_JUMP_PAGES = 40

/**
 * The current lane defaults open; every lane can fold independently of context selection.
 * Manual choices and reading position survive refreshes and live message updates.
 */
export function MessageTimeline() {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const scroller = useRef<HTMLDivElement>(null)
  const top = useRef<HTMLDivElement>(null)
  const savedPosition = useRef(readTimelinePosition(c.id))
  const restoring = useRef(Boolean(savedPosition.current && !savedPosition.current.atBottom))
  const [restoringPosition, setRestoringPosition] = useState(restoring.current)
  const stick = useRef(!restoring.current)
  const positionFrame = useRef<number | undefined>(undefined)
  const [highlight, setHighlight] = useState<string>()
  const activeLaneId = c.activeLane?.id
  const visible = useMemo(() => c.viewLane ? c.messages.filter(message => message.laneId === c.viewLane) : c.messages, [c.messages, c.viewLane])
  const segments = useMemo(() => segmentTimeline(visible), [visible])
  const marks = useMemo(() => contextMarks(c.messages, c.activeLane), [c.messages, c.activeLane])
  const latestByLane = useMemo(() => new Map(c.lanes.map(lane => [lane.id, latestTurnIds(c.messages, lane.id)])), [c.lanes, c.messages])
  const answerOf = useMemo(() => new Map(c.messages.map(message => [message.orderIndex, message])), [c.messages])
  const compression = useMemo(() => compressionIds(c.messages), [c.messages])
  const isOpen = (segment: TimelineSegment) => laneIsOpen(c.timelineViews, segment.laneId, activeLaneId, c.viewLane)
  const lastAnswers = useMemo(() => {
    const answers = new Map<string, (typeof c.messages)[number]>()
    for (const message of c.messages) if (message.laneId && message.role === 'assistant') answers.set(message.laneId, message)
    return answers
  }, [c.messages])
  const lastAnswer = (laneId: string) => lastAnswers.get(laneId)
  const finishRestoring = () => { restoring.current = false; setRestoringPosition(false) }
  useEffect(() => () => { if (positionFrame.current !== undefined) cancelAnimationFrame(positionFrame.current) }, [])

  // Follow new text while the reader is at the bottom; leave them alone when they scrolled up.
  const tail = c.messages.at(-1)
  const tailSize = tail ? `${tail.id}:${tail.parts.reduce((total, part) => total + ('text' in part ? part.text.length : 1), 0)}:${tail.stream?.length ?? 0}` : ''
  useLayoutEffect(() => {
    const node = scroller.current
    if (node && stick.current) node.scrollTop = node.scrollHeight
  }, [tailSize, c.id])
  useEffect(() => {
    const saved = savedPosition.current
    if (!saved || saved.atBottom) return
    let cancelled = false
    const restore = async () => {
      const loaded = () => client.getQueryData<AgentChatMessageListCache>(freeChatKeys.messages(c.id))?.items ?? []
      for (let pages = 0; saved.messageId && !loaded().some(message => message.id === saved.messageId) && pages < MAX_JUMP_PAGES; pages++) {
        if (cancelled || !restoring.current || !await c.loadOlder()) break
      }
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (cancelled || !restoring.current) return
        const box = scroller.current
        const target = saved.messageId ? document.getElementById(`free-chat-message-${saved.messageId}`)
          : Array.from(box?.querySelectorAll<HTMLElement>('[data-lane-id]') ?? []).find(section => section.dataset.laneId === saved.laneId)
        if (box && target) box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top - saved.offset
        finishRestoring()
      }))
    }
    void restore().catch(() => { if (!cancelled) finishRestoring() })
    return () => { cancelled = true }
  }, [c.id, client])

  const rememberPosition = () => {
    const box = scroller.current
    if (!box || restoring.current) return
    if (stick.current) {
      try { localStorage.setItem(timelinePositionKey(c.id), JSON.stringify({ atBottom: true, offset: 0 })) } catch { /* optional */ }
      return
    }
    const rect = box.getBoundingClientRect()
    const visible = (element: HTMLElement) => { const bounds = element.getBoundingClientRect(); return bounds.bottom > rect.top && bounds.top < rect.bottom }
    const target = Array.from(box.querySelectorAll<HTMLElement>('[id^="free-chat-message-"]')).find(visible)
      ?? Array.from(box.querySelectorAll<HTMLElement>('[data-lane-id]')).find(visible)
    try {
      localStorage.setItem(timelinePositionKey(c.id), JSON.stringify({ atBottom: stick.current, offset: target ? target.getBoundingClientRect().top - rect.top : 0,
        ...(target?.id.startsWith('free-chat-message-') ? { messageId: target.id.slice('free-chat-message-'.length) } : {}),
        laneId: target?.closest<HTMLElement>('[data-lane-id]')?.dataset.laneId }))
    } catch { /* reading position is optional */ }
  }

  useEffect(() => {
    const reveal = c.timelineReveal
    if (!reveal) return
    finishRestoring()
    requestAnimationFrame(() => {
      const sections = scroller.current?.querySelectorAll<HTMLElement>('[data-lane-id]')
      const target = Array.from(sections ?? []).findLast(section => section.dataset.laneId === reveal.laneId)
      stick.current = c.messages.at(-1)?.laneId === reveal.laneId
      target?.scrollIntoView({ block: stick.current ? 'end' : 'start', behavior: 'smooth' })
    })
  }, [c.timelineReveal])

  // Reaching the top loads the page before it, keeping the reader's place.
  useEffect(() => {
    const node = top.current
    if (!node || !c.hasOlder || restoringPosition) return
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting) || c.loadingOlder) return
      const box = scroller.current
      const before = box ? box.scrollHeight - box.scrollTop : 0
      void c.loadOlder().then(loaded => {
        if (loaded && box) requestAnimationFrame(() => { box.scrollTop = box.scrollHeight - before })
      })
    }, { root: scroller.current, rootMargin: '200px 0px 0px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [c, restoringPosition])

  const jumpTo = useCallback(async (messageId: string) => {
    finishRestoring()
    const loaded = () => client.getQueryData<AgentChatMessageListCache>(freeChatKeys.messages(c.id))?.items ?? []
    for (let pages = 0; !loaded().some(message => message.id === messageId) && pages < MAX_JUMP_PAGES; pages += 1) {
      if (!await c.loadOlder()) break
    }
    const segment = segmentTimeline(loaded()).find(item => item.messages.some(message => message.id === messageId))
    if (segment) {
      c.setLaneOpen(segment.laneId, true)
      if (c.viewLane && c.viewLane !== segment.laneId) c.setViewLane(undefined)
    }
    stick.current = false
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(`free-chat-message-${messageId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      setHighlight(messageId)
      setTimeout(() => setHighlight(current => current === messageId ? undefined : current), 1600)
    }))
  }, [activeLaneId, c, client])
  useEffect(() => { c.registerJump(id => void jumpTo(id)) }, [c, jumpTo])

  const filtered = c.viewLane ? c.laneById(c.viewLane) : undefined
  return <div ref={scroller} data-free-chat-timeline className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
    onWheel={finishRestoring} onPointerDown={finishRestoring}
    onScroll={event => {
      const node = event.currentTarget
      stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM_PX
      if (positionFrame.current === undefined) positionFrame.current = requestAnimationFrame(() => { positionFrame.current = undefined; rememberPosition() })
    }}>
    <div className="mx-auto grid w-full max-w-3xl content-start gap-1 px-4 pt-4 pb-10 sm:px-6">
      {filtered ? <div className="sticky top-0 z-10 -mx-2 mb-2 flex h-9 items-center gap-2 rounded-md bg-muted px-3 text-xs text-foreground-secondary">
        <Eye aria-hidden="true" className="size-3.5" />
        <span className="min-w-0 flex-1 truncate">{m.free_chat_filter_banner({ lane: laneTitle(filtered, m.free_chat_lane_word()) })}</span>
        <Button size="xs" variant="ghost" onClick={() => c.setViewLane(undefined)}><X />{m.free_chat_filter_clear()}</Button>
      </div> : null}
      <div ref={top} className="h-px" />
      {c.loadingOlder ? <div className="flex justify-center py-2"><Spinner className="size-4 text-muted-foreground" /></div> : null}
      {segments.map((segment, index) => {
        const lane = c.laneById(segment.laneId)
        const open = isOpen(segment)
        const carry = segmentCarry(segment, marks)
        const firstOfLane = segments.findIndex(item => item.laneId === segment.laneId) === index
        return <section key={segment.key} id={`free-chat-segment-${segment.key}`} data-lane-id={segment.laneId} aria-label={lane ? laneTitle(lane, m.free_chat_lane_word()) : undefined} className="grid gap-1">
          {lane ? <SegmentRow lane={lane} open={open} active={segment.laneId === activeLaneId} turns={segment.turns} carry={carry} first={firstOfLane}
            generating={Boolean(lastAnswer(segment.laneId) && isGenerating(lastAnswer(segment.laneId)!))}
            unread={!open && c.timelineViews[segment.laneId]?.seenAnswer !== undefined && c.timelineViews[segment.laneId]?.seenAnswer !== answerStamp(lastAnswer(segment.laneId))}
            toggle={() => {
              stick.current = false
              const section = document.getElementById(`free-chat-segment-${segment.key}`)
              const before = section?.getBoundingClientRect().top
              c.setLaneOpen(segment.laneId, !open, answerStamp(lastAnswer(segment.laneId)))
              requestAnimationFrame(() => {
                if (section && before !== undefined && scroller.current) scroller.current.scrollTop += section.getBoundingClientRect().top - before
              })
            }} /> : null}
          {open ? <div className="grid gap-5 pt-2 pb-4">
            {segment.messages.map((message, position) => {
              if (message.role === 'assistant' && compression.has(message.id)) return null
              if (message.role === 'user' && isCompressionMessage(message)) {
                return <CompressionCard key={message.id} request={message} summary={answerOf.get(message.orderIndex + 1)} />
              }
              const latest = latestByLane.get(segment.laneId)
              const compaction = segment.laneId === activeLaneId ? c.activeLane?.compaction : undefined
              const next = segment.messages[position + 1]
              const showMarker = compaction?.status === 'active' && message.orderIndex <= compaction.upToOrder && (!next || next.orderIndex > compaction.upToOrder)
              return <Fragment key={message.id}>
                <MessageItem message={message} mark={marks.get(message.id) ?? 'none'} highlighted={highlight === message.id}
                  continued={Boolean(next && !showMarker && !compression.has(next.id) && !isCompressionMessage(next) && marks.get(next.id) === marks.get(message.id))}
                  latest={message.id === latest?.user || message.id === latest?.assistant} />
                {showMarker && c.activeLane ? <CompactionMarker lane={c.activeLane} /> : null}
              </Fragment>
            })}
          </div> : null}
        </section>
      })}
      {!c.loading && !visible.length ? <EmptyLane /> : null}
    </div>
  </div>
}

function SegmentRow({ lane, open, active, turns, carry, toggle, first, generating, unread }: {
  lane: NonNullable<ReturnType<ReturnType<typeof useConversationController>['laneById']>>
  open: boolean
  active: boolean
  turns: number
  carry: { mark: ContextMark; turns: number }
  toggle(): void
  generating: boolean
  unread: boolean
  first: boolean
}) {
  const m = useMessages()
  const c = useConversationController()
  const carried = carry.mark === 'turns' || carry.mark === 'own' ? m.free_chat_segment_carried({ count: carry.turns })
    : carry.mark === 'reference' ? m.free_chat_segment_reference({ count: carry.turns })
      : carry.mark === 'summary' ? m.free_chat_segment_summary({ count: carry.turns })
        : carry.mark === 'compacted' ? m.free_chat_segment_compacted() : m.free_chat_segment_not_carried()
  return <div className="flex min-w-0 items-center gap-1">
    <button type="button" onClick={toggle} aria-expanded={open}
    className="group/segment flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
    <ChevronRight aria-hidden="true" className={cn('size-3.5 flex-none transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
    <Layers aria-hidden="true" className="size-3.5 flex-none" />
    <span className="min-w-0 truncate text-caption font-medium text-foreground-secondary group-hover/segment:text-foreground">{laneTitle(lane, m.free_chat_lane_word())}</span>
    {active ? <span className="flex-none rounded-sm bg-primary/10 px-1.5 text-micro font-medium text-primary">{m.free_chat_lane_current()}</span> : null}
    <span className="flex-none tabular-nums">{m.free_chat_segment_turns({ count: turns })}</span>
    {active && first ? <span className="hidden min-w-0 truncate sm:inline">{carryDescription(lane.carry, c.lanes, m)}</span> : null}
    {!open && generating ? <span className="ml-auto inline-flex flex-none items-center gap-1"><Spinner className="size-3" />{m.free_chat_running()}</span>
      : unread ? <span className="ml-auto flex-none text-primary">{m.free_chat_lane_new_reply()}</span> : null}
    {/* What the active lane takes from this lane: a status, not a link, so no link colour. */}
    {!active ? <span className="ml-auto inline-flex flex-none items-center gap-1.5 rounded-sm bg-muted px-1.5 py-0.5 leading-4 text-foreground-secondary">
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', carry.mark === 'none' ? 'bg-foreground-faint' : carry.mark === 'compacted' ? 'bg-foreground-quaternary' : 'bg-primary')} />
      {carried}
    </span> : null}
    </button>
    <LaneDetailsMenu lane={lane} />
  </div>
}

function EmptyLane() {
  const m = useMessages()
  const c = useConversationController()
  if (c.activeLane?.status === 'preparing') return null
  return <PanelEmpty className="py-16" icon={<MessageSquareText />} title={m.free_chat_empty_lane_title()} description={m.free_chat_empty_lane_hint()} />
}
