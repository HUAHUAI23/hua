import { Buffer } from 'node:buffer'

import { trafficMeter } from './traffic-meter'

type Payload = string | ArrayBuffer | Uint8Array
export interface RealtimeSocket {
  readonly readyState: number
  send(data: Payload, compress?: boolean): number | void
  close(code?: number, reason?: string): void
  terminate(): void
  getBufferedAmount(): number
}

export const realtimeSocketLimits = {
  connections: 2048,
  frameBytes: 8 * 1024 * 1024,
  socketBytes: 8 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
  drainBytes: 128 * 1024,
  drainTimeoutMs: 5000,
  closeTimeoutMs: 1000,
  incomingMessages: 16,
  incomingTotalMessages: 256,
  incomingBytes: 4 * 1024 * 1024,
  incomingTotalBytes: 32 * 1024 * 1024,
}
type Limits = typeof realtimeSocketLimits
type State = {
  buffered: number; closed: boolean; incoming: number; incomingBytes: number
  closeTimer?: ReturnType<typeof setTimeout>
  drain?: { promise: Promise<boolean>; resolve(value: boolean): void; timer: ReturnType<typeof setTimeout> }
}
const owners = new WeakMap<object, RealtimeSocketBudget>()
/** `/api/scripts/script_1a2b/events` → `/api/scripts/:id/events`: bounded keys for the traffic ledger. */
export const realtimeChannelKey = (pathname: string): string =>
  pathname.split('/').map(segment => /\d/.test(segment) && segment.length >= 6 ? ':id' : segment).join('/')

export const realtimePayloadBytes = (data: Payload): number => typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength

/** No application send queue. A congested peer resynchronizes from durable state. */
export class RealtimeSocketBudget {
  readonly limits: Limits
  readonly #states = new Map<RealtimeSocket, State>()
  readonly #buffered = new Set<RealtimeSocket>()
  #bytes = 0
  #incoming = 0
  #incomingBytes = 0
  #peakBytes = 0
  #rejected = 0
  #sentBytes = 0

  constructor(options: Partial<Limits> = {}) { this.limits = { ...realtimeSocketLimits, ...options } }

  open(socket: RealtimeSocket): boolean {
    if (this.#states.size >= this.limits.connections) {
      this.#rejected++
      // No state or timer is allocated for a connection over the process budget.
      socket.terminate()
      return false
    }
    this.#states.set(socket, { buffered: 0, closed: false, incoming: 0, incomingBytes: 0 })
    owners.set(socket, this)
    return true
  }

