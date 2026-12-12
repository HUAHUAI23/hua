import { useMemo, useState } from 'react'
import type { RefObject } from 'react'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'
import { MessageSquareText, Search } from 'lucide-react'

import { useMessages } from '../../../../app/i18n-provider'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { messageRailLabel } from '../domain/message-summary'

interface AgentMessageNavigatorProps {
  messages: ChatMessage[]
  onJump(messageId: string): void
  scrollRef: RefObject<HTMLElement | null>
}

export const messageRoleLabel = (role: ChatMessage['role'], m: WebMessages): string => {
  if (role === 'assistant') {
    return m.workflow_canvas_agent_role_assistant()
  }
  if (role === 'user') {
    return m.workflow_canvas_agent_role_user()
  }
  return m.workflow_canvas_agent_role_system()
}

const oneDayMs = 24 * 60 * 60 * 1000

export const formatAgentMessageNavigatorTime = (value: string, now: Date = new Date()): string => {
  const date = new Date(value)
  const nowTime = now.getTime()
  const dateTime = date.getTime()
  if (Number.isNaN(dateTime) || Number.isNaN(nowTime)) {
    return ''
  }
  const sameYear = date.getFullYear() === now.getFullYear()
  const withinOneDay = Math.abs(nowTime - dateTime) < oneDayMs
  if (!withinOneDay) {
    return new Intl.DateTimeFormat(undefined, {
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      month: '2-digit',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(date)
  }
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

const messageCreatedAtTime = (message: ChatMessage): number => {
  const time = new Date(message.createdAt).getTime()
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time
}

export const sortAgentNavigatorMessages = (messages: ChatMessage[]): ChatMessage[] =>
  messages
    .filter((message) => message.role !== 'system')
    .map((message, index) => ({ index, message }))
    .sort((left, right) => {
      const byCreatedAt = messageCreatedAtTime(right.message) - messageCreatedAtTime(left.message)
      return byCreatedAt === 0 ? left.index - right.index : byCreatedAt
    })
    .map((entry) => entry.message)

export function AgentMessageNavigator({ messages, onJump, scrollRef }: AgentMessageNavigatorProps) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const navigableMessages = useMemo(
    () => sortAgentNavigatorMessages(messages),
    [messages],
  )
  const filteredMessages = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    if (!normalizedQuery) {
      return navigableMessages
    }
    return navigableMessages.filter((message) => (
      messageRailLabel(message, m).toLowerCase().includes(normalizedQuery) ||
      message.role.toLowerCase().includes(normalizedQuery)
    ))
  }, [m, navigableMessages, query])

  const jumpToMessage = (messageId: string) => {
    const container = scrollRef.current
    const el = container?.querySelector<HTMLElement>(`[data-agent-message-id="${messageId}"]`)
    if (!container || !el) {
      return
    }
    const top = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 12
    container.scrollTo({ behavior: 'smooth', top: Math.max(0, top) })
    onJump(messageId)
    setOpen(false)
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <HoverTooltip disabled={open} label={m.workflow_canvas_agent_rail_label()} side="bottom">
        <PopoverTrigger
          aria-expanded={open}
          aria-label={m.workflow_canvas_agent_rail_label()}
          className="inline-flex size-7 items-center justify-center rounded-md text-foreground transition-colors hover:bg-accent disabled:text-foreground-faint data-[state=open]:bg-accent [&_svg]:size-4"
          disabled={navigableMessages.length === 0}
        >
          <MessageSquareText aria-hidden="true" />
        </PopoverTrigger>
      </HoverTooltip>
      <PopoverContent
        align="end"
        className="w-[min(20rem,calc(100vw_-_2rem))] gap-2 p-2 text-foreground"
        side="bottom"
        sideOffset={6}
      >
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-8 pl-8 text-caption"
            onChange={(event) => setQuery(event.target.value)}
            placeholder={m.workflow_canvas_agent_rail_label()}
            value={query}
          />
        </div>
        <div className="max-h-[min(26rem,56dvh)] overflow-y-auto pr-0.5">
          {filteredMessages.length > 0 ? (
            <div className="grid gap-1">
              {filteredMessages.map((message) => {
                const label = messageRailLabel(message, m)
                const time = formatAgentMessageNavigatorTime(message.createdAt)
                return (
                  <button
                    className="grid min-w-0 gap-1 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    key={message.id}
                    onClick={() => jumpToMessage(message.id)}
                    type="button"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          'rounded-sm px-1.5 py-0.5 text-micro font-medium uppercase leading-none',
                          message.role === 'user'
                            ? 'bg-foreground text-background'
                            : 'bg-surface-container-high text-foreground-secondary',
                        )}
                      >
                        {messageRoleLabel(message.role, m)}
                      </span>
                      {time ? (
                        <span className="text-micro font-medium text-foreground-quaternary">{time}</span>
                      ) : null}
                    </span>
                    <span className="line-clamp-2 min-w-0 text-caption leading-5 text-foreground-secondary">
                      {label}
                    </span>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="grid min-h-20 place-items-center text-xs font-medium text-foreground-quaternary">
              {m.workflow_canvas_agent_command_empty()}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
