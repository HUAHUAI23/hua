import { expect, test } from 'bun:test'
import { evidence } from './source-evidence'

test('quoted ranges address the original text and invented evidence is excluded', () => {
  const source = '甲'.repeat(49999) + '🎥结局不变' + '乙'.repeat(50000)
  const report = evidence(
    JSON.stringify({ observations: '', requirements: '', quotes: ['结局不变', '改变结局'] }),
    source.slice(49000, 51000),
    49000,
  )
  expect(report.unverifiableQuotes).toBe(1)
  expect(report.quotes).toEqual([{ start: 50001, end: 50005, quote: '结局不变' }])
})
