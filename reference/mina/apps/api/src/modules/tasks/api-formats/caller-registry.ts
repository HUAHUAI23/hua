/**
 * Every model caller, by API format and model. A format serves the models it has callers for; a
 * connection whose upstream speaks a format without a caller for the task's model is skipped.
 */
import type { Task } from '@mina/contracts/modules/tasks'
import { apiFormatOf, isMediaModelProvider, officialUpstream } from '@mina/contracts/schemas/ai-upstreams'

import { modelKey, type ModelKey } from '../models/model-key'
import type { ApiFormat, ModelCaller } from './model-caller'

const callerKey = (format: ApiFormat, key: ModelKey): string => `${format}|${modelKey(key)}`

/**
 * The format a task goes out in when no connection says otherwise: its vendor's own, or, for a
 * provider outside the upstream registry, the provider id itself.
 */
export const vendorFormat = (provider: string): ApiFormat =>
  isMediaModelProvider(provider) ? apiFormatOf(officialUpstream(provider), provider)! : provider

export class CallerRegistry {
  readonly #callers = new Map<string, ModelCaller>()

  /**
   * Registers a caller under its own format, or under another one that sends this model the same
   * way: a relay format that differs from the vendor's only for some models reuses the vendor's
   * callers for the rest (for example, a compatible Ark model caller registered under a relay format).
   */
  register(caller: ModelCaller, format: ApiFormat = caller.format): void {
    const key = callerKey(format, caller.key)
    if (this.#callers.has(key)) throw new Error(`Duplicate model caller registration: ${key}`)
    this.#callers.set(key, caller)
  }

  find(format: ApiFormat, task: Pick<Task, 'kind' | 'provider' | 'model'>): ModelCaller | undefined {
    return this.#callers.get(callerKey(format, { kind: task.kind, provider: task.provider, model: task.model }))
  }

  list(): ModelCaller[] {
    return [...this.#callers.values()]
  }
}
