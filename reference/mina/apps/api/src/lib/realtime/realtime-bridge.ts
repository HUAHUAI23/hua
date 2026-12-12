import { appLogger, type AppLogger } from '../logger/logger'

type Handler = (payload: unknown) => void

/**
 * Fan-out between API replicas. Each replica keeps delivering to its own sockets from its
 * in-process buses; the bridge carries the same events to the other replicas. Delivery is
 * best effort: a replica that misses messages recovers from durable state (HTTP reads, Yjs
 * persistence), exactly as a reconnecting browser does.
 */
export interface RealtimeBridge {
  readonly instanceId: string
  /** Fire and forget. Never delivered back to this replica. */
  publish(channel: string, payload: unknown): void
  /** Payloads published by other replicas on this channel. */
  subscribe(channel: string, handler: Handler): () => void
  /** Called after the subscription connection was lost and re-established; messages in between are gone. */
  onResubscribed(listener: () => void): () => void
  /** A command ordered with this replica's publishes on the same connection. */
  command(command: string, args: string[]): Promise<unknown>
  close(): void
}

type Envelope = { o: string; p: unknown }

// Commands wait in Bun's offline queue across a reconnect; past this many the bridge drops
// new work instead of growing without bound through a long Redis outage.
const MAX_PENDING_COMMANDS = 10_000

export class RedisRealtimeBridge implements RealtimeBridge {
  readonly instanceId = crypto.randomUUID()
  readonly #publisher: Bun.RedisClient
  readonly #subscriber: Bun.RedisClient
  readonly #handlers = new Map<string, Set<Handler>>()
  readonly #resubscribed = new Set<() => void>()
  #connections = 0
  #closed = false
  #pending = 0
  #lastPublishErrorAt = 0

  constructor(url: string, private readonly prefix = 'mina', private readonly logger: Pick<AppLogger, 'error' | 'warn'> = appLogger) {
    // Bun gives up after 10 attempts by default; a replica must outlive any Redis outage.
    const options = { autoReconnect: true, maxRetries: 1_000_000 }
    this.#publisher = new Bun.RedisClient(url, options)
    this.#subscriber = new Bun.RedisClient(url, options)
    // Bun reconnects the socket but not its subscriptions: restore them on every reconnect.
    this.#subscriber.onconnect = () => {
      this.#connections += 1
      if (this.#connections === 1 || this.#closed) return
      void this.#restoreSubscriptions()
    }
  }

