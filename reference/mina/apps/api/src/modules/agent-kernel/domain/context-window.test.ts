import { describe, expect, test } from 'bun:test'
import { estimateTokens } from './tokens'
import { noticeText, renderTranscript, type SessionItem } from './transcript'
import { handoffPrefix, handoffSource } from './handoff'
import { renderState } from './state-message'

const item = (seq: number, kind: SessionItem['kind'], payload: Record<string, unknown>): SessionItem => ({ seq, kind, payload, tokenEstimate: estimateTokens(payload) })
const batch = (seq: number, data = 'evidence') => [
  item(seq, 'assistant', { text: `step ${seq}`, calls: [{ id: `call-${seq}`, name: 'read', args: {} }] }),
  item(seq + 1, 'tool_result', { callId: `call-${seq}`, name: 'read', status: 'ok', summary: `fact ${seq}`, data }),
]

describe('bounded Agent working context', () => {
  test('a large old batch cannot displace the latest request or backfill unrelated older history', () => {
    const items = [item(1, 'user', { text: 'old instruction' }), ...batch(2, 'x'.repeat(10_000)),
      item(4, 'assistant', { text: 'x'.repeat(10_000), calls: [] }),
      item(5, 'user', { text: 'Keep this correction: do not switch models.' }), ...batch(6)]
    const projected = renderTranscript(items, { budget: 1000, reserveTokens: 300, summary: 'Original goal. ' + 'Summary facts. '.repeat(200) })
    expect(projected.entries.filter(entry => entry.role === 'user').map(entry => entry.text)).toEqual(['Keep this correction: do not switch models.'])
    expect(estimateTokens(projected.entries)).toBeLessThanOrEqual(700)
    expect(projected.entries[0]?.role === 'context' && projected.entries[0].text).toContain('Original goal.')
    expect(JSON.stringify(projected.entries)).not.toContain('old instruction')
    expect(JSON.stringify(projected.entries)).toContain('afterSeq=0 throughSeq=4')
    const tool = projected.entries.find(entry => entry.role === 'tool')
    expect(tool?.role === 'tool' && tool.results[0]?.id).toBe('call-6')
  })

  test('small histories retain tool data; pressure clears old payloads while keeping results and receipts', () => {
    const small = Array.from({ length: 12 }, (_, index) => batch(index * 2 + 1)).flat()
    expect(renderTranscript(small).cleared).toBe(0)
    const large = small.map(entry => entry.kind === 'tool_result' ? item(entry.seq, entry.kind, { ...entry.payload, data: 'facts '.repeat(1000) }) : entry)
    const projection = renderTranscript(large, { budget: 10_000 })
    expect(projection.cleared).toBeGreaterThan(0)
    const text = JSON.stringify(projection.entries)
    expect(text).toContain('fact 1')
    expect(text).toContain('[cleared from this window: read_result callId=call-1 reads it]')
    expect(estimateTokens(projection.entries)).toBeLessThanOrEqual(10_000)
  })

  test('an oversized recent payload keeps what fits with the way to read the rest, and orphan results are excluded', () => {
    const items = [item(1, 'tool_result', { callId: 'missing', name: 'read', status: 'ok', summary: 'orphan' }),
      item(2, 'user', { text: 'Continue' }), ...batch(3, '大'.repeat(20_000))]
    const projected = renderTranscript(items, { budget: 1200 })
    expect(projected.omitted).toBe(1)
    expect(projected.cleared).toBe(0)
    expect(JSON.stringify(projected.entries)).toContain('read_result callId=call-3')
    expect(JSON.stringify(projected.entries)).toContain('大大大')
    expect(JSON.stringify(projected.entries)).not.toContain('orphan')
    expect(projected.entries.map(entry => entry.role)).toEqual(['context', 'user', 'assistant', 'tool'])
    expect(estimateTokens(projected.entries)).toBeLessThanOrEqual(1200)
  })

  test('an oversized user message remains discoverable without blowing up the request', () => {
    const original = item(1, 'user', { text: '首要要求。' + '长要求。'.repeat(5000) })
    const projected = renderTranscript([original], { budget: 1500 })
    expect(estimateTokens(projected.entries)).toBeLessThanOrEqual(1500)
    expect(JSON.stringify(projected.entries)).toContain('首要要求。')
    expect(JSON.stringify(projected.entries)).toContain('read_session_history')
    expect(String(original.payload.text).length).toBeGreaterThan(20_000)
  })

  test('long requests retain closing instructions, attachments and a source reference across handoffs', () => {
    const text = '开头' + '文'.repeat(999_992) + '请总结全文。'
    const source = item(1, 'user', { text, attachments: [{ handle: 'doc:1', kind: 'file', name: 'source' }] })
    const entries = renderTranscript([source], { budget: 2200 }).entries
    expect(estimateTokens(entries)).toBeLessThanOrEqual(2200)
    const view = JSON.stringify(entries)
    for (const phrase of ['开头', '请总结全文。', 'messageSeq=1', 'doc:1']) expect(view).toContain(phrase)
    const prefix = handoffPrefix([source, ...Array.from({ length: 12 }, (_, i) => batch(i * 2 + 2, '文'.repeat(350))).flat()], 4000)
    expect(handoffSource(prefix)).toContain('请总结全文。')
    expect(estimateTokens(handoffSource(prefix))).toBeLessThanOrEqual(2000)
    expect(source.payload.text === text).toBe(true)
  })

  test('a paged window reports a readable range and keeps recent evidence beside a large user request', () => {
    const items = [item(1, 'user', { text: 'Keep the selected model. ' + 'Long requirement. '.repeat(2000) }), ...batch(700)]
    const projected = renderTranscript(items, { budget: 1400, omittedRange: { from: 2, through: 699 } })
    const text = JSON.stringify(projected.entries)
    expect(text).toContain('Keep the selected model.')
    expect(text).toContain('afterSeq=1 throughSeq=699')
    expect(text).toContain('call-700')
    expect(estimateTokens(projected.entries)).toBeLessThanOrEqual(1400)
  })

  test('large durable workspace facts cannot consume the whole model window', () => {
    const state = renderState({ workMode: 'task', workStatus: 'working', workGoal: 'Keep the selected model.', noProgressCount: 0,
      autonomy: 'auto', paused: false, budget: { spent: 12, reserved: 2 }, granted: [], brief: { items: [], assumptions: [] },
      jobs: [], gates: [], plan: [], stepsLeft: 12, packs: [{ key: 'production', text: 'Workspace detail. '.repeat(10_000) }],
    }, 600)
    expect(estimateTokens(state)).toBeLessThanOrEqual(600)
    expect(state).toContain('no task-specific ceiling')
    expect(state).toContain('Keep the selected model.')
    expect(state).toEndWith('</state>')
    expect(state).toContain('read_session_history')
  })
})

