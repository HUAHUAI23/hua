import type { ModelCallProgress } from '@mina/contracts/schemas/model-call'
import { withAbort } from '../../modules/chat/run-control'

/** One write in flight, one latest snapshot pending; a slow store cannot build an unbounded queue. */
export function createModelProgressPublisher(sink: ((progress: ModelCallProgress) => void | Promise<void>) | undefined,
  onError: (error: unknown) => void) {
  let latest: ModelCallProgress | undefined, pending: Promise<void> | undefined, failure: unknown, stopped = false
  const publish = (progress: ModelCallProgress) => {
    if (!sink || failure !== undefined || stopped) return
    latest = progress
    if (pending) return
    pending = (async () => {
      while (latest) { const current = latest; latest = undefined; await sink(current) }
    })().catch(error => { failure = error; latest = undefined; onError(error) }).finally(() => {
      pending = undefined
      if (latest) publish(latest)
    })
  }
  return { publish, error: () => failure, stop() { stopped = true; latest = undefined },
    async flush(signal?: AbortSignal) {
      while (pending) await (signal ? withAbort(pending, signal) : pending)
      if (failure !== undefined) throw failure
    } }
}
