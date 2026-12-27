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

const attempt = { from: '1.0.0', to: '2.0.0', sha256: 'b'.repeat(64), startedAt: '2026-12-01T00:00:00Z' }

it('consumes an incomplete installation once and mutes only the same failed target', async () => {
  const state = new UpdateState(dir)
  for (const muted of [false, true]) {
    await state.setInstallation(attempt)
    expect(await state.beginStartup(attempt.from)).toEqual({ kind: 'incomplete', version: attempt.to, muted })
    expect(await new UpdateState(dir).beginStartup(attempt.from)).toEqual({ kind: 'normal' })
  }
  await state.setInstallation({ ...attempt, to: '3.0.0' })
  expect(await state.beginStartup(attempt.from)).toMatchObject({ kind: 'incomplete', muted: false })
})

it('counts unconfirmed launches and clears only the launch that survived', async () => {
  const state = new UpdateState(dir)
  await state.setInstallation(attempt)
  const first = await state.beginStartup(attempt.to)
  const second = await new UpdateState(dir).beginStartup(attempt.to)
  if (first.kind !== 'pending' || second.kind !== 'pending') throw new Error('expected pending launches')
  expect([first.launches, second.launches]).toEqual([1, 2])
  await state.confirmStartup(first)
  expect((await state.read()).installation?.launches).toBe(2)
  await state.confirmStartup(second)
  expect((await state.read()).installation).toBeUndefined()
})

it('keeps a newer handoff and discards it on an unrelated manual upgrade', async () => {
  const state = new UpdateState(dir)
  await state.setInstallation(attempt)
  const first = await state.beginStartup(attempt.to)
  if (first.kind !== 'pending') throw new Error('expected pending launch')
  await state.setInstallation({ ...attempt, from: '2.0.0', to: '3.0.0' })
  await state.confirmStartup(first)
  expect((await state.read()).installation?.to).toBe('3.0.0')
  expect(await state.beginStartup('4.0.0')).toEqual({ kind: 'normal' })
  expect((await state.read()).installation).toBeUndefined()
})

it('prompts once per version and local day across restarts and channel changes', async () => {
  const today = new Date(2026, 11, 27, 23, 59)
  const first = new UpdateState(dir)
  const second = new UpdateState(dir)
  const claims = await Promise.all([first.claimPrompt('1.1.0', today), second.claimPrompt('1.1.0', today)])
  expect(claims.sort()).toEqual([false, true])
  expect(await first.claimPrompt('1.2.0', today)).toBe(true)
  expect(await second.claimPrompt('1.1.0', today)).toBe(false)
  expect(await second.claimPrompt('1.1.0', new Date(2026, 11, 28))).toBe(true)
})
