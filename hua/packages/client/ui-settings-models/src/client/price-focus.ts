/** Holds a settings deep link until the settings page consumes it. */

/** Observable single-slot request, shaped for `useSyncExternalStore`. */
export interface PriceFocus<T = string> {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => T | undefined
  readonly request: (modelKey: T) => void
  readonly consume: () => void
}

/**
 * Create the request slot owned by one plugin activation.
 * @returns Slot keeping the latest request.
 */
export function createPriceFocus<T = string>(): PriceFocus<T> {
  let current: T | undefined
  const listeners = new Set<() => void>()
  const publish = (next: T | undefined): void => {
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
