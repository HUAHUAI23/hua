/** Keeps the latest test of each connection for one plugin activation, so reopening Settings keeps the status. */

import type { ConnectionTestState } from './connection-health-domain.ts'

/** Latest test per connection, shaped for `useSyncExternalStore`. */
export interface ConnectionTests {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => Readonly<Record<string, ConnectionTestState>>
  /** Mark a connection as testing and record what the probe returns, unless a later test or change replaced it. */
  readonly run: (id: string, probe: () => Promise<ConnectionTestState>) => Promise<ConnectionTestState>
  /** Forget a result that no longer describes the connection. */
  readonly clear: (id: string) => void
}

/**
 * Create the results owned by one plugin activation.
 * @returns Empty result store.
 */
export function createConnectionTests(): ConnectionTests {
  let results: Readonly<Record<string, ConnectionTestState>> = {}
  const sequences = new Map<string, number>()
  const listeners = new Set<() => void>()
  const publish = (next: Readonly<Record<string, ConnectionTestState>>): void => {
    results = next
    for (const listener of listeners) listener()
  }
  const advance = (id: string): number => {
    const sequence = (sequences.get(id) ?? 0) + 1
    sequences.set(id, sequence)
    return sequence
  }
  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => results,
    run: async (id, probe) => {
      const sequence = advance(id)
      publish({ ...results, [id]: { status: 'testing' } })
      const state = await probe()
      if (sequences.get(id) === sequence) publish({ ...results, [id]: state })
      return state
    },
    clear: id => {
      advance(id)
      if (!(id in results)) return
      const { [id]: _removed, ...rest } = results
      publish(rest)
    },
  }
}