  send(socket: RealtimeSocket, data: Payload, compress?: boolean): void {
    const state = this.#states.get(socket)
    if (!state || state.closed || socket.readyState !== 1) return
    // Include the largest unmasked frame header in the pre-send reservation.
    const bytes = realtimePayloadBytes(data) + 14
    if (bytes > this.limits.frameBytes || bytes > this.limits.socketBytes) {
      this.reject(socket, 1009, 'Realtime frame exceeds its budget. Reload state over HTTP.')
      return
    }
    this.#refresh(socket, state)
    if (this.#bytes + bytes > this.limits.totalBytes) this.#refreshBuffered()
    if (state.buffered + bytes > this.limits.socketBytes || this.#bytes + bytes > this.limits.totalBytes) {
      this.reject(socket, 1013, 'Realtime reader is too slow. Reconnect to resume.')
      return
    }
    try {
      const result = socket.send(data, compress)
      if (result !== 0) {
        this.#sentBytes += bytes - 14
        trafficMeter.record('realtime', this.#channelOf(socket), bytes - 14)
      }
      // Bun -1 means accepted and buffered: sending it again would duplicate it.
      this.#refresh(socket, state)
      if (result === 0 && bytes > 14) this.reject(socket, 1013, 'Realtime delivery interrupted. Reconnect to resume.')
    } catch { this.reject(socket, 1013, 'Realtime delivery interrupted. Reconnect to resume.') }
  }

  #channelOf(socket: RealtimeSocket): string {
    const url = (socket as { data?: { url?: URL | string } }).data?.url
    if (!url) return 'unknown'
    try { return realtimeChannelKey(typeof url === 'string' ? new URL(url, 'http://local').pathname : url.pathname) }
    catch { return 'unknown' }
  }

  /** Bounds callbacks retained while database/room initialization is slow. */
  admitIncoming(socket: RealtimeSocket, bytes: number): (() => void) | undefined {
    const state = this.#states.get(socket)
    if (!state || state.closed) return
    if (state.incoming >= this.limits.incomingMessages || this.#incoming >= this.limits.incomingTotalMessages
      || state.incomingBytes + bytes > this.limits.incomingBytes || this.#incomingBytes + bytes > this.limits.incomingTotalBytes) {
      this.reject(socket, 1013, 'Realtime write backlog exceeded. Reconnect to synchronize.')
      return
    }
    state.incoming++; state.incomingBytes += bytes
    this.#incoming++; this.#incomingBytes += bytes
    let released = false
    return () => {
      if (released) return
      released = true
      state.incoming--; state.incomingBytes -= bytes
      this.#incoming--; this.#incomingBytes -= bytes
    }
  }

  /** One shared waiter per socket; callers never retain an unbounded frame list. */
  waitForDrain(socket: RealtimeSocket): Promise<boolean> {
    const state = this.#states.get(socket)
    if (!state || state.closed || socket.readyState !== 1) return Promise.resolve(false)
    this.#refresh(socket, state)
    if (state.buffered <= this.limits.drainBytes) return Promise.resolve(true)
    if (!state.drain) {
      const pending = Promise.withResolvers<boolean>()
      const timer = setTimeout(() => this.reject(socket, 1013, 'Realtime drain timed out. Reconnect to resume.'), this.limits.drainTimeoutMs)
      state.drain = { ...pending, timer }
    }
    return state.drain.promise
  }

  drain(socket: RealtimeSocket): void {
    const state = this.#states.get(socket)
    if (!state) return
    this.#refresh(socket, state)
    if (state.buffered <= this.limits.drainBytes) this.#settleDrain(state, !state.closed)
  }

  reject(socket: RealtimeSocket, code: number, reason: string): void {
    const state = this.#states.get(socket)
    if (!state || state.closed) return
    state.closed = true
    this.#rejected++
    this.#settleDrain(state, false)
    // A peer that never reads the close frame must not retain native buffers forever.
    state.closeTimer = setTimeout(() => { socket.terminate(); this.close(socket) }, this.limits.closeTimeoutMs)
    socket.close(code, reason)
  }

  close(socket: RealtimeSocket): void {
    const state = this.#states.get(socket)
    if (!state) return
    clearTimeout(state.closeTimer)
    this.#settleDrain(state, false)
    this.#bytes -= state.buffered
    this.#buffered.delete(socket)
    this.#states.delete(socket)
    owners.delete(socket)
    // In-flight incoming handlers keep their reservation until they actually settle.
  }

  snapshot() {
    this.#refreshBuffered()
    return { connections: this.#states.size, bufferedBytes: this.#bytes, peakBufferedBytes: this.#peakBytes,
      incomingMessages: this.#incoming, incomingBytes: this.#incomingBytes, rejected: this.#rejected, sentBytes: this.#sentBytes }
  }

  #refresh(socket: RealtimeSocket, state: State): void {
    const bytes = Math.max(0, socket.getBufferedAmount())
    this.#bytes += bytes - state.buffered
    state.buffered = bytes
    if (bytes) this.#buffered.add(socket); else this.#buffered.delete(socket)
    this.#peakBytes = Math.max(this.#peakBytes, this.#bytes)
  }
  #refreshBuffered(): void { for (const socket of this.#buffered) this.#refresh(socket, this.#states.get(socket)!) }
  #settleDrain(state: State, value: boolean): void {
    if (!state.drain) return
    clearTimeout(state.drain.timer)
    state.drain.resolve(value)
    delete state.drain
  }
}

export const waitForRealtimeDrain = (context: { raw?: unknown; readyState: number }): Promise<boolean> => {
  const raw = context.raw
  const owner = raw && typeof raw === 'object' ? owners.get(raw) : undefined
  return owner ? owner.waitForDrain(raw as RealtimeSocket) : Promise.resolve(context.readyState === 1)
}
