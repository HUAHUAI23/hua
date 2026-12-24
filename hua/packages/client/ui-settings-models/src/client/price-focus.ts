/** Holds the model a deep link asked to price until the settings page consumes it. */

/** Observable single-slot request, shaped for `useSyncExternalStore`. */
export interface PriceFocus {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => string | undefined
  readonly request: (modelKey: string) => void
  readonly consume: () => void
}

/**
 * Create the request slot owned by one plugin activation.
 * @returns Slot keeping the latest requested `provider/model` key.
 */
export function createPriceFocus(): PriceFocus {
  let current: string | undefined
  const listeners = new Set<() => void>()
  const publish = (next: string | undefined): void => {
    if (next === current) return
    current = next
    for (const listener of listeners) listener()
  }
  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => current,
    request: publish,
    consume: () => { publish(undefined) },
  }
}
