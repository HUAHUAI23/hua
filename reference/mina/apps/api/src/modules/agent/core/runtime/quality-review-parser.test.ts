import { describe, expect, test } from 'bun:test'
import type { QualityReviewFinding } from '@mina/contracts/modules/chat'
import { inspectQualityReview } from './quality-review-parser'
import type { QualityReviewSnapshot } from './quality-review'

const snapshot: QualityReviewSnapshot = {
  subject: 'assets', scope: 'full',
  targets: [{ id: 'missing-assets', label: 'Asset omission check', text: '{"inventory":[]}' }],
  references: [{ id: 'script', label: 'Script', text: '陈尘桌上放着剥漆老钢笔。林见鹿握着一支同款老钢笔。' }],
}
const finding: Omit<QualityReviewFinding, 'id'> = {
  targetIds: ['missing-assets'], severity: 'warning', confidence: 'high', title: '遗漏剥漆老钢笔',
  description: '两人使用同款老钢笔，库存未收录。', suggestion: '补录老钢笔。',
  evidence: [{ sourceId: 'script', quote: '陈尘桌上放着剥漆老钢笔。' },
    { sourceId: 'script', quote: '林见鹿握着一支同款老钢笔。' }],
}
const report = { summary: '存在一项遗漏。', findings: [finding] }
const raw = JSON.stringify(report)

describe('bounded review JSON recovery', () => {
  test.each([']}', '}', ' ] \n } ', ']}]}]}]}'])('recovers surplus closing tokens %j and validates the full report', suffix => {
    const result = inspectQualityReview(`${raw}${suffix}`, snapshot)
    expect(result.findings).toEqual([finding])
    expect(result.issues).toEqual([])
    expect(result.normalizations).toEqual([{ code: 'trailing_closers_removed', removedCharacters: suffix.replace(/\s/g, '').length }])
  })

  test('recognizes structural boundaries around escaped quotes, slashes, brackets and newlines inside strings', () => {
    const text = "他说：\"}]}\"，转义符：\\\\\\。\n第二行：[{}]。"
    const context = { ...snapshot, references: [{ id: 'script', label: 'Script', text: JSON.stringify({ body: text }) }] }
    const quoteFinding = { ...finding, evidence: [{ sourceId: 'script', quote: text }] }
    const value = JSON.stringify({ ...report, summary: text, findings: [quoteFinding] })
    const result = inspectQualityReview(`\uFEFF \n\`\`\`json\n${value}]}\n\`\`\``, context)
    expect(result.summary).toBe(text)
    expect(result.findings).toEqual([quoteFinding])
    expect(result.issues).toEqual([])
    expect(result.normalizations).toHaveLength(1)
  })

  test.each([
    raw.slice(0, -1), raw.slice(0, -2), '{"summary":"unfinished \\"',
    `${raw}{"summary":"second report","findings":[]}`, `${raw} explanation`,
    `${raw}];`, `${raw}${']'.repeat(9)}`, `prefix ${raw}]}`, `[${raw}]]`,
    '{"summary":"Check.","findings":[]} ,}', '{"summary":"Check.","findings":[}]}}',
    '{"summary":"Check.","findings":[],}]}',
  ])('rejects truncated, ambiguous or internally invalid JSON: %j', value => {
    const result = inspectQualityReview(value, snapshot)
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'invalid_json', path: '$' }))
    expect(result.findings).toEqual([])
    expect(result.normalizations).toEqual([])
    expect(result.issues[0]?.detail).toBeTruthy()
  })

  test('reports the first trailing position without leaking response text into diagnostics', () => {
    const result = inspectQualityReview(`${raw} PRIVATE_PROVIDER_CONTENT`, snapshot)
    expect(result.issues[0]).toMatchObject({ code: 'invalid_json', position: raw.length,
      detail: 'Unexpected content after the complete JSON object. Remove trailing content and return exactly one report object.' })
    expect(JSON.stringify(result.issues)).not.toContain('PRIVATE_PROVIDER_CONTENT')
  })

  test.each([
    { ...finding, targetIds: ['invented'] },
    { ...finding, evidence: [{ sourceId: 'invented', quote: '陈尘桌上放着剥漆老钢笔。' }] },
    { ...finding, evidence: [{ sourceId: 'script', quote: '陈尘桌上放着新钢笔。' }] },
    { ...finding, confidence: 'certain' },
  ])('recovery never accepts invalid fields or ungrounded advice', invalid => {
    const result = inspectQualityReview(`${JSON.stringify({ ...report, findings: [invalid] })}]}`, snapshot)
    expect(result.normalizations).toHaveLength(1)
    expect(result.findings).toEqual([])
    expect(result.issues.length).toBeGreaterThan(0)
    expect(result.issues[0]?.detail).toBeTruthy()
  })

  test('retains only verified findings after recovering the JSON boundary', () => {
    const result = inspectQualityReview(`${JSON.stringify({ ...report, findings: [finding,
      { ...finding, evidence: [{ sourceId: 'script', quote: '虚构内容' }] }],
    })}]}`, snapshot)
    expect(result.findingCount).toBe(2)
    expect(result.findings).toEqual([finding])
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'unsupported_quote' }))
  })
})
