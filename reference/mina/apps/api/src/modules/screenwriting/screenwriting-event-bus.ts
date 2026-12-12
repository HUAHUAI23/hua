import type { ScriptRunEvent } from '@mina/contracts/modules/screenwriting'

type ScriptEventListener = (event: ScriptRunEvent) => void

export interface ScriptEventBus {
  publish(event: ScriptRunEvent): void
  subscribe(scriptId: string, listener: ScriptEventListener): () => void
}

export class InMemoryScriptEventBus implements ScriptEventBus {
  readonly #listeners = new Map<string, Set<ScriptEventListener>>()

  publish(event: ScriptRunEvent): void {
    for (const listener of this.#listeners.get(event.scriptId) ?? []) listener(event)
  }

  subscribe(scriptId: string, listener: ScriptEventListener): () => void {
    const listeners = this.#listeners.get(scriptId) ?? new Set<ScriptEventListener>()
    listeners.add(listener)
    this.#listeners.set(scriptId, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.#listeners.delete(scriptId)
    }
  }
}