describe('incremental handoff', () => {
  test('a historical backlog compacts in bounded complete batches', () => {
    const items = Array.from({ length: 100 }, (_, index) => batch(index * 2 + 1, 'Fact. '.repeat(30))).flat()
    const prefix = handoffPrefix(items, 3000)
    expect(prefix.length).toBeGreaterThan(0)
    expect(prefix.length).toBeLessThan(items.length - 6)
    expect(prefix.at(-1)?.kind).toBe('tool_result')
    expect(estimateTokens(handoffSource(prefix))).toBeLessThanOrEqual(1500)
  })
  test('the prefix never consumes a pending call or half of an interleaved batch', () => {
    const items = [...batch(1), item(3, 'assistant', { text: '', calls: [{ id: 'pending', name: 'read', args: {} }] }),
      ...Array.from({ length: 20 }, (_, index) => batch(index * 2 + 4, 'Fact. '.repeat(40))).flat()]
    const prefix = handoffPrefix(items, 3000)
    expect(prefix.map(entry => entry.seq)).toEqual([1, 2])
  })
  test('many small records are compacted when another database page follows', () => {
    const items = Array.from({ length: 30 }, (_, index) => item(index + 1, 'notice', { text: `Fact ${index}` }))
    expect(handoffPrefix(items, 60_000)).toEqual([])
    expect(handoffPrefix(items, 60_000, true).length).toBeGreaterThan(0)
  })
})

describe('notices', () => {
  test('a recorded outcome without text is told from its facts, never as "undefined"', () => {
    expect(noticeText({ type: 'objective_blocked', reason: 'The relay failed.', needs: ['retry later'] })).toBe('You reported the task blocked: The relay failed.\nIt needs: retry later')
    expect(noticeText({ type: 'objective_completed', summary: 'Delivered.', unmet: ['shot 2 framing'] })).toBe('You delivered the task: Delivered.\nNot met: shot 2 framing')
    const projected = renderTranscript([item(1, 'notice', { type: 'objective_blocked', reason: 'x', needs: [] })])
    expect(JSON.stringify(projected.entries)).not.toContain('undefined')
  })
})

