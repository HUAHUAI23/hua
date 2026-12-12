import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { freeDiskBytes, memoryBudget, statValue } from './resources'

const MiB = 1024 ** 2

describe('container resources', () => {
  test('a cgroup v2 limit counts reclaimable file cache as free', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mina-cgroup-'))
    try {
      await writeFile(join(root, 'memory.max'), `${2048 * MiB}\n`)
      await writeFile(join(root, 'memory.current'), `${1800 * MiB}\n`)
      await writeFile(join(root, 'memory.stat'), `anon ${900 * MiB}\nfile ${900 * MiB}\ninactive_file ${600 * MiB}\n`)
      expect(await memoryBudget(root)).toEqual({ limitBytes: 2048 * MiB, usedBytes: 1200 * MiB, availableBytes: 848 * MiB, source: 'cgroup-v2' })
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  test('cgroup v1 is read when v2 has no limit; no limit at all falls back to the host', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mina-cgroup-'))
    try {
      await writeFile(join(root, 'memory.max'), 'max\n')
      await mkdir(join(root, 'memory'))
      await writeFile(join(root, 'memory/memory.limit_in_bytes'), `${1024 * MiB}\n`)
      await writeFile(join(root, 'memory/memory.usage_in_bytes'), `${700 * MiB}\n`)
      await writeFile(join(root, 'memory/memory.stat'), `total_inactive_file ${100 * MiB}\n`)
      expect(await memoryBudget(root)).toMatchObject({ availableBytes: 424 * MiB, source: 'cgroup-v1' })
      await writeFile(join(root, 'memory/memory.limit_in_bytes'), '9223372036854771712\n')
      expect((await memoryBudget(root)).source).toBe('host')
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  test('stat counters and free disk', async () => {
    expect(statValue('anon 5\ninactive_file 7\n', 'inactive_file')).toBe(7)
    expect(statValue(undefined, 'inactive_file')).toBe(0)
    expect(await freeDiskBytes(tmpdir())).toBeGreaterThan(0)
    expect(await freeDiskBytes('/nonexistent/mina-path')).toBeUndefined()
  })
})
