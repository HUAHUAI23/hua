import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { formatRelativeTime } from '@mina/i18n'
import type { AgentCard, AgentSessionSummary } from '@mina/contracts/modules/agent-kernel'
import { ArrowRight, Clapperboard } from 'lucide-react'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { agentKeys } from '../api/agent-keys'
import { agentsClient } from '../api/agents-client'
import { messageByKey, statusLabel } from '../domain/agent-copy'

const focusRing = 'focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'

/** The plaza (docs/design/agent-plaza/01 §1): the agents on offer, and the sessions to come back to. */
export function PlazaPage() {
  const { messages: m } = useI18n()
  const agents = useQuery({ queryKey: agentKeys.catalog(), queryFn: agentsClient.catalog, staleTime: 60_000 })
  const sessions = useQuery({ queryKey: agentKeys.sessions(), queryFn: ({ signal }) => agentsClient.sessions.list({ limit: 12 }, signal),
    // The list is a few rows of state; refreshing while something is in flight keeps "running" honest without a socket per row.
    refetchInterval: query => query.state.data?.items.some(item => item.status === 'running' || item.status === 'waiting_jobs' || item.workStatus === 'working' || item.workStatus === 'reconciling') ? 8_000 : false })
  return <div className="h-full min-h-0 overflow-y-auto bg-background text-foreground">
    {/* One reading column: the agents and the sessions share its edges, however many there are of either. */}
    <div className="mx-auto grid w-full max-w-3xl gap-10 px-8 py-12 max-md:gap-8 max-md:px-5 max-md:py-6">
      <h1 className="m-0 text-xl leading-tight font-semibold tracking-tight">{m.agent_plaza_title()}</h1>
      <section aria-label={m.agent_plaza_title()} className="grid gap-2">
        {agents.isPending ? <Skeleton className="h-20 rounded-md" /> : null}
        {agents.data?.map(agent => <AgentCardLink key={agent.key} agent={agent} />)}
      </section>
      {sessions.data?.items.length ? <section aria-labelledby="agent-recent-heading" className="grid gap-2">
        <h2 id="agent-recent-heading" className="m-0 text-xs font-medium text-muted-foreground">{m.agent_plaza_recent()}</h2>
        <ul className="-mx-2.5 m-0 grid list-none gap-px p-0">
          {sessions.data.items.map(session => <li key={session.id}><SessionRow session={session} agents={agents.data ?? []} /></li>)}
        </ul>
      </section> : null}
    </div>
  </div>
}

function AgentCardLink({ agent }: { agent: AgentCard }) {
  const { messages: m } = useI18n()
  return <Link to="/agents/$agentKey" params={{ agentKey: agent.key }}
    className={cn('group flex min-w-0 items-center gap-4 rounded-md border border-border bg-background p-4 transition-colors hover:bg-accent', focusRing)}>
    <span className="grid size-10 flex-none place-items-center rounded-md bg-foreground text-background"><Clapperboard aria-hidden="true" className="size-5" /></span>
    <span className="grid min-w-0 flex-1 gap-0.5">
      <span className="truncate text-sm font-semibold text-foreground">{messageByKey(m, agent.titleMessageKey)}</span>
      <span className="truncate text-sm text-foreground-secondary">{messageByKey(m, agent.descriptionMessageKey)}</span>
      <span className="truncate text-xs text-muted-foreground">{agent.highlights.map(key => messageByKey(m, key)).join(' · ')}</span>
    </span>
    <span className="inline-flex flex-none items-center gap-1 text-sm font-medium text-foreground max-sm:hidden">
      {m.agent_plaza_start()}<ArrowRight aria-hidden="true" className="size-3.5 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
    </span>
  </Link>
}

function SessionRow({ session, agents }: { session: AgentSessionSummary; agents: readonly AgentCard[] }) {
  const { messages: m, locale } = useI18n()
  const agent = agents.find(candidate => candidate.key === session.agentKey)
  const waiting = session.status === 'waiting_user'
  const active = session.status === 'running' || session.status === 'waiting_jobs' || session.workStatus === 'working'
  return <Link to="/agents/s/$sessionId" params={{ sessionId: session.id }}
    className={cn('flex min-h-11 min-w-0 items-center gap-3 rounded-md px-2.5 py-2 text-sm hover:bg-accent', focusRing)}>
    <span aria-hidden="true" className={cn('size-1.5 flex-none rounded-full',
      waiting ? 'bg-primary' : active ? 'animate-pulse bg-foreground-quaternary motion-reduce:animate-none' : session.status === 'failed' ? 'bg-destructive' : 'bg-border')} />
    <span className="min-w-0 flex-1 truncate text-foreground">{session.title ?? m.agent_session_untitled()}</span>
    {agent ? <span className="flex-none text-xs text-muted-foreground max-sm:hidden">{messageByKey(m, agent.titleMessageKey)}</span> : null}
    <span className={cn('flex-none text-xs tabular-nums', waiting ? 'text-foreground' : 'text-muted-foreground')}>{statusLabel(m, session.status, { openGates: session.openGates, activeJobs: session.activeJobs, workStatus: session.workStatus })}</span>
    <span className="w-20 flex-none text-right text-xs text-muted-foreground tabular-nums max-sm:hidden">{formatRelativeTime(session.lastActivityAt, locale)}</span>
  </Link>
}
