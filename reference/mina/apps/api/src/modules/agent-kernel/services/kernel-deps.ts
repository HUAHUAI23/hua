import type { MinaLocale } from '@mina/i18n'

import type { AgentKernelRepository, AgentObjectiveMetrics, SessionRecord } from '../agent-kernel.repository'
import type { SessionRef } from '../public/capability'
import { digest } from '../public/execution-identity'
import type { AgentCatalog } from '../public/manifest'
import type { MaterialReader, ObjectiveModelBudgetPort, SessionAddress, Transcript, TurnRunner } from '../public/ports'

export interface KernelLimits {
  /** Model steps one reasoning segment may take. */
  maxRunSteps: number
  /** Model steps per scheduling segment; automatic continuation starts a fresh segment. */
  maxTurnSteps: number
  /** Background jobs one session may have running. */
  maxActiveJobs: number
  /** Working transcript threshold; rolling handoff requests still use the normal model budget. */
  contextTokenBudget: number
  /** Days a deleted session stays restorable before it is removed for good. */
  deletedRetentionDays: number
  /** Days the step-by-step record of a reply is kept; the reply itself is kept with the session. */
  processRetentionDays: number
}

export const DEFAULT_KERNEL_LIMITS: KernelLimits = { maxRunSteps: 12, maxTurnSteps: 40, maxActiveJobs: 6, contextTokenBudget: 60_000, deletedRetentionDays: 7, processRetentionDays: 30 }

export interface KernelLogger {
  warn(context: Record<string, unknown>, message: string): void
  error(context: Record<string, unknown>, message: string): void
}

export interface KernelDeps {
  repository: AgentKernelRepository
  observe?: import('../execution-observations').ExecutionObserver
  executionMode?(accountId: string, tool: string): 'compatible' | 'compare' | 'active' | 'suspended'
  catalog: AgentCatalog
  runner: TurnRunner
  transcript: Transcript
  materials?: MaterialReader
  modelBudget?: ObjectiveModelBudgetPort
  limits?: () => Partial<KernelLimits>
  now?: () => number
  logger?: KernelLogger
  /** Runs work that must happen after the caller's transaction commits; tests replace it to run inline. */
  defer?: (work: () => Promise<void>) => void
}

export const kernelLimits = (deps: KernelDeps): KernelLimits => ({ ...DEFAULT_KERNEL_LIMITS, ...deps.limits?.() })
export const nowIso = (deps: KernelDeps): string => new Date((deps.now ?? Date.now)()).toISOString()
export const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`

export const addressOf = (session: SessionRecord): SessionAddress => ({
  ...(session.settings?.editing === 'advanced' ? { linkedRoom: true } : {}),
  sessionId: session.id, accountId: session.accountId, userId: session.userId, threadId: session.threadId,
})

export const localeOf = (session: SessionRecord): MinaLocale => session.locale ?? 'en'

export const objectiveKeyOf = (session: SessionRecord) => digest([session.activeObjectiveId, session.workGoal])

export const refOf = (session: SessionRecord): SessionRef => ({
  sessionId: session.id, accountId: session.accountId, userId: session.userId, locale: localeOf(session),
  ...(session.activeObjectiveId ? { objectiveId: session.activeObjectiveId } : {}),
  objectiveKey: objectiveKeyOf(session),
  packState: key => session.workspaces[key]?.state,
  acceptedParts: (key, kind) => session.workspaces[key]?.acceptedParts?.[kind],
  autonomy: session.autonomy, settings: Object.freeze({ ...session.settings }),
})

/** A single read-only phase. Never share across steps, writes, admission or delivery. */
export const readPhase = (session: SessionRecord): NonNullable<SessionRef['reads']> => ({
  revision: session.revision, permissionRevision: session.permissionRevision, values: new Map(),
})

/** Best-effort quality counters. The objective state remains authoritative if a metrics write is delayed. */
export const recordObjectiveMetrics = async (
  deps: Pick<KernelDeps, 'repository' | 'logger'>,
  session: Pick<SessionRecord, 'id' | 'activeObjectiveId'>,
  patch: Partial<AgentObjectiveMetrics>,
): Promise<void> => {
  try {
    const objective = session.activeObjectiveId
      ? await deps.repository.findObjective(session.activeObjectiveId)
      : await deps.repository.findOpenObjective(session.id)
    if (!objective) return
    await deps.repository.incrementObjectiveMetrics(objective.id, patch)
  } catch (error) {
    // Quality telemetry is deliberately best effort. A metrics read/write outage must never
    // turn a successful model step or user control into an execution failure.
    deps.logger?.warn({ error, sessionId: session.id }, 'Agent objective metrics could not be recorded.')
  }
}
