import { SCRIPT_LIVE_TEXT_PHASE, type ScriptLiveText, type ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import type { ScriptEventBus } from '../screenwriting-event-bus'

export interface ScriptLiveTextRef {
  scriptId: string
  stepRunId: string
  /** The creative call; one writer per call. */
  callId: string
  documentId: string
  episodeNumber?: number | undefined
}

export interface ScriptLiveTextWriter {
  /** More of the manuscript arrived. Never throws and never waits: reading along must not slow the writing. */
  push(delta: string): void
  /** The call stopped writing, however it ended. */
  close(): void
}

/** How often a growing text is sent on. */
const PUBLISH_INTERVAL_MS = 200
/** How often the whole text is sent instead of what was added, so a late or lossy listener catches up. */
const FULL_TEXT_INTERVAL_MS = 5000

/**
 * Lets the author read a manuscript while the model writes it. Text travels on the script's
 * event bus as observations: what was added since the last packet, and every few seconds the
 * whole text, which is how a socket that opened mid-call (or a replica that missed a packet)
 * gets in step without any stored state. Nothing here is durable; the saved draft is.
 */
export class ScriptLiveTextPublisher {
  constructor(private readonly events: ScriptEventBus, private readonly now: () => number = Date.now) {}

  open(ref: ScriptLiveTextRef): ScriptLiveTextWriter {
    let text = ''
    let sent = 0
    let publishedAt = 0
    let fullAt = 0
    let closed = false
    const publish = (done: boolean) => {
      const timestamp = this.now()
      const full = fullAt === 0 || timestamp - fullAt >= FULL_TEXT_INTERVAL_MS
      const payload: ScriptLiveText = {
        phase: SCRIPT_LIVE_TEXT_PHASE, stepRunId: ref.stepRunId, modelCallId: ref.callId, documentId: ref.documentId,
        ...(ref.episodeNumber ? { episodeNumber: ref.episodeNumber } : {}),
        offset: full ? 0 : sent, text: full ? text : text.slice(sent), ...(done ? { done: true } : {}),
      }
      sent = text.length
      publishedAt = timestamp
      if (full) fullAt = timestamp
      const event: ScriptRunEvent = { id: `script_text_${ref.callId}`, scriptId: ref.scriptId, sequence: 0, type: 'stream.progress',
        createdAt: new Date(timestamp).toISOString(), payload }
      try { this.events.publish(event) } catch { /* A listener's failure is not the writer's. */ }
    }
    return {
      push: (delta) => {
        if (closed || !delta) return
        text += delta
        if (this.now() - publishedAt >= PUBLISH_INTERVAL_MS) publish(false)
      },
      close: () => {
        if (closed) return
        closed = true
        // A call that wrote nothing has nothing to end.
        if (text || publishedAt) publish(true)
      },
    }
  }
}

type Assembled = { event: ScriptRunEvent; text: string; sent: number; restart: boolean; done: boolean; dirty: boolean }
const MAX_LIVE_CALLS = 64

/**
 * One socket's view of the live texts. Packets from the bus are assembled here and each send
 * carries only what this socket has not been given yet, so a client receives every character
 * once, in order, however packets were paced, merged or repeated on the way.
 */
export class ScriptLiveTextAssembler {
  readonly #calls = new Map<string, Assembled>()

  get pending(): boolean {
    for (const call of this.#calls.values()) if (call.dirty) return true
    return false
  }

  clear(): void { this.#calls.clear() }

  accept(event: ScriptRunEvent): void {
    const { stepRunId, modelCallId, offset, text, done } = event.payload
    if (typeof stepRunId !== 'string' || typeof modelCallId !== 'string' || typeof offset !== 'number' || typeof text !== 'string') return
    const key = JSON.stringify([stepRunId, modelCallId])
    let call = this.#calls.get(key)
    if (!call) {
      // Without the beginning there is nothing to append to; the next whole text starts this socket off.
      if (offset !== 0) return
      call = { event, text: '', sent: 0, restart: false, done: false, dirty: false }
      this.#calls.set(key, call)
      if (this.#calls.size > MAX_LIVE_CALLS) this.#calls.delete(this.#calls.keys().next().value!)
    }
    if (offset === 0) {
      // The whole text. If it no longer begins with what was sent, the client starts over too.
      if (text.length < call.sent || !text.startsWith(call.text.slice(0, call.sent))) { call.sent = 0; call.restart = true }
      call.text = text
    } else if (offset <= call.text.length) {
      // What was added, possibly overlapping what a whole text already brought.
      if (offset + text.length > call.text.length) call.text += text.slice(call.text.length - offset)
    } else {
      // A gap: wait for the next whole text rather than show a manuscript with a hole in it.
      if (done !== true) return
    }
    call.event = event
    call.done ||= done === true
    call.dirty = call.done || call.restart || call.text.length > call.sent
  }

  /** What this socket has not been sent yet, marked as sent. */
  take(): ScriptRunEvent[] {
    const packets: ScriptRunEvent[] = []
    for (const [key, call] of this.#calls) {
      if (!call.dirty) continue
      const { done: _done, ...payload } = call.event.payload
      packets.push({ ...call.event, payload: { ...payload, offset: call.sent, text: call.text.slice(call.sent), ...(call.done ? { done: true } : {}) } })
      call.sent = call.text.length
      call.restart = false
      call.dirty = false
      if (call.done) this.#calls.delete(key)
    }
    return packets
  }
}
