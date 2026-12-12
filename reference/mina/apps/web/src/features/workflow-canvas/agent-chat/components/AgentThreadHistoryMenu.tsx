import { useEffect, useMemo, useState } from 'react'
import { History, Search } from 'lucide-react'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { filterThreadsByQuery, threadLabel } from '../domain/thread-search'
import type { AgentChatThreadController } from '../api/use-agent-chat-thread'

interface AgentThreadHistoryMenuProps {
  controller: AgentChatThreadController
}

/** Dropdown that lists every conversation in the workflow with search + selection. */
export function AgentThreadHistoryMenu({ controller }: AgentThreadHistoryMenuProps) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const untitledLabel = m.workflow_canvas_agent_conversation_untitled()

  useEffect(() => {
    if (!open) {
      setQuery('')
    }
  }, [open])

  const results = useMemo(
    () => filterThreadsByQuery(controller.threads, query, untitledLabel),
    [controller.threads, query, untitledLabel],
  )

  const selectThread = (threadId: string) => {
    controller.selectThread(threadId)
    setOpen(false)
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <HoverTooltip disabled={open} label={m.workflow_canvas_agent_conversation_history()} side="bottom">
        <PopoverTrigger
          aria-expanded={open}
          aria-label={m.workflow_canvas_agent_conversation_history()}
          className="inline-flex size-7 items-center justify-center rounded-md text-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent [&_svg]:size-4"
        >
          <History aria-hidden="true" />
        </PopoverTrigger>
      </HoverTooltip>
      <PopoverContent
        align="end"
        className="w-[min(20rem,calc(100vw_-_2rem))] gap-2 p-2 text-foreground"
        side="bottom"
        sideOffset={8}
      >
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            className="h-8 pl-8 text-caption"
            onChange={(event) => setQuery(event.target.value)}
            placeholder={m.workflow_canvas_agent_conversation_search()}
            value={query}
          />
        </div>
        <div className="max-h-[min(24rem,52dvh)] overflow-y-auto pr-0.5">
          {controller.threads.length === 0 ? (
            <div className="grid min-h-20 place-items-center text-center text-xs font-medium text-foreground-quaternary">
              {m.workflow_canvas_agent_conversation_history_empty()}
            </div>
          ) : results.length === 0 ? (
            <div className="grid min-h-20 place-items-center text-center text-xs font-medium text-foreground-quaternary">
              {m.workflow_canvas_agent_conversation_history_no_results()}
            </div>
          ) : (
            <ul className="grid gap-1">
              {results.map((thread) => {
                const active = thread.id === controller.activeThread?.id
                return (
                  <li key={thread.id}>
                    <button
                      aria-current={active}
                      className={cn(
                        'grid w-full min-w-0 gap-0.5 truncate rounded-md px-2.5 py-2 text-left text-caption leading-5 transition-colors focus-visible:outline-none',
                        active
                          ? 'bg-surface-container-high font-medium text-foreground focus-visible:bg-accent'
                          : 'text-foreground-secondary hover:bg-accent focus-visible:bg-accent',
                      )}
                      onClick={() => selectThread(thread.id)}
                      title={threadLabel(thread, untitledLabel)}
                      type="button"
                    >
                      {threadLabel(thread, untitledLabel)}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {controller.hasMoreThreads && !query ? (
            <button
              className="mt-1 h-8 w-full rounded-md text-center text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:outline-none"
              disabled={controller.isLoadingMoreThreads}
              onClick={controller.loadMoreThreads}
              type="button"
            >
              {controller.isLoadingMoreThreads
                ? m.workflow_canvas_agent_conversation_history_loading_more()
                : m.workflow_canvas_agent_conversation_history_load_more()}
            </button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
