import type { RealtimeBridge } from './realtime-bridge'

interface KeyedBus<E> {
  publish(event: E): void
  subscribe(key: string, listener: (event: E) => void): () => void
}

/**
 * A keyed in-process bus whose events also reach subscribers on other replicas. Local
 * listeners hear local events synchronously, as before; remote events go straight to
 * listeners and are never republished, so they cannot echo between replicas.
 */
export class BridgedEventBus<E> implements KeyedBus<E> {
  constructor(
    private readonly local: KeyedBus<E>,
    private readonly bridge: RealtimeBridge,
    private readonly namespace: string,
    private readonly keyOf: (event: E) => string,
  ) {}

  publish(event: E): void {
    this.local.publish(event)
    this.bridge.publish(`${this.namespace}:${this.keyOf(event)}`, event)
  }

  subscribe(key: string, listener: (event: E) => void): () => void {
    const unsubscribeLocal = this.local.subscribe(key, listener)
    const unsubscribeRemote = this.bridge.subscribe(`${this.namespace}:${key}`, payload => listener(payload as E))
    return () => {
      unsubscribeLocal()
      unsubscribeRemote()
    }
  }
}
