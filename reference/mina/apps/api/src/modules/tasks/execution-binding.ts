/** Carries private credential-version identity through task lifecycle object spreads without JSON exposure. */
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import type { Task, TaskStatus } from '@mina/contracts/modules/tasks'

const executionBindingKey: unique symbol = Symbol('mina.task.executionBinding')

/**
 * The upstream that accepted a task's submission. A provider task id only exists on the channel
 * that issued it, so poll and cancel must go back to this exact channel or connection version.
 */
export type TaskRoute =
  | { source: 'system'; channelId: string }
  | { source: 'user'; credentialVersionId: string }

export interface TaskExecutionBinding {
  /** Which pool pays: chosen when the task is created, before any channel is. */
  source: CredentialSource
  /** Set once a channel accepted the submission (`TaskRoute`). */
  credentialVersionId?: string
  platformChannelId?: string
  /**
   * Real-person tasks: the review space their media are registered in, chosen at creation. Every
   * connection that later carries the task must see that space (docs/design/media-review).
   */
  reviewSpace?: string
  /** No keys or prompts. The media digest pins inputs once any deferred frame has been selected. */
  authorization?: { workflowId: string; realPersonMode: boolean; mediaHash: string; usageHash: string; credits: number }
  /** Private fencing identity; deliberately absent from the public task JSON. */
  lease?: { token: string; status: TaskStatus }
}

export class TaskExecutionLostError extends Error {
  constructor(readonly taskId: string) {
    super(`Task ${taskId} no longer owns this execution.`)
    this.name = 'TaskExecutionLostError'
  }
}

type TaskWithExecutionBinding = Task & { [executionBindingKey]?: TaskExecutionBinding }

export const withTaskExecutionBinding = (task: Task, binding: TaskExecutionBinding): Task => {
  const boundTask: TaskWithExecutionBinding = { ...task }
  boundTask[executionBindingKey] = binding
  return boundTask
}

/** Records the accepting channel on the task, so every later write keeps it. */
export const withTaskRoute = (task: Task, route: TaskRoute | undefined): Task => {
  if (!route) return task
  const binding = getTaskExecutionBinding(task)
  const { credentialVersionId: _version, platformChannelId: _channel, ...rest } = binding
  return withTaskExecutionBinding(task, route.source === 'system'
    ? { ...rest, source: binding.source, platformChannelId: route.channelId }
    : { ...rest, source: binding.source, credentialVersionId: route.credentialVersionId })
}

/** The route a submitted task is pinned to, when one was recorded. */
export const taskRouteOf = (binding: TaskExecutionBinding): TaskRoute | undefined =>
  binding.platformChannelId ? { source: 'system', channelId: binding.platformChannelId }
    : binding.credentialVersionId ? { source: 'user', credentialVersionId: binding.credentialVersionId }
      : undefined

/** Untrusted receipt JSON back into a route; anything malformed is ignored rather than trusted. */
export const parseTaskRoute = (value: unknown): TaskRoute | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const route = value as Record<string, unknown>
  if (route.source === 'system' && typeof route.channelId === 'string' && route.channelId) return { source: 'system', channelId: route.channelId }
  if (route.source === 'user' && typeof route.credentialVersionId === 'string' && route.credentialVersionId) return { source: 'user', credentialVersionId: route.credentialVersionId }
  return undefined
}

export const getTaskExecutionBinding = (task: Task): TaskExecutionBinding =>
  (task as TaskWithExecutionBinding)[executionBindingKey]
  ?? { source: task.cost.billingMode === 'byok' ? 'user' : 'system' }
