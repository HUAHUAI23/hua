import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { freeDiskBytes } from './resources'

const MiB = 1024 ** 2

/**
 * Without a mounted scratch volume the files land in the container's own writable layer, which a
 * platform may cap very low (Sealos: 100 MiB for the whole pod, logs included) and enforce by evicting
 * the pod. This is what local work may use there; a mounted volume lifts it.
 */
export const DEFAULT_CONTAINER_SCRATCH_BYTES = 64 * MiB

/** Scratch space that is not there: the work fails before writing, with what it needed and what is allowed. */
export class ScratchSpaceError extends Error {
  override readonly name = 'ScratchSpaceError'
  constructor(readonly neededBytes: number, readonly availableBytes: number, readonly configured: boolean) {
    super(`needs ${Math.ceil(neededBytes / MiB)} MiB of scratch space, ${Math.floor(availableBytes / MiB)} MiB is available`
      + (configured ? '' : ' (no scratch volume is configured: set MINA_SCRATCH_DIR to a mounted volume and MINA_SCRATCH_LIMIT_MB to its size)'))
  }
}

/** The scratch directory exists but cannot be used (not writable, not there): a deployment problem, not a retry. */
export class ScratchUnavailableError extends Error {
  override readonly name = 'ScratchUnavailableError'
  constructor(readonly root: string, cause: unknown) {
    const code = (cause as { code?: string } | undefined)?.code ?? (cause instanceof Error ? cause.message : String(cause))
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
    super(`the scratch directory ${root} cannot be used (${code})${uid !== undefined ? `; it must be writable by uid ${uid} (for a Kubernetes volume: securityContext.fsGroup ${uid})` : ''}`)
  }
}

/** Bytes under a directory, nested directories included; files that vanish meanwhile count as nothing. */
export const directoryBytes = async (path: string): Promise<number> => {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
  let total = 0
  for (const entry of entries) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) total += await directoryBytes(child)
    else total += await stat(child).then(info => info.size, () => 0)
  }
  return total
}

/** Directories this code creates; only these are ever swept. */
const OWN_DIRECTORY = /^mina-(compose|reference|video-frame|viewing|preview)-/
/** Older than any job runs (a final cut stops at 20 minutes): whatever is left was abandoned by a killed process. */
export const STALE_SCRATCH_MS = 3 * 60 * 60_000
const SWEEP_INTERVAL_MS = 60 * 60_000

export interface ScratchDir {
  path: string
  reservedBytes: number
  /** Calls `exceeded` once when the directory grows past its reservation; returns the stop function. */
  watch(exceeded: (usedBytes: number) => void, intervalMs?: number): () => void
}

/**
 * One process's local scratch space. Work reserves what it will write before writing it, so several jobs
 * together never pass the limit; a job that writes more than it reserved is stopped by its watch.
 */
export class ScratchSpace {
  #reserved = 0
  #nextSweep = 0

  constructor(readonly root: string, readonly limitBytes: number | undefined, readonly configured: boolean,
    private readonly freeDisk: (path: string) => Promise<number | undefined> = freeDiskBytes) {}

  get reservedBytes(): number { return this.#reserved }

  /** Whether work can write here at all; a message for the operator when it cannot. */
  async check(): Promise<string | undefined> {
    try {
      const probe = await mkdtemp(join(this.root, 'mina-compose-check-'))
      await rm(probe, { recursive: true, force: true })
      return undefined
    } catch (error) { return new ScratchUnavailableError(this.root, error).message }
  }

  /**
   * Removes directories a killed process left behind (on a persistent volume nothing else would). Only this
   * code's own directories, and only ones untouched for longer than any job runs; returns how many went.
   */
  async sweep(now = Date.now()): Promise<number> {
    let removed = 0
    for (const entry of await readdir(this.root, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || !OWN_DIRECTORY.test(entry.name)) continue
      const path = join(this.root, entry.name)
      const modified = await stat(path).then(info => info.mtimeMs, () => now)
      if (now - modified < STALE_SCRATCH_MS) continue
      await rm(path, { recursive: true, force: true }).then(() => { removed += 1 }, () => undefined)
    }
    return removed
  }

  /** A fresh directory holding `bytes` of this process's budget until `run` ends; it is removed afterwards. */
  async use<T>(prefix: string, bytes: number, run: (dir: ScratchDir) => Promise<T>): Promise<T> {
    const now = Date.now()
    if (now >= this.#nextSweep) {
      this.#nextSweep = now + SWEEP_INTERVAL_MS
      await this.sweep(now)
    }
    const free = await this.freeDisk(this.root)
    const budget = Math.min(this.limitBytes ?? Number.POSITIVE_INFINITY, free ?? Number.POSITIVE_INFINITY)
    const available = Math.max(0, budget - this.#reserved)
    if (bytes > available) throw new ScratchSpaceError(bytes, Number.isFinite(available) ? available : 0, this.configured)
    this.#reserved += bytes
    let path: string | undefined
    try {
      path = await mkdtemp(join(this.root, prefix)).catch(error => { throw new ScratchUnavailableError(this.root, error) })
      const dir = path
      return await run({
        path: dir, reservedBytes: bytes,
        watch: (exceeded, intervalMs = 1_000) => {
          let fired = false
          const timer = setInterval(() => {
            void directoryBytes(dir).then(used => {
              if (!fired && used > bytes) { fired = true; exceeded(used) }
            })
          }, intervalMs)
          timer.unref()
          return () => clearInterval(timer)
        },
      })
    } finally {
      this.#reserved -= bytes
      if (path) await rm(path, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/** The scratch space for this process from its settings: a mounted volume, or a small share of the container. */
export const scratchSpaceFrom = (settings: { dir?: string; limitMb?: number }): ScratchSpace => {
  const configured = Boolean(settings.dir)
  const limit = settings.limitMb !== undefined ? settings.limitMb * MiB : configured ? undefined : DEFAULT_CONTAINER_SCRATCH_BYTES
  return new ScratchSpace(settings.dir ?? tmpdir(), limit, configured)
}
