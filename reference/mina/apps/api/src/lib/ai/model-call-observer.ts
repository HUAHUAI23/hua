import { AsyncLocalStorage } from 'node:async_hooks'
import type { LanguageModel } from 'ai'
import type { createModelCallControl } from './call-policy'

type Observer = Pick<ReturnType<typeof createModelCallControl>, 'headersReceived' | 'transportActivity'>
const observers = new AsyncLocalStorage<Observer>()

/** Per-call scope also covers pooled routes; no shared mutable observer on a reusable provider. */
export function observeModelCall(model: LanguageModel, observer: Observer): LanguageModel {
  if (typeof model !== 'object') return model
  return new Proxy(model, {
    get(target, key) {
      const value = Reflect.get(target, key)
      if (key === 'doStream' || key === 'doGenerate') {
        return (...args: unknown[]) => observers.run(observer, () => value.apply(target, args))
      }
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** Bytes and headers demonstrate transport activity only; they never extend generation waits. */
export async function observeModelResponse(response: Response): Promise<Response> {
  const observer = observers.getStore()
  if (!observer) return response
  observer.headersReceived()
  if (!response.body) return response
  const reader = response.body.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const part = await reader.read()
        if (part.done) { reader.releaseLock(); controller.close() }
        else { if (part.value.byteLength) observer.transportActivity(); controller.enqueue(part.value) }
      } catch (error) { reader.releaseLock(); controller.error(error) }
    },
    async cancel(reason) { try { await reader.cancel(reason) } finally { reader.releaseLock() } },
  })
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}
