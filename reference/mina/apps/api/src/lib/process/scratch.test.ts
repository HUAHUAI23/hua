import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DEFAULT_CONTAINER_SCRATCH_BYTES, STALE_SCRATCH_MS, ScratchSpace, ScratchSpaceError, ScratchUnavailableError, directoryBytes, scratchSpaceFrom } from './scratch'

const MiB = 1024 ** 2

describe('scratch space', () => {
  test('work reserves before it writes; together it never passes the limit, and the space comes back', async () => {
    const space = new ScratchSpace(tmpdir(), 10 * MiB, true)
    let inner: unknown
    let path = ''
    await space.use('mina-scratch-test-', 6 * MiB, async dir => {
      path = dir.path
      expect(existsSync(dir.path)).toBe(true)
      expect(space.reservedBytes).toBe(6 * MiB)
      inner = await space.use('mina-scratch-test-', 6 * MiB, async () => 'ran').catch(error => error)
    })
    expect(inner).toBeInstanceOf(ScratchSpaceError)
    expect((inner as ScratchSpaceError).message).toBe('needs 6 MiB of scratch space, 4 MiB is available')
    expect(space.reservedBytes).toBe(0)
    expect(existsSync(path)).toBe(false)
    expect(await space.use('mina-scratch-test-', 6 * MiB, async () => 'ran')).toBe('ran')
  })

  test('the free disk also bounds it, and an unconfigured space says how to configure one', async () => {
    const space = new ScratchSpace(tmpdir(), undefined, false, async () => 3 * MiB)
    const error = await space.use('mina-scratch-test-', 5 * MiB, async () => undefined).catch(failure => failure as ScratchSpaceError)
    expect(error).toBeInstanceOf(ScratchSpaceError)
    expect(error!.message).toContain('set MINA_SCRATCH_DIR to a mounted volume')
  })

  test('a job that writes more than it reserved is reported once', async () => {
    const space = new ScratchSpace(tmpdir(), 100 * MiB, true)
    await space.use('mina-scratch-test-', 1024, async dir => {
      const seen: number[] = []
      const stop = dir.watch(used => seen.push(used), 10)
      await mkdir(join(dir.path, 'nested'))
      await writeFile(join(dir.path, 'nested', 'big'), new Uint8Array(4096))
      await Bun.sleep(60)
      stop()
      expect(seen).toEqual([4096])
      expect(await directoryBytes(dir.path)).toBe(4096)
    })
  })

  test('without a volume the container share is small; a volume is bounded by its limit or its free space', () => {
    expect(scratchSpaceFrom({})).toMatchObject({ root: tmpdir(), limitBytes: DEFAULT_CONTAINER_SCRATCH_BYTES, configured: false })
    expect(scratchSpaceFrom({ dir: '/data/scratch' })).toMatchObject({ root: '/data/scratch', limitBytes: undefined, configured: true })
    expect(scratchSpaceFrom({ dir: '/data/scratch', limitMb: 2048 }).limitBytes).toBe(2048 * MiB)
  })

  test('leftovers of a killed process are swept; live work and other files are not', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mina-scratch-root-'))
    try {
      const old = new Date(Date.now() - STALE_SCRATCH_MS - 60_000)
      for (const name of ['mina-compose-old', 'mina-reference-old', 'someone-else-old']) {
        await mkdir(join(root, name))
        await writeFile(join(root, name, 'clip.mp4'), 'x')
        await utimes(join(root, name), old, old)
      }
      await mkdir(join(root, 'mina-compose-live'))
      const space = new ScratchSpace(root, 10 * MiB, true)
      // The first job of the hour sweeps before it reserves.
      await space.use('mina-compose-', 1024, async () => undefined)
      expect(existsSync(join(root, 'mina-compose-old'))).toBe(false)
      expect(existsSync(join(root, 'mina-reference-old'))).toBe(false)
      expect(existsSync(join(root, 'someone-else-old'))).toBe(true)
      expect(existsSync(join(root, 'mina-compose-live'))).toBe(true)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  test('a directory that cannot be written is reported as such, at startup and when work tries it', async () => {
    const space = new ScratchSpace('/nonexistent/mina-scratch', 10 * MiB, true, async () => 100 * MiB)
    expect(await space.check()).toContain('the scratch directory /nonexistent/mina-scratch cannot be used (ENOENT)')
    const error = await space.use('mina-compose-', 1024, async () => undefined).catch(failure => failure as Error)
    expect(error).toBeInstanceOf(ScratchUnavailableError)
    expect(space.reservedBytes).toBe(0)
    expect(await new ScratchSpace(tmpdir(), 10 * MiB, true).check()).toBeUndefined()
  })
})
