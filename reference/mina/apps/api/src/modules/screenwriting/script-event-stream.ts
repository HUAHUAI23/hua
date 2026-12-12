import { SCRIPT_LIVE_TEXT_PHASE, type ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import { ScriptLiveTextAssembler } from './services/script-live-text'
import type { ScriptEventCursorProbe } from './runtime.repository'

/** Durable log cursor with one page in flight; live notifications carry no retained payload. */
export class ScriptEventStream {
  #closed = false
  #dirty = false
  #pending: Promise<void> | undefined
  #sequence: number
  #epoch: string | undefined
  #floor: number
  #probed = false
  #progressAt: string | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #readObservations = false
  #observations = new Map<string, ScriptRunEvent>()
  #observed = new Map<string, ScriptRunEvent>()
  #texts = new ScriptLiveTextAssembler()

  constructor(private readonly options: {
    sinceSequence: number
    streamEpoch?: string | undefined
    replayFloor?: number | undefined
    pageSize?: number
    read(after: number, limit: number, epoch?: string, floor?: number): Promise<ScriptRunEvent[]>
    readObservations?(): Promise<ScriptRunEvent[]>
    project(event: ScriptRunEvent): Promise<ScriptRunEvent>
    ready(): Promise<boolean>
    send(event: ScriptRunEvent): void
    fail(error: unknown): void
  }) { this.#sequence = options.sinceSequence; this.#epoch = options.streamEpoch; this.#floor = options.replayFloor ?? 0 }

  notify(sequence: number): void {
    if (this.#closed || sequence <= this.#sequence) return
    this.#dirty = true
    this.#schedule()
  }

  /** Idle fallback. Only a changed durable cursor or a newer progress snapshot
   * starts a read; an unchanged probe costs one small query and nothing else.
   * The first probe only learns the baseline because the opening wake reads both. */
  probe(cursor: ScriptEventCursorProbe | undefined): void {
    if (this.#closed || !cursor) return
    const baseline = !this.#probed
    this.#probed = true
    if (cursor.progressAt !== this.#progressAt) {
      this.#progressAt = cursor.progressAt
      if (!baseline) this.#readObservations = true
    }
    const stream = cursor.stream
    if (stream) {
      // A client that never saw a reset sends no epoch; learn it so a later
      // rotation is replayed with the old epoch and the server returns a reset.
      if (this.#epoch === undefined) this.#epoch = stream.epoch
      else if (!baseline && this.#epoch !== stream.epoch) this.#dirty = true
      if (!baseline && (stream.lastSequence !== this.#sequence || stream.replayFloor !== this.#floor)) this.#dirty = true
    }
    if (this.#dirty || this.#readObservations) this.#schedule()
  }

  /** Observation packets never advance the durable replay cursor. */
  observe(event: ScriptRunEvent): void {
    if (this.#closed || event.type !== 'stream.progress') return
    if (event.payload.phase === SCRIPT_LIVE_TEXT_PHASE) this.#texts.accept(event)
    else this.#queueObservation(event)
    this.#schedule()
  }

  #schedule() {
    if (!this.#pending && !this.#timer) this.#timer = setTimeout(() => {
      this.#timer = undefined
      void this.#start()
    }, 50)
  }

  wake(): Promise<void> {
    if (this.#closed) return Promise.resolve()
    clearTimeout(this.#timer); this.#timer = undefined
    this.#dirty = true
    this.#readObservations = true
    return this.#start()
  }

  #start(): Promise<void> {
    if (this.#pending) return this.#pending
    this.#pending = this.#pump().catch(error => {
      this.#closed = true
      this.options.fail(error)
    }).finally(() => {
      this.#pending = undefined
      // A notification can land after the empty read but before this finally.
      if ((this.#dirty || this.#readObservations || this.#observations.size || this.#texts.pending) && !this.#closed) void this.#start()
    })
    return this.#pending
  }

  close(): Promise<void> {
    this.#closed = true; this.#dirty = false; clearTimeout(this.#timer)
    this.#observations.clear(); this.#observed.clear(); this.#texts.clear()
    return this.#pending ?? Promise.resolve()
  }

  async #pump(): Promise<void> {
    const limit = this.options.pageSize ?? 50
    while ((this.#dirty || this.#readObservations || this.#observations.size || this.#texts.pending) && !this.#closed) {
      if (!await this.options.ready() || this.#closed) return
      const read = this.#dirty; this.#dirty = false
      const page = read ? await this.options.read(this.#sequence, limit, this.#epoch, this.#floor) : []
      if (this.#closed) return
      for (const event of page) {
        if (event.type === 'stream.progress') throw new Error('Observations must use the independent channel.')
        if (event.type !== 'stream.reset' && event.sequence <= this.#sequence) throw new Error('Script event cursor did not advance.')
        if (!await this.options.ready() || this.#closed) return
        const projected = await this.options.project(event)
        if (this.#closed) return
        this.options.send(projected)
        this.#sequence = event.sequence
        if (event.type === 'stream.reset') {
          this.#observations.clear(); this.#observed.clear(); this.#readObservations = true
        }
        if (event.type === 'stream.reset' && typeof event.payload.streamEpoch === 'string') this.#epoch = event.payload.streamEpoch
        if (event.type === 'stream.reset' && typeof event.payload.replayFloor === 'number') this.#floor = event.payload.replayFloor
      }
      if (page.length >= limit) this.#dirty = true
      if (this.#dirty) continue
      if (this.#readObservations) {
        this.#readObservations = false
        for (const observation of await this.options.readObservations?.() ?? []) this.#queueObservation(observation)
      }
      for (const [key, observation] of this.#observations) {
        this.#observations.delete(key)
        if (!await this.options.ready() || this.#closed) return
        const projected = await this.options.project({ ...observation, sequence: this.#sequence })
        if (this.#closed) return
        this.options.send(projected)
        this.#observed.delete(key); this.#observed.set(key, observation)
        if (this.#observed.size > 300) this.#observed.delete(this.#observed.keys().next().value!)
      }
      // Manuscript text being written: each socket is sent only what it has not seen yet.
      if (this.#texts.pending) {
        if (!await this.options.ready() || this.#closed) return
        for (const packet of this.#texts.take()) {
          const projected = await this.options.project({ ...packet, sequence: this.#sequence })
          if (this.#closed) return
          this.options.send(projected)
        }
      }
    }
  }

  #queueObservation(event: ScriptRunEvent) {
    if (event.type !== 'stream.progress' || typeof event.payload.stepRunId !== 'string' || typeof event.payload.modelCallId !== 'string') return
    const key = JSON.stringify([event.payload.stepRunId, event.payload.modelCallId])
    const previous = this.#observations.get(key) ?? this.#observed.get(key)
    const started = Number(event.payload.modelCallStartedAt), observed = Number(event.payload.modelObservedAt)
    if (!Number.isFinite(started) || !Number.isFinite(observed)) return
    if (previous) {
      const oldStart = Number(previous.payload.modelCallStartedAt), oldObserved = Number(previous.payload.modelObservedAt)
      if (started < oldStart || started === oldStart && (previous.payload.modelCallFinished === true
        || observed < oldObserved || observed === oldObserved && event.payload.modelCallFinished !== true)) return
    }
    this.#observations.set(key, event)
    if (this.#observations.size > 300) this.#observations.delete(this.#observations.keys().next().value!)
  }
}