  publish(channel: string, payload: unknown): void {
    if (this.#closed) return
    const message = JSON.stringify({ o: this.instanceId, p: payload } satisfies Envelope)
    this.#bounded(() => this.#publisher.publish(this.#channel(channel), message)).catch((error: unknown) => this.#reportPublishError(error))
  }

  subscribe(channel: string, handler: Handler): () => void {
    const handlers = this.#handlers.get(channel) ?? new Set<Handler>()
    const first = handlers.size === 0
    handlers.add(handler)
    this.#handlers.set(channel, handlers)
    if (first) void this.#listen(channel)
    return () => {
      if (!handlers.delete(handler) || handlers.size > 0) return
      if (this.#handlers.get(channel) === handlers) this.#handlers.delete(channel)
      if (!this.#closed) this.#subscriber.unsubscribe(this.#channel(channel)).catch(() => undefined)
    }
  }

  onResubscribed(listener: () => void): () => void {
    this.#resubscribed.add(listener)
    return () => { this.#resubscribed.delete(listener) }
  }

  command(command: string, args: string[]): Promise<unknown> {
    return this.#bounded(() => this.#publisher.send(command, args))
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#handlers.clear()
    this.#subscriber.close()
    this.#publisher.close()
  }

  #channel(channel: string): string { return `${this.prefix}:rt:${channel}` }

  #bounded<T>(run: () => Promise<T>): Promise<T> {
    if (this.#pending >= MAX_PENDING_COMMANDS) return Promise.reject(new Error('Realtime bridge backlog is full.'))
    this.#pending += 1
    return run().finally(() => { this.#pending -= 1 })
  }

  async #listen(channel: string): Promise<void> {
    try {
      await this.#subscriber.subscribe(this.#channel(channel), (message: string) => this.#dispatch(channel, message))
      // An unsubscribe can win the race with this subscribe; do not leave an orphan.
      if (!this.#handlers.has(channel) && !this.#closed) await this.#subscriber.unsubscribe(this.#channel(channel))
    } catch (error) {
      // Restored on the next (re)connect.
      this.logger.warn({ error, channel }, 'Realtime bridge subscribe failed.')
    }
  }

  async #restoreSubscriptions(): Promise<void> {
    for (const channel of this.#handlers.keys()) {
      // Bun keeps the old listener registered; drop it so messages are not delivered twice.
      await this.#subscriber.unsubscribe(this.#channel(channel)).catch(() => undefined)
      await this.#listen(channel)
    }
    for (const listener of this.#resubscribed) {
      try { listener() } catch (error) { this.logger.error({ error }, 'Realtime bridge resubscribe listener failed.') }
    }
  }

  #dispatch(channel: string, message: string): void {
    let envelope: Envelope
    try { envelope = JSON.parse(message) as Envelope } catch { return }
    if (envelope.o === this.instanceId) return
    for (const handler of this.#handlers.get(channel) ?? []) {
      try { handler(envelope.p) } catch (error) { this.logger.error({ error, channel }, 'Realtime bridge handler failed.') }
    }
  }

  #reportPublishError(error: unknown): void {
    const now = Date.now()
    if (now - this.#lastPublishErrorAt < 10_000) return
    this.#lastPublishErrorAt = now
    this.logger.warn({ error }, 'Realtime bridge publish failed; other replicas recover from durable state.')
  }
}

/**
 * Connects several in-process "replicas" for tests: each instance sees the others' publishes,
 * never its own, mirroring Redis delivery.
 */
export class InMemoryRealtimeHub {
  readonly #instances = new Set<InMemoryRealtimeBridge>()
  create(): InMemoryRealtimeBridge {
    const bridge = new InMemoryRealtimeBridge(this)
    this.#instances.add(bridge)
    return bridge
  }
  deliver(from: InMemoryRealtimeBridge, channel: string, payload: unknown): void {
    const copy = JSON.parse(JSON.stringify(payload)) as unknown
    for (const instance of this.#instances) if (instance !== from) instance.receive(channel, copy)
  }
  /** Simulates a dropped subscription connection on every instance. */
  reconnectAll(): void { for (const instance of this.#instances) instance.resubscribed() }
}

export class InMemoryRealtimeBridge implements RealtimeBridge {
  readonly instanceId = crypto.randomUUID()
  readonly #handlers = new Map<string, Set<Handler>>()
  readonly #resubscribed = new Set<() => void>()
  constructor(private readonly hub: InMemoryRealtimeHub) {}
  publish(channel: string, payload: unknown): void { this.hub.deliver(this, channel, payload) }
  subscribe(channel: string, handler: Handler): () => void {
    const handlers = this.#handlers.get(channel) ?? new Set<Handler>()
    handlers.add(handler)
    this.#handlers.set(channel, handlers)
    return () => { handlers.delete(handler); if (handlers.size === 0) this.#handlers.delete(channel) }
  }
  onResubscribed(listener: () => void): () => void { this.#resubscribed.add(listener); return () => { this.#resubscribed.delete(listener) } }
  async command(command: string): Promise<unknown> { throw new Error(`In-memory realtime bridge does not run ${command}.`) }
  close(): void { this.#handlers.clear() }
  receive(channel: string, payload: unknown): void { for (const handler of this.#handlers.get(channel) ?? []) handler(payload) }
  resubscribed(): void { for (const listener of this.#resubscribed) listener() }
  get channelCount(): number { return this.#handlers.size }
}
