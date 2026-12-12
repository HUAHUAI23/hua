import type { FreeChatPreset } from '@mina/contracts/modules/free-chat'

export type PresetDraft = Pick<FreeChatPreset, 'name' | 'summary' | 'systemPrompt'>
export type SaveStatus = 'saved' | 'waiting' | 'saving' | 'error' | 'invalid'
export interface PresetSaveSnapshot { value: PresetDraft; status: SaveStatus; dirty: boolean; error: unknown }

export const presetFields = ({ name, summary, systemPrompt }: PresetDraft): PresetDraft => ({ name, summary, systemPrompt })
const equal = (left: PresetDraft, right: PresetDraft) => left.name === right.name && left.summary === right.summary && left.systemPrompt === right.systemPrompt

/** Coalesce edits and serialize writes. A response acknowledges only the draft it submitted. */
export class PresetAutosave {
  private base: PresetDraft
  private snapshot: PresetSaveSnapshot
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private firstEditAt: number | undefined
  private inFlight: Promise<boolean> | undefined

  constructor(initial: PresetDraft, private readonly save: (value: PresetDraft) => Promise<void>, private readonly delay = 700, private readonly maxWait = 5_000) {
    this.base = presetFields(initial)
    this.snapshot = { value: this.base, status: 'saved', dirty: false, error: undefined }
  }

  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private publish(patch: Partial<PresetSaveSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  edit = (patch: Partial<PresetDraft>) => {
    const value = { ...this.snapshot.value, ...patch }
    const dirty = !equal(value, this.base)
    clearTimeout(this.timer)
    this.publish({ value, dirty, error: undefined, status: !value.name.trim() ? 'invalid' : this.inFlight ? 'saving' : dirty ? 'waiting' : 'saved' })
    if (!dirty || !value.name.trim()) { this.firstEditAt = undefined; return }
    this.firstEditAt ??= Date.now()
    this.timer = setTimeout(() => { void this.flush() }, Math.min(this.delay, Math.max(0, this.maxWait - (Date.now() - this.firstEditAt))))
  }

  flush = (): Promise<boolean> => {
    clearTimeout(this.timer)
    this.firstEditAt = undefined
    if (this.inFlight) return this.inFlight
    // Defer draining until inFlight is assigned, including for a synchronously throwing adapter.
    this.inFlight = Promise.resolve().then(() => this.drain()).finally(() => { this.inFlight = undefined })
    return this.inFlight
  }

  private async drain(): Promise<boolean> {
    while (!equal(this.snapshot.value, this.base)) {
      const submitted = this.snapshot.value
      if (!submitted.name.trim()) { this.publish({ status: 'invalid', dirty: true }); return false }
      this.publish({ status: 'saving', error: undefined })
      try { await this.save(submitted) }
      catch (error) { this.publish({ status: 'error', dirty: true, error }); return false }
      this.base = submitted
      // Keep edits made during the request, then write only the latest coalesced draft.
      this.publish({ dirty: !equal(this.snapshot.value, this.base) })
    }
    clearTimeout(this.timer)
    this.publish({ status: 'saved', dirty: false, error: undefined })
    return true
  }

  cancelTimer = () => { clearTimeout(this.timer) }
}
