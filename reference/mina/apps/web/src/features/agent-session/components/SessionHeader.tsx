import { RoomLink } from '../../agent-capabilities/production/editing/RoomLink'
import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, ListTodo, MoreHorizontal, PanelRight, Pause, Play, ShieldCheck, Square, Trash2, XCircle } from 'lucide-react'
import { AGENT_GOAL_MAX_CHARS } from '@mina/contracts/modules/agent-kernel'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { agentsClient } from '../../agent-plaza/api/agents-client'
import { AutonomyPicker } from '../../agent-plaza/components/AutonomyPicker'
import { BudgetField } from '../../agent-plaza/components/BudgetField'
import { messageByKey, statusLabel } from '../../agent-plaza/domain/agent-copy'
import { LanguageModelSwitcher } from '../../language-models/components/LanguageModelSwitcher'
import { sessionControl } from '../domain/panel-registry'
import { useSessionController } from './session-context'

/** A tool's display name; a tool this build has no name for shows its key. */
const toolName = (m: ReturnType<typeof useMessages>, tool: string): string => {
  const label = messageByKey(m, `agent_tool_${tool}`)
  return label === `agent_tool_${tool}` ? tool : label
}

/** The packs a session works with: those its artifacts come from, and those holding a workspace. */
export const sessionPacks = (session: { artifacts: ReadonlyArray<{ pack: string }>; workspaces: Record<string, unknown> }): string[] =>
  [...new Set([...session.artifacts.map(artifact => artifact.pack), ...Object.keys(session.workspaces)])]

