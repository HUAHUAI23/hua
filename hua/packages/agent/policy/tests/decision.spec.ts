import Schema from '@deepseek-ai/schemastery'
import type { UsageSummary } from '@hua/usage'
import { describe, expect, it } from 'vitest'
import { Config, decideSpend, PolicyError } from '../src/index.ts'

function quote(amount: number, currency = 'USD') {
  return { amount, currency, metrics: {} }
}

function usage(...costs: number[]): UsageSummary {
  return {
    groups: costs.map((costRef, index) => ({
      currency: 'USD', metric: String(index), calls: 1, quantity: 1, costRef, byModel: [],
    })),
  }
}

function multiCurrencyUsage(...entries: readonly (readonly [currency: string | undefined, costRef: number])[]): UsageSummary {
  return {
    groups: entries.map(([currency, costRef], index) => ({
      ...currency !== undefined ? { currency } : {},
      metric: String(index),
      calls: 1,
      quantity: 1,
      costRef,
      byModel: [],
    })),
  }
}

const denied = { kind: 'deny_budget', code: 'HUA_POLICY_BUDGET_EXCEEDED' }

describe('spend policy', () => {
  it('asks for every spend by default, including a zero estimate, unless explicitly granted', () => {
    const config = Config({})
    expect(decideSpend(config, quote(500), usage(), false)).toEqual({ kind: 'require_approval' })
    expect(config.autonomy.get()).toBe('ask_every_time')
    expect(decideSpend(config, quote(0), usage(), false)).toEqual({ kind: 'require_approval' })
    expect(decideSpend(config, quote(0.5), usage(), false)).toEqual({ kind: 'require_approval' })
    expect(decideSpend(config, quote(0.5), usage(), true)).toEqual({ kind: 'allow' })
  })

  it('asks even below the legacy single-call threshold without a direct grant', () => {
    const config = Config({ autonomy: 'auto_within_budget', singleCallThreshold: 0.05 })
    expect(decideSpend(config, quote(0.049), usage(), false)).toEqual({ kind: 'require_approval' })
    expect(decideSpend(config, quote(0.05), usage(), false)).toEqual({ kind: 'require_approval' })
    expect(decideSpend(config, quote(0.051), usage(), false)).toEqual({ kind: 'require_approval' })
    expect(decideSpend(config, quote(0.051), usage(), true)).toEqual({ kind: 'allow' })
  })

  it('allows the exact remaining balance in full auto even above the single-call threshold', () => {
    const config = Config({ autonomy: 'full_auto', singleCallThreshold: 0, sessionBudget: 0.3 })
    expect(decideSpend(config, quote(0.2), usage(0.1), false)).toEqual({ kind: 'allow' })
    expect(decideSpend(config, quote(0.200001), usage(0.1), false)).toEqual(denied)
  })

  it('uses the matching session budget and stops when the currency has no limit', () => {
    const config = Config({ autonomy: 'full_auto', sessionBudget: { USD: 1, CNY: 10 } })
    expect(decideSpend(config, quote(2, 'USD'), usage(), true)).toEqual(denied)
    expect(decideSpend(config, quote(2, 'CNY'), usage(), true)).toEqual({ kind: 'allow' })
    expect(() => decideSpend(config, quote(2, 'EUR'), usage(), true))
      .toThrow(expect.objectContaining({ code: 'HUA_POLICY_USAGE_UNAVAILABLE' }))
    const partial = Config({ autonomy: 'full_auto', sessionBudget: { USD: 1 } })
    expect(() => decideSpend(partial, quote(2, 'CNY'), usage(), true))
      .toThrow(expect.objectContaining({ code: 'HUA_POLICY_USAGE_UNAVAILABLE' }))
  })

  it.each(['ask_every_time', 'auto_within_budget', 'full_auto'] as const)(
    'enforces the session ceiling before autonomy or grants in %s', autonomy => {
      const config = Config({ autonomy, sessionBudget: 3 })
      for (const granted of [false, true]) {
        expect(decideSpend(config, quote(0.3), usage(1.8, 1), granted)).toEqual(denied)
        expect(decideSpend(config, quote(0), usage(3), granted)).toEqual(denied)
        expect(decideSpend(config, quote(0), usage(4), granted)).toEqual(denied)
        expect(decideSpend(Config({ autonomy, sessionBudget: 0 }), quote(0), usage(), granted)).toEqual(denied)
      }
    },
  )

  it.each([quote(NaN), quote(Infinity), quote(-0.01), quote(0, ' ')])(
    'refuses an invalid estimate %o even with a grant', estimate => {
      const evaluate = () => decideSpend(Config({ autonomy: 'full_auto' }), estimate, usage(), true)
      expect(evaluate).toThrow(PolicyError)
      expect(evaluate).toThrow(expect.objectContaining({ code: 'HUA_POLICY_ESTIMATE_UNAVAILABLE' }))
    },
  )

  it.each([usage(-1), usage(NaN), usage(Infinity)])(
    'stops on invalid costs %o', summary => {
      expect(() => decideSpend(Config({}), quote(0.5), summary, true))
        .toThrow(expect.objectContaining({ code: 'HUA_POLICY_USAGE_UNAVAILABLE' }))
    },
  )

  it('tracks each currency budget independently without mixing different currencies', () => {
    const config = Config({ sessionBudget: { USD: 1, CNY: 10 } })
    const mixed = multiCurrencyUsage(['USD', 0.6], ['CNY', 9.5], [undefined, 0])
    expect(decideSpend(config, quote(0.5, 'CNY'), usage(1), false)).toEqual({ kind: 'require_approval' })
    expect(decideSpend(config, quote(0.5, 'CNY'), usage(1), true)).toEqual({ kind: 'allow' })
    expect(decideSpend(config, quote(0.6, 'CNY'), mixed, true)).toEqual(denied)
    expect(decideSpend(config, quote(0.4, 'USD'), mixed, false)).toEqual({ kind: 'require_approval' })
    expect(decideSpend(config, quote(0.4, 'USD'), mixed, true)).toEqual({ kind: 'allow' })
    expect(decideSpend(config, quote(0.5, 'USD'), mixed, true)).toEqual(denied)
    expect(() => decideSpend(config, quote(0.5, 'CNY'), multiCurrencyUsage([undefined, 0.2]), true))
      .toThrow(expect.objectContaining({ code: 'HUA_POLICY_USAGE_UNAVAILABLE' }))
    expect(() => decideSpend(config, quote(0.5, 'CNY'), multiCurrencyUsage([' ', 0.2]), true))
      .toThrow(expect.objectContaining({ code: 'HUA_POLICY_USAGE_UNAVAILABLE' }))
  })

  it.each([
    { autonomy: 'sometimes' },
    { singleCallThreshold: -1 },
    { singleCallThreshold: NaN },
    { sessionBudget: Infinity },
    { sessionBudget: -1 },
    { sessionBudget: '10' },
  ])('rejects invalid settings %o', settings => {
    expect(() => Schema.resolve(settings, Config, {})).toThrow()
  })
})
