import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { apply, beginTransfer, createFakeRestartGuard } from '../src/index.ts'

it.each(['provider', 'fake'])('%s checks every live registration independently on each inspection', async (mode) => {
  const ctx = new Context()
  try {
    apply(ctx)
    const guard = mode === 'provider' ? ctx.restartGuard : createFakeRestartGuard()
    expect(guard.inspect()).toEqual([])
    let fails = true
    guard.register('flow', () => {
      if (fails) throw new Error('offline')
      return []
    })
    const work = { kind: 'payment', count: 2, until: 123 } as const
    const probe = () => [work]
    const first = guard.register('payment', probe)
    const second = guard.register('payment', probe)
    expect(guard.inspect()).toEqual([{ kind: 'unknown', count: 1 }, work, work])
    first()
    first()
    fails = false
    expect(guard.inspect()).toEqual([work])
    second()
    expect(guard.inspect()).toEqual([])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('keeps concurrent exports independent and releases failed writes', async () => {
  const ctx = new Context()
  try {
    apply(ctx)
    const blocker = { kind: 'transfer', count: 1 }
    const write = async () => {
      await using _first = beginTransfer(ctx)
      {
        await using _second = beginTransfer(ctx)
        expect(ctx.restartGuard.inspect()).toEqual([blocker, blocker])
      }
      expect(ctx.restartGuard.inspect()).toEqual([blocker])
      throw new Error('write failed')
    }
    await expect(write()).rejects.toThrow('write failed')
    expect(ctx.restartGuard.inspect()).toEqual([])
  } finally {
    await ctx.fiber.dispose()
  }
})
