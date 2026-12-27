/** Update state survives process restarts and concurrent writes. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { UpdateState } from '../src/update-state.ts'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hua-update-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

it('retains the installation and latest times independently across instances', async () => {
  const state = new UpdateState(dir)
  const other = new UpdateState(dir)
  const current = '2026-12-01T00:00:00.0001Z'
  const pending = { from: '1.0.0', to: '2.0.0', sha256: 'a'.repeat(64), startedAt: current }
  const { deviceId } = await state.read()
  await Promise.all([state.accept('stable', current), other.setInstallation(pending)])
  expect(await other.accept('stable', '2026-12-01T00:00:00Z')).toBe(false)
  expect(await state.accept('nightly', '2026-11-01T00:00:00Z')).toBe(true)
  expect(await other.read()).toEqual({
    deviceId, installation: pending, publishedAt: { stable: current, nightly: '2026-11-01T00:00:00Z' },
  })
  await state.setInstallation(undefined)
  expect((await other.read()).installation).toBeUndefined()
})

it.each(['{', '{}'])('resets corrupt state %s once', async (raw) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await writeFile(join(dir, 'update-state.json'), raw)
  const state = new UpdateState(dir)
  const reset = await state.read()
  expect(reset.publishedAt).toEqual({})
  expect(await state.read()).toEqual(reset)
  expect(warn).toHaveBeenCalledOnce()
})
