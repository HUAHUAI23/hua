import { ApiClientError } from '../../../lib/http'

const inFlight = new Map<string, Promise<unknown>>()
const unresolved = new Map<string, string>()

// Keep only opaque request IDs across reloads. Losing the HTTP response must not start another paid run.
function remember(key: string, id?: string) {
  if (id) unresolved.set(key, id)
  else unresolved.delete(key)
  try {
    if (id) sessionStorage.setItem(key, id)
    else sessionStorage.removeItem(key)
  } catch { /* The in-memory guard still works without session storage. */ }
}

// An unresolved remake whose inputs have changed needs a new explicit click.
export class ManualRunChanged extends Error {}

export function manualRun<T>(workflowId: string, target: string,
  submit: (idempotencyKey: string) => Promise<T>): Promise<T> {
  const key = JSON.stringify(['mina:manual-run', workflowId, target])
  const active = inFlight.get(key)
  if (active) return active as Promise<T>
  let previous = unresolved.get(key)
  try { previous ??= sessionStorage.getItem(key) ?? undefined } catch { /* Storage may be disabled. */ }
  const id = previous ?? 'studio:' + crypto.randomUUID()
  remember(key, id)
  const pending = Promise.resolve().then(() => submit(id)).then(result => {
    remember(key)
    return result
  }, error => {
    // Timeouts and server errors have unknown outcomes. Only a definitive rejection frees the key.
    if (error instanceof ManualRunChanged || error instanceof ApiClientError && error.status >= 400 && error.status < 500 && error.status !== 408) remember(key)
    throw error
  }).finally(() => { inFlight.delete(key) })
  inFlight.set(key, pending)
  return pending
}
