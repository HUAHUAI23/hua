import { websocket as honoWebsocket } from 'hono/bun'
import { PendingWork, waitUntil } from '../lib/process/pending-work'
import { RealtimeSocketBudget, realtimePayloadBytes, type RealtimeSocket } from '../lib/http/realtime-socket-budget'
import type { WSContext } from 'hono/ws'
import type { BunWebSocketData } from 'hono/bun'
import type { WebSocketHandler } from 'bun'

/** Tiny frames (acks, progress ticks) cost more to deflate than they save. */
const REALTIME_COMPRESS_BYTES = 512

type Socket = Parameters<typeof honoWebsocket.open>[0]
type Server = { readonly pendingRequests?: number; stop(closeActiveConnections?: boolean): Promise<void> }

export interface ServerLifecycleHooks {
  stopAccepting(): void
  drain(): Promise<void>
  abort(): void
  closeRooms(): Promise<void>
  closeDatabase(timeoutSeconds: number): Promise<void>
  report(error: unknown, phase: string): void
}

export interface ShutdownResult { graceful: boolean; drained: boolean; errors: string[] }

/** One owner for HTTP, socket callbacks, background work and database teardown. */
export class ServerLifecycle {
  readonly realtime = new RealtimeSocketBudget()
  readonly #pending = new PendingWork()
  readonly #sockets = new Set<Socket>()
  #server: Server | undefined
  #closing = false
  #shutdown: Promise<ShutdownResult> | undefined

  constructor(private readonly hooks: ServerLifecycleHooks,
    private readonly options: { graceMs: number; abortMs: number; databaseTimeoutSeconds: number }) {}

