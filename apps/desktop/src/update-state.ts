/** Durable desktop update identity, replay protection and pending installation. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'

const installation = z.object({
  launches: z.number().int().nonnegative().optional(),
  from: z.string().min(1), to: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u), startedAt: z.iso.datetime(),
})
const schema = z.object({
  deviceId: z.uuidv7(),
  publishedAt: z.record(z.string(), z.iso.datetime()),
  installation: installation.optional(),
  failed: z.object({ version: z.string().min(1), count: z.number().int().positive() }).optional(),
  prompted: z.object({ day: z.string(), versions: z.array(z.string()) }).optional(),
})
type State = z.infer<typeof schema>

/** Outcome for this process only. A later installer handoff supersedes the pending launch. */
export type InstallationStartup =
  | { kind: 'normal' }
  | { kind: 'incomplete'; version: string; muted: boolean }
  | { kind: 'pending'; installation: z.infer<typeof installation>; launches: number }

function initialState(): State {
  // Replace the timestamp and version bits, retaining the random tail and RFC variant.
  const time = Date.now().toString(16).padStart(12, '0')
  const deviceId = `${time.slice(0, 8)}-${time.slice(8)}-7${randomUUID().slice(15)}`
  return { deviceId, publishedAt: {} }
}

function timestamp(value: string): string {
  // Compare all fractional digits, including sub-millisecond precision.
  const [seconds, fraction = ''] = value.slice(0, -1).split('.')
  return `${seconds?.length === 16 ? seconds + ':00' : seconds}.${fraction.replace(/0+$/u, '')}`
}

/** Serializes read-modify-write operations across main processes sharing userData. */
export class UpdateState {
  readonly #path: string
  constructor(private readonly userData: string) {
    this.#path = join(userData, 'update-state.json')
  }

  async #load(): Promise<State | undefined> {
    let raw: string
    try {
      raw = await readFile(this.#path, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
      throw error
    }
    try {
      const parsed = schema.safeParse(JSON.parse(raw))
      if (parsed.success) return parsed.data
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
    console.warn('desktop update: resetting corrupt update-state.json')
    return undefined
  }

  async #change<T>(apply: (state: State) => T): Promise<T> {
    await mkdir(this.userData, { recursive: true, mode: 0o700 })
    return withFileLock(this.#path, async () => {
      const previous = await this.#load()
      const before = JSON.stringify(previous)
      const state = previous ?? initialState()
      const result = apply(state)
      const after = JSON.stringify(state)
      if (before !== after) await writeFileAtomic(this.#path, after + '\n', { mode: 0o600 })
      return result
    })
  }

  /**
   * @param version - Confirmed optional release version across all channels.
   * @param now - Local calendar date at the time of presentation.
   * @returns Whether this is the first prompt for this version today.
   */
  claimPrompt(version: string, now = new Date()): Promise<boolean> {
    const day = now.toDateString()
    return this.#change((state) => {
      if (state.prompted?.day !== day) state.prompted = { day, versions: [] }
      if (state.prompted.versions.includes(version)) return false
      state.prompted.versions.push(version)
      return true
    })
  }

  /** @returns Current state, initializing the update-only device identity if necessary. */
  read(): Promise<State> {
    return this.#change(state => state)
  }

  /**
   * @param scope - Environment, platform, architecture and channel of a verified release.
   * @param publishedAt - Signed UTC publication time.
   * @returns False for a replay, without replacing the latest time.
   */
  accept(scope: string, publishedAt: string): Promise<boolean> {
    return this.#change((state) => {
      const latest = state.publishedAt[scope]
      if (latest && timestamp(latest) > timestamp(publishedAt)) return false
      state.publishedAt[scope] = publishedAt
      return true
    })
  }

  /**
   * Consume a failed handoff once or count the target launch before starting the Host.
   * @param version - Installed application version.
   * @returns The notice or confirmation required for this launch.
   */
  beginStartup(version: string): Promise<InstallationStartup> {
    return this.#change<InstallationStartup>((state) => {
      const pending = state.installation
      if (!pending) return { kind: 'normal' }
      if (version === pending.to) {
        const launches = (pending.launches ?? 0) + 1
        pending.launches = launches
        return { kind: 'pending', installation: pending, launches }
      }
      delete state.installation
      if (version !== pending.from) {
        // A separate installer replaced the application.
        delete state.failed
        return { kind: 'normal' }
      }
      const count = state.failed?.version === pending.to ? state.failed.count + 1 : 1
      state.failed = { version: pending.to, count }
      return { kind: 'incomplete', version: pending.to, muted: count >= 2 }
    })
  }

  /**
   * @param launch - Target launch that remained healthy for the confirmation interval.
   * @returns Completion without clearing a newer installation or launch.
   */
  confirmStartup(launch: Extract<InstallationStartup, { kind: 'pending' }>): Promise<void> {
    return this.#change((state) => {
      const pending = state.installation
      if (pending?.startedAt !== launch.installation.startedAt || pending.to !== launch.installation.to
        || pending.sha256 !== launch.installation.sha256 || pending.launches !== launch.launches) return
      delete state.installation
      delete state.failed
    })
  }

  /** @param pending - Installation to reconcile at startup, or undefined after reconciliation. */
  setInstallation(pending: State['installation']): Promise<void> {
    return this.#change((state) => {
      state.installation = pending
    })
  }
}
