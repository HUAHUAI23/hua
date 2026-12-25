import type { z } from 'zod'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import { GatewayClientDisconnectedError, GatewayHttpError } from '../admission/errors.ts'
import type { AdmittedChatInput, ChatRequest } from '../app.ts'
import { hasImages } from '../billing/limits.ts'
import type { GatewayReservations } from '../billing/reserve.ts'
import type { GatewaySettlements } from '../billing/settle.ts'
import type { Attempt, ChannelSelector, Requirements } from '../channels/selection.ts'
import type { CallRef } from '../contracts/cloud-api.ts'
import type { ErrorCode, gatewaySchemas } from '../contracts/http.ts'
import {
  beginReconciliation, beginStreaming, releaseProvider, renewLease, reschedule, type WorkLease,
} from '../db/leases.ts'
import { OPENAI_CHAT_FORMAT, openChat, type ChatTransport, type UpstreamChunk, type UpstreamUsage } from './openai.ts'
import { meterChat, type ChatUsage } from './usage.ts'

/** Frames buffered for a slow client before the provider is no longer read. */
const CLIENT_BUFFER = 16

export type StreamLimits = {
  /** Term of the work and provider leases, renewed until the call is closed. Same value as the selection policy. */
  readonly leaseMs: number
  /** Wait for the first chunk. Keep-alive comments do not extend it. */
  readonly firstChunkMs: number
  /** Longest silence between two parts of an open stream. */
  readonly idleMs: number
  /** Longest call, including the time a slow client blocks it. */
  readonly totalMs: number
  /** How long the provider is still read after the client left. The protocol cannot stop a call and keep its usage. */
  readonly drainMs: number
}

export interface ChatStreamServices {
  readonly db: CloudDatabase
  readonly reservations: Pick<GatewayReservations, 'acceptChat'>
  readonly settlements: Pick<GatewaySettlements, 'settle' | 'release' | 'releaseUnsent'>
  readonly selector: Pick<ChannelSelector, 'submit'>
  readonly transport: ChatTransport
  readonly limits: StreamLimits
}

type ChatFrame = z.infer<typeof gatewaySchemas.ChatEvent>
type Upstream = { chunks: AsyncGenerator<UpstreamChunk, void>; first: UpstreamChunk; watch: Watch; latencyMs: number }

function requirements(request: ChatRequest): Requirements {
  return {
    max_output_tokens: request.max_tokens,
    ...(request.tools?.length && { tools: true as const }),
    ...(hasImages(request) && { inputs: 'image' }),
  }
}

/** Completion IDs are stored as receipts, so only short identifiers are kept. */
function receiptId(id: UpstreamChunk['id']) {
  return id && /^[\w.:-]{1,128}$/.test(id) ? id : null
}

/** Owns one provider request: keeps its leases alive and aborts it when it stalls or loses the record. */
class Watch {
  readonly #abort = new AbortController()
  readonly signal = this.#abort.signal
  readonly #total: ReturnType<typeof setTimeout>
  readonly #renewal: ReturnType<typeof setInterval>
  #wait: ReturnType<typeof setTimeout> | undefined
  #drain: ReturnType<typeof setTimeout> | undefined