  attachServer(server: Server): void { this.#server = server }

  get accepting(): boolean { return !this.#closing }

  handle(request: Request, next: () => Response | Promise<Response>): Response | Promise<Response> {
    const path = new URL(request.url).pathname
    if (request.method === 'GET' && (path === '/api/health/live' || path === '/api/health/ready')) {
      const ready = path.endsWith('/live') || !this.#closing
      return Response.json({ status: ready ? 'ok' : 'draining' }, { status: ready ? 200 : 503,
        headers: { 'Cache-Control': 'no-store' } })
    }
    if (this.#closing) return Response.json({ error: { code: 'SERVER_DRAINING', message: 'Server is restarting. Retry shortly.' } },
      { status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'no-store', Connection: 'close' } })
    return this.#pending.track(Promise.resolve().then(next))
  }

  // Hono's adapter discards returned callback promises. Wrap the events themselves
  // so async authorization, replay and Yjs writes finish before the pool is closed.
  readonly websocket: WebSocketHandler<BunWebSocketData> = {
    maxPayloadLength: 2 * 1024 * 1024,
    // Script and chat frames carry manuscript text; deflate them for clients that negotiate it.
    perMessageDeflate: true,
    // Protocol pings well inside common gateway idle timeouts (often 60s), so quiet
    // event sockets are not cut and reopened — every reopen refetches durable state.
    idleTimeout: 30,
    sendPings: true,
    backpressureLimit: this.realtime.limits.socketBytes,
    closeOnBackpressureLimit: true,
    drain: (ws: Socket) => this.realtime.drain(ws as unknown as RealtimeSocket),
    open: (ws: Socket) => {
      if (this.#closing) { ws.close(1012, 'Server restarting.'); return }
      if (!this.realtime.open(ws as unknown as RealtimeSocket)) return
      this.#sockets.add(ws)
      const events = ws.data.events
      ws.data.events = {
        ...events,
        onOpen: this.#event(ws, events.onOpen, false),
        onMessage: this.#event(ws, events.onMessage, false, true),
        onClose: this.#event(ws, events.onClose, true),
        onError: this.#event(ws, events.onError, true),
      }
      honoWebsocket.open(ws)
    },
    message: (ws: Socket, message: Parameters<typeof honoWebsocket.message>[1]) => { if (!this.#closing) honoWebsocket.message(ws, message) },
    close: (ws: Socket, code?: number, reason?: string) => {
      this.realtime.close(ws as unknown as RealtimeSocket)
      this.#sockets.delete(ws)
      honoWebsocket.close(ws, code, reason)
    },
  }

  #event<T extends unknown[]>(ws: Socket, handler: ((...args: T) => void) | undefined, duringShutdown: boolean, incoming = false): (...args: T) => void {
    return (...args) => {
      if (!handler || (this.#closing && !duringShutdown)) return
      const raw = ws as unknown as RealtimeSocket
      const release = incoming ? this.realtime.admitIncoming(raw, realtimePayloadBytes((args[0] as MessageEvent<string | ArrayBuffer>).data)) : undefined
      if (incoming && !release) return
      // Hono captures readyState when constructing each context and discards send's
      // return value. Route closures need live readiness and Bun's actual buffer.
      args[1] = new Proxy(args[1] as WSContext, { get: (target, key) => {
        if (key === 'readyState') return ws.readyState
        if (key === 'send') return (data: string | ArrayBuffer | Uint8Array, options?: { compress?: boolean }) =>
          this.realtime.send(raw, data, options?.compress ?? realtimePayloadBytes(data) >= REALTIME_COMPRESS_BYTES)
        return Reflect.get(target, key, target)
      } })
      // Invoke synchronously to preserve open/close ordering and subscriptions.
      try {
        this.#pending.track(Promise.resolve(handler(...args)).finally(() => release?.())).catch(error => {
          this.hooks.report(error, 'websocket')
          ws.close(1011, 'Socket handler failed.')
        })
      } catch (error) { release?.(); this.hooks.report(error, 'websocket'); ws.close(1011, 'Socket handler failed.') }
    }
  }

  shutdown(): Promise<ShutdownResult> {
    if (this.#shutdown) return this.#shutdown
    this.#closing = true
    this.#shutdown = this.#finishShutdown()
    return this.#shutdown
  }

  async #finishShutdown(): Promise<ShutdownResult> {
    const errors: string[] = []
    const observe = async (phase: string, work: () => unknown) => {
      try { await work() } catch (error) { errors.push(phase); this.hooks.report(error, phase) }
    }
    await observe('stop-admission', () => this.hooks.stopAccepting())
    for (const ws of this.#sockets) {
      try { ws.close(1012, 'Server restarting.') } catch (error) { this.hooks.report(error, 'socket-close') }
    }
    const serverStopped = observe('http-stop', () => this.#server?.stop(false))
    // Request handlers may enqueue tracked work just before completing. Drain those
    // producers before checking the services, then check callbacks triggered by close.
    const drain = async () => {
      await this.#pending.settled()
      // Bun's close callback can precede the native socket's final release. Its
      // first stop(false) promise may remain pending even after the client closed.
      // HTTP streaming bodies still need the native pending-request counter.
      while ((this.#server?.pendingRequests ?? 0) > 0) await new Promise<void>(resolve => setTimeout(resolve, 10))
      await this.hooks.drain()
      await this.#pending.settled()
    }
    const work = observe('drain', drain)
    let drained = await waitUntil(work, Date.now() + this.options.graceMs) && !errors.includes('drain')
    const graceful = drained
    if (!drained) {
      this.hooks.report(new Error('Shutdown grace period expired or a drain failed.'), 'drain-interrupted')
      await observe('abort', () => this.hooks.abort())
      // Broken peers and transports must not keep a terminating process alive forever.
      void observe('http-force-stop', () => this.#server?.stop(true))
      drained = await waitUntil(work, Date.now() + this.options.abortMs) && !errors.includes('drain')
    }
    if (drained) {
      if (!await waitUntil(observe('rooms', () => this.hooks.closeRooms()), Date.now() + this.options.abortMs)) errors.push('rooms-timeout')
    }
    // Business work is settled, or the grace budget is exhausted. Give close
    // frames a brief chance to flush, then release remaining native connections.
    if (!await waitUntil(serverStopped, Date.now() + 100)) {
      if (!await waitUntil(observe('http-final-stop', () => this.#server?.stop(true)), Date.now() + this.options.abortMs)) errors.push('http-stop-timeout')
    }
    // On a forced exit, do not destroy documents still used by in-flight handlers.
    // Already acknowledged Yjs updates are durable; the next process replays them.
    if (!await waitUntil(observe('database', () => this.hooks.closeDatabase(this.options.databaseTimeoutSeconds)),
      Date.now() + this.options.databaseTimeoutSeconds * 1000 + 100)) errors.push('database-timeout')
    return { graceful: graceful && errors.length === 0, drained, errors }
  }
}

/** Returns a disposer so --hot does not accumulate signal listeners. */
export const installShutdownSignals = (lifecycle: ServerLifecycle, exit: (code: number) => void = process.exit): (() => void) => {
  let handling = false
  const shutdown = () => {
    if (handling) return
    handling = true
    void lifecycle.shutdown().then(result => exit(result.graceful ? 0 : 1), () => exit(1))
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  return () => { process.off('SIGTERM', shutdown); process.off('SIGINT', shutdown) }
}
