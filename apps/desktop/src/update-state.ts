/** Durable desktop update identity, replay protection and pending installation. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'

const installation = z.object({
  from: z.string().min(1), to: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u), startedAt: z.iso.datetime(),
})
const schema = z.object({
  deviceId: z.uuidv7(),
  publishedAt: z.record(z.string(), z.iso.datetime()),
  installation: installation.optional(),
})
type State = z.infer<typeof schema>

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

  /** @param pending - Installation to reconcile at startup, or undefined after reconciliation. */
  setInstallation(pending: State['installation']): Promise<void> {
    return this.#change((state) => {
      state.installation = pending
    })
  }
}
