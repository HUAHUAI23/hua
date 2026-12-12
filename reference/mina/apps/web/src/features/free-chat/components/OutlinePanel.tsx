import { useEffect, useMemo, useState } from 'react'
import { FileText, GitCommitVertical } from 'lucide-react'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { useOutline } from '../api/use-free-chat'
import { laneTitle } from '../domain/lane-label'
import { groupOutline } from '../domain/outline'
import { useConversationController } from './conversation-context'
import { FloatingPanel } from './FloatingPanel'
import { PanelEmpty } from './PanelEmpty'

/**
 * The timeline (docs/design/free-chat/04 §4.6; "outline" in code) as a floating card: every question by lane, outputs
 * marked under the question whose answer they came from; the one in view is highlighted, a click
 * goes there and leaves the card open. On narrower screens it floats over the conversation.
 */
export function OutlinePanel() {
  const m = useMessages()
  const c = useConversationController()
  const outline = useOutline(c.id, true)
  const [current, setCurrent] = useState<string>()
  const byOrder = useMemo(() => new Map(c.messages.map(message => [message.id, message.orderIndex])), [c.messages])
  const questionOf = useMemo(() => {
    const byOrderIndex = new Map(c.messages.map(message => [message.orderIndex, message.id]))
    return (answerId: string) => { const order = byOrder.get(answerId); return order === undefined ? undefined : byOrderIndex.get(order - 1) }
  }, [byOrder, c.messages])
  const groups = useMemo(() => groupOutline(outline.data, c.conversation?.outputs ?? [], questionOf), [c.conversation?.outputs, outline.data, questionOf])
  const count = outline.data?.items.length ?? 0

  // The question nearest the top of the reading area is the current one.
  useEffect(() => {
    const nodes = [...document.querySelectorAll<HTMLElement>('article[data-role="user"]')]
    if (!nodes.length) return
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry => entry.isIntersecting).sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top)[0]
      if (visible) setCurrent(visible.target.id.replace('free-chat-message-', ''))
    }, { rootMargin: '-15% 0px -60% 0px' })
    for (const node of nodes) observer.observe(node)
    return () => observer.disconnect()
  }, [c.messages.length, c.viewLane])

  return <FloatingPanel fit label={m.free_chat_outline()} title={m.free_chat_outline()} closeLabel={m.free_chat_outline_hide()} onClose={c.toggleOutline}
    actions={count ? <span className="px-1 text-xs text-muted-foreground tabular-nums">{m.free_chat_outline_count({ count })}</span> : null}
    className="w-72 max-w-[calc(100vw-1.5rem)] max-xl:pointer-events-none max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:z-20">
    <nav aria-label={m.free_chat_outline()} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
      {outline.isLoading ? <div className="flex justify-center py-6"><Spinner className="size-4 text-muted-foreground" /></div> : null}
      {!groups.length && !outline.isLoading ? <PanelEmpty className="py-6" icon={<GitCommitVertical />} title={m.free_chat_outline_empty_title()} description={m.free_chat_outline_empty()} /> : null}
      {groups.map((group, index) => {
        const lane = c.laneById(group.laneId)
        const active = group.laneId === c.activeLane?.id
        return <section key={`${group.laneId}:${index}`} className="grid pt-1 pb-2 last:pb-0">
          <h3 className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-xs">
            <span className={cn('min-w-0 truncate', active ? 'font-medium text-foreground' : 'text-muted-foreground')}>{lane ? laneTitle(lane, m.free_chat_lane_word()) : '—'}</span>
            {active ? <span className="flex-none rounded-sm bg-accent px-1.5 text-micro leading-4 text-foreground-secondary">{m.free_chat_lane_current()}</span> : null}
          </h3>
          {/* Questions hang off one hairline; the one in view takes the selection colour on it. */}
          <ol className="ml-3 grid border-l border-border">
            {group.items.map(item => <li key={item.messageId} className="grid">
              <button type="button" onClick={() => c.jumpTo(item.messageId)} title={item.preview} aria-current={current === item.messageId ? 'location' : undefined}
                className={cn('-ml-px min-h-8 truncate rounded-r-md border-l-2 border-transparent py-1.5 pr-2 pl-3 text-left text-caption leading-5 text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
                  current === item.messageId && 'border-primary bg-accent font-medium text-foreground')}>
                {item.preview || '…'}
              </button>
              {item.outputs.map(output => <button key={output.id} type="button" onClick={() => c.openOutputs(output.id)}
                className="ml-3 flex min-h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
                <FileText aria-hidden="true" className="size-3.5 flex-none" /><span className="truncate">{output.name}</span>
              </button>)}
            </li>)}
          </ol>
        </section>
      })}
      {outline.data?.truncated ? <p className="px-2 pt-2 text-xs text-muted-foreground">{m.free_chat_outline_truncated()}</p> : null}
    </nav>
  </FloatingPanel>
}
