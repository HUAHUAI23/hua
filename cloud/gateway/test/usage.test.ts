import { expect, it } from 'bun:test'
import { charge } from '../../api/src/pricing/quote.ts'
import type { UpstreamUsage } from '../src/llm/openai.ts'
import { meterChat } from '../src/llm/usage.ts'

const base = { prompt_tokens: 12, completion_tokens: 7 }
const metered = (cached: bigint) => ({ input_tokens: 12n, cached_tokens: cached, output_tokens: 7n })

it('reads cache hits under every provider name and counts them inside the input', () => {
  const reports: [object, bigint][] = [
    [{ total_tokens: 19 }, 0n],
    [{ total_tokens: null, prompt_tokens_details: null }, 0n],
    [{ prompt_tokens_details: { audio_tokens: 0 } }, 0n],
    [{ total_tokens: 19, prompt_tokens_details: { cached_tokens: 4 } }, 4n],
    [{ prompt_cache_hit_tokens: 5, prompt_cache_miss_tokens: 7 }, 5n],
    [{ cached_tokens: 12 }, 12n],
    [{ cache_read_input_tokens: 3 }, 3n],
    [{ input_tokens_details: { cached_tokens: 2 } }, 2n],
    [{ prompt_tokens_details: { cached_tokens: 0 }, prompt_cache_hit_tokens: 6 }, 6n],
  ]
  for (const [fields, cached] of reports) expect(meterChat({ ...base, ...fields }, true)).toEqual(metered(cached))
})

it('charges each token once, at one rate', () => {
  const rule = { task_kind: 'llm', tier: 'free', model: 'chat', provider: 'fake', starts_at: '2026-01-01T00:00:00Z', ends_at: null }
  const rules = [
    { ...rule, metric: 'input_tokens' as const, unit: '1000', unit_price: '200' },
    { ...rule, metric: 'cached_tokens' as const, unit: '1000', unit_price: '20' },
    { ...rule, metric: 'output_tokens' as const, unit: '1000', unit_price: '800' },
  ]
  const cost = (report: UpstreamUsage) => charge(rules, meterChat(report, true)!).H
  const report = { prompt_tokens: 10_000, completion_tokens: 500 }
  expect(cost(report)).toBe(2400n)
  expect(cost({ ...report, prompt_tokens_details: { cached_tokens: 8000 } })).toBe(960n)
  // 0.2 + 0.8 is exactly one credit. One more cached token rounds the total up once.
  expect(cost({ prompt_tokens: 1, completion_tokens: 1 })).toBe(1n)
  expect(cost({ prompt_tokens: 2, completion_tokens: 1, cached_tokens: 1 })).toBe(2n)
})

it('refuses reports that contradict themselves or the answer', () => {
  const reports: [string, UpstreamUsage][] = [
    ['more hits than input', { ...base, prompt_tokens_details: { cached_tokens: 13 } }],
    ['unreadable hits', { ...base, prompt_tokens_details: { cached_tokens: '4' } }],
    ['negative hits', { ...base, prompt_cache_hit_tokens: -1 }],
    ['reasoning outside the output', { ...base, total_tokens: 40 }],
    ['zeros after an answer', { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }],
    ['an answer without output', { prompt_tokens: 12, completion_tokens: 0 }],
    ['output without input', { prompt_tokens: 0, completion_tokens: 7 }],
  ]
  for (const [name, report] of reports) expect({ name, usage: meterChat(report, true) }).toEqual({ name, usage: null })
})

it('accepts zero output when the provider sent none', () => {
  expect(meterChat({ prompt_tokens: 12, completion_tokens: 0 }, false)).toMatchObject({ input_tokens: 12n, output_tokens: 0n })
  expect(meterChat({ prompt_tokens: 0, completion_tokens: 0 }, false))
    .toEqual({ input_tokens: 0n, cached_tokens: 0n, output_tokens: 0n })
})
