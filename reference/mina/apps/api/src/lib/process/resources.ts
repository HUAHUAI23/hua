import { readFile, statfs } from 'node:fs/promises'
import { freemem, totalmem } from 'node:os'

/**
 * What this process may still use before the container is out of memory. The container's own limit
 * (cgroup v2, then v1) decides; a host without one falls back to the machine's free memory. Reclaimable
 * file cache does not count as used, as for the kubelet's working set.
 */
export interface MemoryBudget {
  limitBytes: number
  usedBytes: number
  availableBytes: number
  source: 'cgroup-v2' | 'cgroup-v1' | 'host'
}

/** Above this a cgroup "limit" means none was set. */
const UNLIMITED = 2 ** 60

const read = (path: string): Promise<string | undefined> => readFile(path, 'utf8').then(text => text.trim(), () => undefined)

/** One counter from a cgroup memory.stat file. */
export const statValue = (stat: string | undefined, key: string): number => {
  const match = stat?.match(new RegExp(`^${key} (\\d+)$`, 'm'))
  return match ? Number(match[1]) : 0
}

export const budgetFrom = (input: { limit: number; usage: number; inactiveFile: number; source: MemoryBudget['source'] }): MemoryBudget => {
  const usedBytes = Math.max(0, input.usage - input.inactiveFile)
  return { limitBytes: input.limit, usedBytes, availableBytes: Math.max(0, input.limit - usedBytes), source: input.source }
}

export const memoryBudget = async (root = '/sys/fs/cgroup'): Promise<MemoryBudget> => {
  const v2Limit = await read(`${root}/memory.max`)
  if (v2Limit !== undefined && v2Limit !== 'max' && Number(v2Limit) < UNLIMITED) {
    const usage = Number(await read(`${root}/memory.current`) ?? 0)
    return budgetFrom({ limit: Number(v2Limit), usage, inactiveFile: statValue(await read(`${root}/memory.stat`), 'inactive_file'), source: 'cgroup-v2' })
  }
  const v1Limit = await read(`${root}/memory/memory.limit_in_bytes`)
  if (v1Limit !== undefined && Number(v1Limit) < UNLIMITED) {
    const usage = Number(await read(`${root}/memory/memory.usage_in_bytes`) ?? 0)
    return budgetFrom({ limit: Number(v1Limit), usage, inactiveFile: statValue(await read(`${root}/memory/memory.stat`), 'total_inactive_file'), source: 'cgroup-v1' })
  }
  const limit = totalmem()
  return { limitBytes: limit, usedBytes: limit - freemem(), availableBytes: freemem(), source: 'host' }
}

/** Bytes an unprivileged writer can still put on the file system holding `path`; undefined when unknown. */
export const freeDiskBytes = async (path: string): Promise<number | undefined> => {
  try {
    const stats = await statfs(path)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch { return undefined }
}