  constructor(db: CloudDatabase, { lease, slot }: Pick<Attempt, 'lease' | 'slot'>, private readonly limits: StreamLimits) {
    const { leaseMs, totalMs } = limits
    this.#total = this.#after(totalMs)
    this.#renewal = setInterval(() => {
      Promise.all([renewLease(db, lease, leaseMs), renewLease(db, slot, leaseMs)]).then(([owned]) => {
        if (!owned) this.#abort.abort(new Error('The call was taken over'))
      }, (unavailable: unknown) => {
        // A later renewal can still succeed. Otherwise the lease expires and every write is refused.
        void unavailable
      })
    }, Math.ceil(leaseMs / 3))
  }

  #after(ms: number) {
    return setTimeout(() => this.#abort.abort(new DOMException('The provider took too long', 'TimeoutError')), ms)
  }

  /** Replace the current wait. Without a duration nothing is awaited from the provider. */
  expect(ms?: number) {
    clearTimeout(this.#wait)
    this.#wait = ms === undefined ? undefined : this.#after(ms)
  }

  drain() {
    this.#drain ??= this.#after(this.limits.drainMs)
  }

  end() {
    clearInterval(this.#renewal)
    for (const timer of [this.#total, this.#wait, this.#drain]) clearTimeout(timer)
    this.#abort.abort(new Error('The call ended'))
  }
}

/** Response body with a bounded buffer. Writing after the client left does nothing. */
class ClientStream {
  readonly body: ReadableStream<Uint8Array>
  gone = false
  #controller!: ReadableStreamDefaultController<Uint8Array>
  #demand = Promise.withResolvers<void>()
  readonly #encoder = new TextEncoder()

  constructor(private readonly signal: AbortSignal, onLeave: () => void) {
    signal.addEventListener('abort', () => this.#demand.resolve(), { once: true })
    this.body = new ReadableStream<Uint8Array>({
      start: controller => { this.#controller = controller },
      pull: () => this.#demand.resolve(),
      cancel: () => {
        this.gone = true
        this.#demand.resolve()
        onLeave()
      },
    }, new CountQueuingStrategy({ highWaterMark: CLIENT_BUFFER }))
  }

  write(data: ChatFrame | '[DONE]') {
    if (this.gone) return
    const text = typeof data === 'string' ? data : JSON.stringify(data)
    this.#controller.enqueue(this.#encoder.encode(`data: ${text}\n\n`))
  }

  /** Wait until the buffer has room, the client leaves or the call is aborted. */
  async ready() {
    while (!this.gone && !this.signal.aborted && this.#controller.desiredSize! <= 0) {
      this.#demand = Promise.withResolvers()
      await this.#demand.promise
    }
  }

  close() {
    if (!this.gone) this.#controller.close()
  }
}

/** Runs accepted chat calls: one paid submission each, forwarded once and never replayed. */
export class ChatStreams {
  readonly #running = new Set<Promise<unknown>>()

  constructor(private readonly services: ChatStreamServices) {}

  #track<T>(work: Promise<T>): Promise<T> {
    this.#running.add(work)
    const ended = () => { this.#running.delete(work) }
    work.then(ended, ended)
    return work
  }

  /** Resolves when every call is closed, including calls whose client already left. */
  async settled(): Promise<void> {
    while (this.#running.size) await Promise.allSettled(this.#running)
  }

  /**
   * Freeze credits, submit to one channel and forward its output.
   * Resolves once the provider sent its first chunk. Earlier failures reject with an HTTP error, later ones end the stream
   * with an error frame. The call is closed even when the client leaves.
   * @param input - Authorized request holding a concurrency slot.
   * @returns The event stream, identified by `X-Hua-Call-Id`.
   */
  open(input: AdmittedChatInput): Promise<Response> {
    return this.#track(this.#open(input))
  }

  async #open(input: AdmittedChatInput): Promise<Response> {
    const { db, reservations, settlements, selector } = this.services
    const { request, signal } = input
    const { ref } = await reservations.acceptChat(input)
    if (signal.aborted) {
      await settlements.releaseUnsent(ref, { to: 'interrupted' })
      throw new GatewayClientDisconnectedError()
    }
    const submission = await selector.submit({
      ref, model: request.model, formats: [OPENAI_CHAT_FORMAT], requires: requirements(request),
    }, attempt => this.#send(attempt, request))
    switch (submission.status) {
      case 'accepted': break
      case 'rejected':
        throw await this.#refused(ref, submission.lease, 'HUA_GW_UPSTREAM_REJECTED', 'The provider rejected the request')
      case 'unavailable':
        throw await this.#refused(ref, submission.lease, 'HUA_GW_NO_CHANNEL', 'No channel can serve the model now',
          submission.retryAfterMs)
      case 'unknown':
        await this.#reconcile(submission.lease, 'submitting')
        throw this.#unknown(ref)
      case 'superseded': throw this.#unknown(ref)
      default: return submission satisfies never
    }

    const { value: upstream, lease, slot } = submission
    const { first, watch, latencyMs } = upstream
    try {
      if (!await beginStreaming(db, lease, receiptId(first.id), latencyMs)) throw this.#unknown(ref)
    } catch (error) {
      // The record stays in `submitting`, and recovery starts from there once the lease expires.
      watch.end()
      throw error
    }
    const client = new ClientStream(watch.signal, () => watch.drain())
    void this.#track(this.#forward(ref, request.model, upstream, client, lease).finally(async () => {
      watch.end()
      client.close()
      // An unreleased slot frees itself when it expires.
      await releaseProvider(db, slot).catch((unavailable: unknown) => { void unavailable })
    }))
    return new Response(client.body, { headers: { 'Content-Type': 'text/event-stream', 'X-Hua-Call-Id': ref.id } })
  }

  /** Rejects only before the first chunk, so the selector never retries a call that produced output. */
  async #send(attempt: Attempt, request: ChatRequest): Promise<Upstream> {
    const { db, transport, limits } = this.services
    const started = performance.now()
    const watch = new Watch(db, attempt, limits)
    let streaming = false
    try {
      watch.expect(limits.firstChunkMs)
      const chunks = await openChat(transport, attempt, request, watch.signal, () => {
        if (streaming) watch.expect(limits.idleMs)
      })
      const first = await chunks.next()
      if (first.done) throw new Error('The provider sent no output')
      watch.expect()
      streaming = true
      return { chunks, first: first.value, watch, latencyMs: Math.round(performance.now() - started) }
    } catch (error) {
      watch.end()
      throw error
    }
  }

  /** Never rejects. A failure the client can still see becomes the terminal error frame. */
  async #forward(ref: CallRef, model: string, { chunks, first, watch }: Upstream, client: ClientStream, lease: WorkLease) {
    const base = { id: ref.id, object: 'chat.completion.chunk' as const, created: Math.floor(Date.now() / 1000), model }
    let finished = false
    let produced = false
    let usage: UpstreamUsage | undefined
    try {
      for (let chunk: UpstreamChunk | void = first; chunk;) {
        finished ||= chunk.choices.some(choice => choice.finish_reason !== null)
        produced ||= chunk.choices.some(({ delta }) => delta.content || delta.tool_calls?.length)
        // Some providers send running totals. Only the total of a finished answer can be charged.
        if (finished && chunk.usage) usage = chunk.usage
        if (chunk.choices.length) client.write({ ...base, choices: chunk.choices })
        await client.ready()
        watch.expect(this.services.limits.idleMs)
        chunk = (await chunks.next()).value
        watch.expect()
      }
    } catch (broken) {
      // Usage that already arrived is still final. Without it the call is reconciled below.
      void broken
    }
    const metered = usage && meterChat(usage, produced)
    if (usage && metered && await this.#close(lease, client.gone ? 'interrupted' : 'succeeded', metered)) {
      const { prompt_tokens, completion_tokens } = usage
      client.write({ ...base, choices: [],
        usage: { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens } })
      client.write('[DONE]')
      return
    }
    // Does nothing when the call is already closed or in reconciliation.
    await this.#reconcile(lease, 'streaming')
    client.write({ code: 'HUA_GW_OUTCOME_UNKNOWN', retryable: false, call_id: ref.id })
  }

  /** True only when the charge is committed. The client sees success only after that. */
  async #close(lease: WorkLease, to: 'succeeded' | 'interrupted', usage: ChatUsage) {
    const { db, settlements } = this.services
    const close = () => to === 'interrupted' && !usage.input_tokens && !usage.output_tokens
      ? settlements.release(lease, { from: 'streaming', to })
      : settlements.settle(lease, { from: 'streaming', to }, usage)
    try {
      // The provider never repeats its usage. The commit may have happened, and then the second call reads its receipt.
      const { outcome } = await close().catch((uncertain: unknown) => {
        void uncertain
        return close()
      })
      if (outcome === 'reconciling') await reschedule(db, lease, new Date())
      return outcome === 'closed'
    } catch (uncertain) {
      // The caller starts reconciliation. Without the database, recovery takes over once the lease expires.
      void uncertain
      return false
    }
  }

  /** Hand the call to reconciliation. If this fails, the expired lease makes the record due anyway. */
  async #reconcile(lease: WorkLease, from: 'submitting' | 'streaming') {
    const { db } = this.services
    try {
      if (await beginReconciliation(db, lease, from)) await reschedule(db, lease, new Date())
    } catch (unavailable) {
      void unavailable
    }
  }

  /** Free the hold of a call no provider accepted. The key is spent, so the error is not retryable. */
  async #refused(ref: CallRef, lease: WorkLease | null, errorCode: ErrorCode, message: string, retryAfterMs?: number) {
    const { settlements } = this.services
    const { outcome } = lease
      ? await settlements.release(lease, { from: 'submitting', to: 'failed', errorCode })
      : await settlements.releaseUnsent(ref, { to: 'failed', errorCode })
    if (outcome !== 'closed') return this.#unknown(ref)
    return new GatewayHttpError(errorCode, message, {
      details: { id: ref.id, status: 'failed' },
      ...(retryAfterMs !== undefined && { retryAfterSeconds: Math.ceil(retryAfterMs / 1000) }),
    })
  }

  #unknown({ id }: CallRef) {
    return new GatewayHttpError('HUA_GW_OUTCOME_UNKNOWN', 'Query the original call by its key', { details: { id } })
  }
}
