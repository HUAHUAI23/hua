import { expect, it } from 'bun:test'
import type { PricingRule } from '../src/contracts/billing.ts'
import { charge, quoteAt } from '../src/pricing/quote.ts'

const model = { taskKind: 'llm', model: 'chat', provider: 'local' }
const base = {
  task_kind: 'llm', model: 'default', provider: 'local', tier: 'free', unit: '3', unit_price: '1',
  starts_at: '2026-01-01T00:00:00Z', ends_at: null,
}
const rules: PricingRule[] = [
  { ...base, metric: 'input_tokens' },
  { ...base, metric: 'cached_tokens', unit: '4', unit_price: '2' },
  { ...base, metric: 'output_tokens' },
]

it('bounds cache hits at the higher rational rate and allocates tied remainders in metric order', () => {
  const now = Date.parse(base.starts_at)
  const quote = quoteAt(rules, model, 'free', { input_tokens: 1n, output_tokens: 1n }, now, now, () => 1n)
  expect(quote.H).toBe(1n)
  expect(quote.items.map(line => line.amount)).toEqual([0n, 1n, 0n])
  const actual = charge(quote.rules, { input_tokens: 1n, cached_tokens: 0n, output_tokens: 1n })
  expect(actual.H).toBe(1n)
  expect(actual.items.map(line => line.amount)).toEqual([1n, 0n, 0n])
  expect(() => charge(quote.rules, { input_tokens: 1n, cached_tokens: 2n, output_tokens: 0n })).toThrow()
  expect(() => charge(quote.rules, { input_tokens: 1n, output_tokens: 0n })).toThrow()
})

it('keeps exact int64 quantities and rejects a total outside the storage range', () => {
  const max = 9223372036854775807n
  const usage = { input_tokens: max, cached_tokens: 0n, output_tokens: max }
  expect(charge(rules, usage).H).toBe((max * 2n + 2n) / 3n)
  expect(() => charge(rules.map(rule => ({ ...rule, unit: '1' })), usage)).toThrow()
})
