/** A lost route chunk needs a reload, but the author decides when to interrupt their work. */
let failed = false
const listeners = new Set<() => void>()

export const hasChunkLoadFailure = () => failed
export const subscribeChunkLoadFailure = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// Registered before mounting React so an initial lazy-route failure is retained too.
export const registerChunkLoadRecovery = () => {
  window.addEventListener('vite:preloadError', () => {
    failed = true
    listeners.forEach(listener => listener())
  })
}