/** One 44px row: where you are, how the agent is allowed to work, what it has spent. Everything else is in the overflow. */
export function SessionHeader({ canOpenPanel }: { canOpenPanel: boolean }) {
  const m = useMessages()
  const c = useSessionController()
  const navigate = useNavigate()
  const session = c.session
  const [renaming, setRenaming] = useState<string>()
  const [taskGoalOpen, setTaskGoalOpen] = useState(false)
  const [taskGoal, setTaskGoal] = useState('')
  if (!session) return <div className="h-12 flex-none" />
  const paused = session.status === 'paused'
  const failed = session.workMode === 'task' && session.workStatus === 'failed'
  const commitTitle = () => {
    const title = renaming?.trim()
    setRenaming(undefined)
    if (title && title !== session.title) void c.update({ title })
  }
  const remove = () => {
    void agentsClient.sessions.remove(session.id).then(() => navigate({ to: '/agents' })).catch(error => toast.error(getErrorMessage(error, m.agent_action_failed())))
  }
  const goalTooLong = taskGoal.trim().length > AGENT_GOAL_MAX_CHARS
  const startTask = async () => {
    const goal = taskGoal.trim()
    if (!goal || goalTooLong) return
    const updated = await c.update({ mode: 'task', workGoal: goal })
    if (!updated) return
    setTaskGoal('')
    setTaskGoalOpen(false)
  }
  // The task is going on: a turn running, background work, or the supervisor about to wake.
  const inFlight = session.executionPlans?.some(plan => plan.status === 'committed' && plan.settled < plan.quote.total)
  const active = inFlight || !paused && (session.status === 'running' || session.activeJobs > 0
    || (session.workMode === 'task' && ['active', 'waiting'].includes(session.objective?.status ?? '')))
  const usage = session.objective?.usage
  return <>
    <header className="flex h-12 flex-none items-center gap-1 px-3">
    <HoverTooltip label={m.agent_back_to_plaza()}><Button asChild size="icon-sm" variant="ghost" className="flex-none text-muted-foreground"><Link to="/agents" aria-label={m.agent_back_to_plaza()}><ArrowLeft /></Link></Button></HoverTooltip>
    <div className="flex min-w-0 flex-1 items-center gap-2 px-1">
      {renaming !== undefined
        ? <Input autoFocus value={renaming} aria-label={m.common_rename()} className="h-7 max-w-sm text-sm" onChange={event => setRenaming(event.target.value)} onBlur={commitTitle}
            onKeyDown={event => { if (event.key === 'Enter') commitTitle(); if (event.key === 'Escape') setRenaming(undefined) }} />
        : <button type="button" onClick={() => setRenaming(session.title ?? '')}
            className="min-w-0 truncate rounded-sm text-sm font-semibold text-foreground hover:underline hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
            {session.title ?? m.agent_session_untitled()}
          </button>}
      <span className="flex flex-none items-center gap-1.5 text-xs text-muted-foreground max-sm:hidden" role="status">
        {session.status === 'running' ? <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-foreground-quaternary motion-reduce:animate-none" /> : null}
        {c.endedGoal === 'cancelled' ? m.agent_execution_cancelled() : statusLabel(m, session.status, { openGates: session.openGates, activeJobs: session.activeJobs, workStatus: session.workStatus })}
      </span>
    </div>
    <div className="flex flex-none items-center gap-0.5">
      {usage ? <HoverTooltip label={usage.cacheReadTokens
        ? m.agent_usage_tokens_cached({ input: usage.inputTokens.toLocaleString(), cached: usage.cacheReadTokens.toLocaleString(), output: usage.outputTokens.toLocaleString() })
        : m.agent_usage_tokens({ input: usage.inputTokens.toLocaleString(), output: usage.outputTokens.toLocaleString() })}>
        <span className="px-1.5 text-xs tabular-nums text-muted-foreground max-md:hidden" aria-label={m.agent_usage_call_count({ calls: usage.calls })}>
          {m.agent_usage_call_count({ calls: usage.calls })}
        </span>
      </HoverTooltip> : null}
      {active ? <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs"><Square className="size-3 fill-current" />{m.agent_session_stop()}</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem onSelect={() => c.stop(false)}><Pause />{m.agent_session_stop_pause()}</DropdownMenuItem>
          {session.activeJobs > 0 || inFlight ? <DropdownMenuItem variant="destructive" onSelect={() => c.stop(true)}><XCircle />{m.agent_session_stop_cancel_jobs()}</DropdownMenuItem> : null}
        </DropdownMenuContent>
      </DropdownMenu> : null}
      {sessionPacks(session).map(pack => { const Control = sessionControl(pack); return Control ? <Control key={pack} session={session} /> : null })}
      <AutonomyPicker value={session.autonomy} policy={session.toolPolicy} onChange={autonomy => void c.update({ autonomy })} />
      <div className="max-sm:hidden"><BudgetField value={session.budget.limit} spent={session.budget.spent} reserved={session.budget.reserved}
        onChange={budget => void c.update({ budgetCredits: budget ?? null })} /></div>
      {/* The model that answers from the next message on; none chosen follows the account's default. */}
      <div className="min-w-0 max-md:hidden"><LanguageModelSwitcher use="canvas" value={session.model} onChange={model => void c.update({ model })} /></div>
      {canOpenPanel && !c.panel ? <HoverTooltip label={m.agent_workspace_open()}>
        <Button size="icon-sm" variant="ghost" aria-label={m.agent_workspace_open()} className="text-muted-foreground" onClick={() => c.openPanel(session.artifacts.find(artifact => artifact.exists)?.panel ?? session.artifacts[0]?.panel)}><PanelRight /></Button>
      </HoverTooltip> : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={m.agent_session_more()} className="text-muted-foreground"><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {session.workMode === 'conversation' ? <DropdownMenuItem onSelect={() => { setTaskGoal(''); setTaskGoalOpen(true) }}><ListTodo />{m.agent_session_start_task()}</DropdownMenuItem> : null}
          {!c.endedGoal ? <DropdownMenuItem disabled={c.resuming} onSelect={() => void c.update(failed ? { resume: true } : { paused: !paused })}>
            {paused || failed ? <><Play />{m.agent_session_resume()}</> : <><Pause />{m.agent_session_pause()}</>}
          </DropdownMenuItem> : null}
          {session.granted.map(tool => <DropdownMenuItem key={tool} onSelect={() => void c.update({ revokeGrants: [tool] })}>
            <ShieldCheck />{m.agent_session_revoke_grant({ tool: toolName(m, tool) })}
          </DropdownMenuItem>)}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={remove}><Trash2 />{m.agent_session_delete()}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {session.agentKey==='aigc' && session.settings?.editing==='advanced' && !!session.workspaces.production && <RoomLink compact sessionId={session.id}/>}
    </header>
    <Dialog open={taskGoalOpen} onOpenChange={setTaskGoalOpen}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.agent_session_start_task_title()}</DialogTitle>
          <DialogDescription>{m.agent_session_start_task_description()}</DialogDescription>
        </DialogHeader>
        <Textarea autoFocus value={taskGoal} aria-invalid={goalTooLong} aria-label={m.agent_session_task_goal()} placeholder={m.agent_session_task_goal_placeholder()}
          className="min-h-28 resize-y" onChange={event => setTaskGoal(event.target.value)} />
        <span className={goalTooLong ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {taskGoal.trim().length.toLocaleString()} / {AGENT_GOAL_MAX_CHARS.toLocaleString()}
        </span>
        <DialogFooter>
          <Button variant="outline" onClick={() => setTaskGoalOpen(false)}>{m.common_cancel()}</Button>
          <Button disabled={goalTooLong || !taskGoal.trim()} onClick={() => void startTask()}>{m.agent_session_start_task()}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
