import { ActionsService } from './services/actions.service'
import { Dispatcher } from './services/dispatcher'
import { GatesService } from './services/gates.service'
import { JobsService } from './services/jobs.service'
import type { KernelDeps } from './services/kernel-deps'
import { SessionsService } from './services/sessions.service'
import { TurnsService } from './services/turns.service'
import { WakeService } from './services/wake.service'

/**
 * The agent kernel (docs/design/agent-plaza/02, 08): how a session runs, whatever the agent.
 * It knows sessions, items, tools, gates, jobs and budgets, and nothing about what any tool
 * makes. Everything outside reaches it through the ports in `public/ports.ts`.
 */
export const createAgentKernel = (deps: KernelDeps) => {
  const dispatcher = new Dispatcher(deps)
  const wake = new WakeService(deps)
  const turns = new TurnsService(deps, dispatcher, wake)
  const jobs = new JobsService(deps, dispatcher, wake, turns)
  const gates = new GatesService(deps, dispatcher, wake)
  const sessions = new SessionsService(deps, dispatcher, jobs, wake)
  const actions = new ActionsService(deps, dispatcher, wake)
  return {
    sessions, gates, wake,
    /** Inbound: tools the person runs from a workspace panel. */
    actions,
    /** Inbound: the conversation runtime opens, advances and settles reasoning segments here. */
    turns,
    /** Inbound: platform events about entities a job waits on. */
    signals: { targetSettled: jobs.targetSettled.bind(jobs) },
    /** Scheduler phase. */
    maintenance: { advance: () => jobs.advance() },
    drain: () => turns.drain(),
  }
}

export type AgentKernel = ReturnType<typeof createAgentKernel>
