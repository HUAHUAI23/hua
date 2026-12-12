import { describe, expect, test } from 'bun:test'
import { unavailableLanguageModel } from '../../../language-models/model-preferences.service'
import { createHash } from 'node:crypto'
import { StoryAssetSchema } from '@mina/contracts/modules/story-assets'
import { APICallError } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import { ChatMessagePartSchema, type QualityReviewFinding } from '@mina/contracts/modules/chat'
import type { GenerateAssistantMessageInput, GenerateAssistantMessageResult } from '../../../chat/assistant-responder'
import type { LlmCallTraceRecord } from './llm-trace'
import { appendQualityReview, parseQualityReview, type QualityReviewSnapshot } from './quality-review'
import { assetReviewTargets, storyboardReviewSnapshot } from './quality-review-snapshots'
import { inspectQualityReview } from './quality-review-parser'

const snapshot: QualityReviewSnapshot = {
  subject: 'storyboard', scope: 'selection',
  targets: [{ id: 'sh_abcd', label: '第 7 镜', text: '全班学生群演保持在座。台词与停顿共 14 秒，可按表演节奏处理。' }],
  references: [{ id: 'script', label: '剧本', text: '李华说：明天见。全班学生保持在座。' }],
}
const finding: Omit<QualityReviewFinding, 'id'> = {
  targetIds: ['sh_abcd'], severity: 'suggestion', confidence: 'medium', title: '核对台词',
  description: '分镜没有明确写出这句台词，可确认是否有意省略。',
  evidence: [{ sourceId: 'script', quote: '李华说：明天见。' }], suggestion: '如需保留对白，补回李华的这句台词。',
}
const response = JSON.stringify({ summary: '存在一项可选修改。', findings: [finding] })
const original: GenerateAssistantMessageResult = { status: 'sent', parts: [{ type: 'text', text: '原生成结果：14 秒，学生群演在座。' }] }
const input = (): GenerateAssistantMessageInput => ({ accountId: 'account_1', userId: 'user_1', history: [], locale: 'zh-Hans',
  run: { id: crypto.randomUUID(), assistantMessageId: 'assistant_1', chainKey: 'writing.storyboard' },
  thread: { id: 'thread_1', accountId: 'account_1', status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
})
const stream = (text: string) => ({ stream: simulateReadableStream({ chunks: [
  { type: 'stream-start' as const, warnings: [] }, { type: 'text-start' as const, id: 'text_1' },
  { type: 'text-delta' as const, id: 'text_1', delta: text }, { type: 'text-end' as const, id: 'text_1' },
  { type: 'finish' as const, finishReason: { raw: 'stop', unified: 'stop' } as const,
    usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } } },
], initialDelayInMs: null, chunkDelayInMs: null }) })
/** The previous single total budget: first output and idle windows never cut earlier. */
const reviewBudget = (totalTimeoutMs: number) => ({ settings: () => ({ enabled: true, totalTimeoutMs,
  firstOutputTimeoutMs: totalTimeoutMs, idleTimeoutMs: totalTimeoutMs }) })
const dependencies = (model = new MockLanguageModelV3({ doStream: async () => stream(response) })) => {
  const traces: LlmCallTraceRecord[] = []
  return { traces, model, deps: {
    qualityReview: reviewBudget(5_000), timeoutMs: 5_000,
    modelFactory: { createModel: () => model, isConfigured: () => true, providerName: () => 'test-provider' },
    llmTrace: { record: async (record: LlmCallTraceRecord) => { traces.push(record) } },
  } }
}

describe('advisory quality review', () => {
  test('review uses its own model, and the conversation model when its own cannot be used with this credential', async () => {
    const { deps, model: assistant } = dependencies()
    const review = new MockLanguageModelV3({ modelId: 'independent-review', doStream: async () => stream(response) })
    const factory = (model: MockLanguageModelV3) => async () => ({ createModel: () => model, isConfigured: () => true, providerName: () => 'review-provider' })
    const result = await appendQualityReview({ ...deps, reviewModelFactory: factory(review) }, input(), original, snapshot)
    expect(result.parts[1]).toMatchObject({ status: 'completed' })
    expect(review.doStreamCalls).toHaveLength(1)
    expect(assistant.doStreamCalls).toHaveLength(0)

    // The selection cannot be served at all: the model that wrote the result reviews it.
    const unselectable = await appendQualityReview({ ...deps, reviewModelFactory: async () => {
      throw unavailableLanguageModel('missing-review', 'review')
    } }, input(), original, snapshot)
    expect(unselectable.parts[0]).toBe(original.parts[0])
    expect(unselectable.parts[1]).toMatchObject({ status: 'completed', findings: [{ title: finding.title }] })
    expect(assistant.doStreamCalls).toHaveLength(1)

    // The relay refuses the review model for this key: same fallback, one request each.
    const refused = new MockLanguageModelV3({ modelId: 'refused-review', doStream: async () => {
      throw new APICallError({ message: 'model_not_visible', url: 'https://relay.test/v1/chat/completions', requestBodyValues: {},
        statusCode: 403, responseBody: '{"error":{"code":"model_not_visible","message":"model is not visible"}}', isRetryable: false })
    } })
    const denied = await appendQualityReview({ ...deps, reviewModelFactory: factory(refused) }, input(), original, snapshot)
    expect(denied.parts[1]).toMatchObject({ status: 'completed' })
    expect(refused.doStreamCalls).toHaveLength(1)
    expect(assistant.doStreamCalls).toHaveLength(2)

    // A failure that is not about the model (the relay is down) is not retried on another model.
    const down = new MockLanguageModelV3({ modelId: 'down-review', doStream: async () => {
      throw new APICallError({ message: 'bad gateway', url: 'https://relay.test/v1/chat/completions', requestBodyValues: {}, statusCode: 502, responseBody: 'bad gateway', isRetryable: false })
    } })
    const outage = await appendQualityReview({ ...deps, reviewModelFactory: factory(down) }, input(), original, snapshot)
    expect(outage.parts[1]).toMatchObject({ status: 'unavailable', reason: 'provider_error' })
    expect(assistant.doStreamCalls).toHaveLength(2)

    // Neither model can be used: the result is kept and the review says its model is unavailable.
    const neither = dependencies(refused)
    const unavailable = await appendQualityReview({ ...neither.deps, reviewModelFactory: async () => {
      throw unavailableLanguageModel('missing-review', 'review')
    } }, input(), original, snapshot)
    expect(unavailable.parts[0]).toBe(original.parts[0])
    expect(unavailable.parts[1]).toMatchObject({ status: 'unavailable', reason: 'model_unavailable' })
    expect(ChatMessagePartSchema.safeParse(unavailable.parts[1]).success).toBe(true)
  })

  test('review failure preserves its safe network classification in the final reply', async () => {
    const { deps } = dependencies(new MockLanguageModelV3({ doStream: async () => {
      throw new Error('private provider URL and secret', { cause: Object.assign(new Error('private socket'), { code: 'ECONNRESET' }) })
    } }))
    const result = await appendQualityReview(deps, input(), original, snapshot)
    expect(result.parts[0]).toEqual(original.parts[0])
    expect(result.parts[1]).toMatchObject({ status: 'unavailable', reason: 'provider_error', failureDetails: {
      failureSource: 'network', networkCode: 'ECONNRESET', requestOutcome: 'unknown',
    } })
    expect(ChatMessagePartSchema.parse(result.parts[1])).toMatchObject({ failureDetails: { networkCode: 'ECONNRESET' } })
    expect(JSON.stringify(result)).not.toContain('private')
  })
  test('actual reasoning progress survives the first-output window without exposing reasoning or leaving the task', async () => {
    const complete = stream(response)
    const reader = complete.stream.getReader()
    const ending: Array<NonNullable<Awaited<ReturnType<typeof reader.read>>['value']>> = []
    for (;;) { const part = await reader.read(); if (part.done) break; ending.push(part.value) }
    const model = new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({
      chunks: [{ type: 'stream-start', warnings: [] }, { type: 'reasoning-start', id: 'r' },
        ...Array.from({ length: 8 }, () => ({ type: 'reasoning-delta' as const, id: 'r', delta: 'PRIVATE_REASONING' })),
        { type: 'reasoning-end', id: 'r' }, ...ending.slice(1)], initialDelayInMs: null, chunkDelayInMs: 15,
    }) }) })
    const { deps, traces } = dependencies(model)
    deps.qualityReview = { settings: () => ({ enabled: true, firstOutputTimeoutMs: 80, idleTimeoutMs: 100, totalTimeoutMs: 2000 }) }
    const steps: unknown[] = [], request = input(); request.publishStep = step => steps.push(step)
    const result = await appendQualityReview(deps, request, original, snapshot)
    expect(result.parts[1]).toMatchObject({ status: 'completed' })
    expect(model.doStreamCalls).toHaveLength(1)
    expect(traces[0]?.diagnostics).toMatchObject({ reasoningEvents: 8, firstChunkTimeoutMs: 80, idleTimeoutMs: 100 })
    expect(traces[0]?.diagnostics?.firstTextMs).toBeGreaterThan(80)
    expect(JSON.stringify([steps, traces[0]?.diagnostics])).not.toContain('PRIVATE_REASONING')
  })

  test('review model selection does not spend the provider first-output window', async () => {
    const { deps, model } = dependencies()
    deps.qualityReview = { settings: () => ({ enabled: true, firstOutputTimeoutMs: 50, idleTimeoutMs: 100, totalTimeoutMs: 2_000 }) }
    const selected = await appendQualityReview({ ...deps, reviewModelFactory: async () => {
      await new Promise(resolve => setTimeout(resolve, 120))
      return deps.modelFactory
    } }, input(), original, snapshot)
    expect(selected.parts[1]).toMatchObject({ status: 'completed' })
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('model selection still shares the total review deadline and cannot submit late', async () => {
    const { deps, model } = dependencies()
    deps.qualityReview = { settings: () => ({ enabled: true, firstOutputTimeoutMs: 20, idleTimeoutMs: 100, totalTimeoutMs: 50 }) }
    const selected = await appendQualityReview({ ...deps, reviewModelFactory: async () => {
      await new Promise(resolve => setTimeout(resolve, 120))
      return deps.modelFactory
    } }, input(), original, snapshot)
    expect(selected.parts[1]).toMatchObject({ status: 'unavailable', reason: 'timeout' })
    expect(model.doStreamCalls).toHaveLength(0)
  })
  test('one traced call appends grounded advice and never rewrites/rejects creative output', async () => {
    const { deps, model, traces } = dependencies()
    const result = await appendQualityReview(deps, input(), original, snapshot)
    expect(result.status).toBe('sent')
    expect(result.parts[0]).toBe(original.parts[0])
    expect(result.parts[1]).toMatchObject({ type: 'quality_review', status: 'completed', findings: [finding] })
    expect(ChatMessagePartSchema.safeParse(result.parts[1]).success).toBe(true)
    expect(model.doStreamCalls).toHaveLength(1)
    expect(traces).toHaveLength(1)
    expect(traces[0]?.stepId).toBe('quality.review')
  })

  test('a fenced provider response completes review and is reusable without another call', async () => {
    const raw = `\uFEFF \n\`\`\`json\n${response}\n\`\`\`\n`
    const { deps, model, traces } = dependencies(new MockLanguageModelV3({ doStream: async () => stream(raw) }))
    const cachedDeps = { ...deps, llmTrace: { ...deps.llmTrace,
      findCompleted: async ({ requestHash }: { requestHash: string }) => traces.find(trace => trace.diagnostics?.requestHash === requestHash)?.responseText,
    } }
    const request = input()
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await appendQualityReview(cachedDeps, request, original, snapshot)
      expect(result.parts[0]).toBe(original.parts[0])
      expect(result.parts[1]).toMatchObject({ status: 'completed', findings: [finding] })
    }
    expect(model.doStreamCalls).toHaveLength(1)
    expect(traces).toHaveLength(1)
  })

  test('surplus closers are recovered locally, traced unchanged and reused without another paid call', async () => {
    const raw = `${response}]}`
    const { deps, model, traces } = dependencies(new MockLanguageModelV3({ doStream: async () => stream(raw) }))
    const cachedDeps = { ...deps, llmTrace: { ...deps.llmTrace,
      findCompleted: async ({ requestHash }: { requestHash: string }) => traces.find(trace => trace.diagnostics?.requestHash === requestHash)?.responseText,
    } }
    const request = input()
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await appendQualityReview(cachedDeps, request, original, snapshot)
      expect(result.parts[0]).toBe(original.parts[0])
      expect(result.parts[1]).toMatchObject({ status: 'completed', findings: [finding], diagnostics: {
        attempts: 1, issues: [], normalizations: [{ attempt: 1, code: 'trailing_closers_removed', removedCharacters: 2 }],
      } })
      expect(ChatMessagePartSchema.safeParse(result.parts[1]).success).toBe(true)
    }
    expect(model.doStreamCalls).toHaveLength(1)
    expect(traces).toHaveLength(1)
    expect(traces[0]?.responseText).toBe(raw)
  })

  test.each(['schema', 'json', 'text'] as const)('review and report repair use the configured %s protocol with the response schema', async mode => {
    const replies = [JSON.stringify({ summary: 'Check.', findings: [{ ...finding, confidence: 'certain' }] }), response]
    const { deps, model, traces } = dependencies(new MockLanguageModelV3({ doStream: async () => stream(replies.shift()!) }))
    const configuredDeps = { ...deps, modelFactory: { ...deps.modelFactory, structuredOutputModes: () => [mode] } }
    const result = await appendQualityReview(configuredDeps, input(), original, snapshot)
    expect(result.parts[1]).toMatchObject({ status: 'completed' })
    expect(model.doStreamCalls).toHaveLength(2)
    for (const call of model.doStreamCalls) {
      expect(call.responseFormat?.type).toBe(mode === 'text' ? 'text' : 'json')
      expect(Boolean(call.responseFormat && 'schema' in call.responseFormat && call.responseFormat.schema)).toBe(mode === 'schema')
    }
    expect(traces.map(trace => trace.diagnostics?.protocolMode)).toEqual([mode, mode])
    expect(traces[1]?.requestSystem).toContain('Return exactly one JSON object matching this shape')
    expect(JSON.stringify(traces[1]?.requestMessages)).toContain('Invalid option: expected one of')
  })

  test('report repair receives safe syntax diagnostics and can recover surplus closers in its response', async () => {
    const replies = [`${response} PRIVATE_EXTRA_TEXT`, `${response}]}`]
    const { deps, model, traces } = dependencies(new MockLanguageModelV3({ doStream: async () => stream(replies.shift()!) }))
    const result = await appendQualityReview(deps, input(), original, snapshot)
    expect(result.parts[1]).toMatchObject({ status: 'completed', findings: [finding], diagnostics: { attempts: 2,
      issues: [{ code: 'invalid_json', attempt: 1, position: response.length }],
      normalizations: [{ attempt: 2, code: 'trailing_closers_removed', removedCharacters: 2 }],
    } })
    expect(model.doStreamCalls).toHaveLength(2)
    expect(JSON.stringify(traces[1]?.requestMessages)).toContain('Remove trailing content')
    expect(ChatMessagePartSchema.safeParse(result.parts[1]).success).toBe(true)
  })

  test('a structured-output rejection cannot multiply the review call budget through protocol fallback', async () => {
    const { deps, model } = dependencies(new MockLanguageModelV3({ doStream: async () => {
      throw Object.assign(new Error('Unsupported response_format json_schema'), { structuredOutputRejected: true, statusCode: 400 })
    } }))
    const configuredDeps = { ...deps, modelFactory: { ...deps.modelFactory,
      structuredOutputModes: () => ['schema' as const, 'json' as const, 'text' as const],
    } }
    const result = await appendQualityReview(configuredDeps, input(), original, snapshot)
    expect(result.parts[0]).toBe(original.parts[0])
    expect(result.parts[1]).toMatchObject({ status: 'unavailable', reason: 'provider_error' })
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('recovering closers retains verified advice as partial when an evidence error survives repair', async () => {
    const raw = `${JSON.stringify({ summary: 'Two concerns.', findings: [finding,
      { ...finding, title: 'Invented concern', evidence: [{ sourceId: 'script', quote: '虚构内容' }] }],
    })}]}`
    const { deps, model } = dependencies(new MockLanguageModelV3({ doStream: async () => stream(raw) }))
    const result = await appendQualityReview(deps, input(), original, snapshot)
    expect(result.parts[0]).toBe(original.parts[0])
    expect(result.parts[1]).toMatchObject({ status: 'partial', reason: 'invalid_response', findings: [finding],
      diagnostics: { attempts: 2, normalizations: [{ attempt: 1 }, { attempt: 2 }],
        issues: [{ attempt: 1, code: 'unsupported_quote' }, { attempt: 2, code: 'unsupported_quote' }] } })
    expect(model.doStreamCalls).toHaveLength(2)
    expect(ChatMessagePartSchema.safeParse(result.parts[1]).success).toBe(true)
  })

  test('accepting a JSON wrapper does not bypass target and evidence checks', () => {
    const wrap = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
    expect(() => parseQualityReview(wrap({ summary: 'Unknown target', findings: [{ ...finding, targetIds: ['sh_fake'] }] }), snapshot)).toThrow()
    expect(() => parseQualityReview(wrap({ summary: 'Invented evidence', findings: [{ ...finding,
      evidence: [{ sourceId: 'script', quote: 'This line does not exist.' }],
    }] }), snapshot)).toThrow()
    expect(() => parseQualityReview(`\`\`\`json\n${response.slice(0, -1)}\n\`\`\``, snapshot)).toThrow()
    expect(() => parseQualityReview(`${wrap({ summary: 'One', findings: [] })}\n${wrap({ summary: 'Two', findings: [] })}`, snapshot)).toThrow()
  })

  test.each(['unknown target', 'invented evidence', 'malformed JSON'])('%s is unavailable advice, not a main generation failure', async mode => {
    const raw = mode === 'malformed JSON' ? 'not JSON' : JSON.stringify({ summary: 'invalid', findings: [{ ...finding,
      ...(mode === 'unknown target' ? { targetIds: ['sh_fake'] } : { evidence: [{ sourceId: 'script', quote: '一百人齐声喊叫' }] }),
    }] })
    const { deps, model } = dependencies(new MockLanguageModelV3({ doStream: async () => stream(raw) }))
    const result = await appendQualityReview(deps, input(), original, snapshot)
    expect(result.parts[0]).toBe(original.parts[0])
    expect(result.parts[1]).toMatchObject({ status: 'unavailable', reason: 'invalid_response', findings: [] })
    expect(model.doStreamCalls).toHaveLength(2)
  })

  test.each(['storyboard', 'video_prompts', 'node_form', 'assets'] as const)('%s accepts a missing display description without another paid call', async subject => {
    const { description: _, ...withoutDescription } = finding
    const raw = `\`\`\`json\n${JSON.stringify({ summary: 'Check the line.', findings: [withoutDescription] })}\n\`\`\``
    const { deps, model } = dependencies(new MockLanguageModelV3({ doStream: async () => stream(raw) }))
    const result = await appendQualityReview(deps, input(), original, { ...snapshot, subject })
    expect(result.parts[0]).toBe(original.parts[0])
    expect(result.parts[1]).toMatchObject({ subject, status: 'completed', findings: [{ description: finding.suggestion }],
      diagnostics: { attempts: 1, issues: [], normalizedFields: ['findings[0].description'] } })
    expect(ChatMessagePartSchema.safeParse(result.parts[1]).success).toBe(true)
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('decoded JSON evidence is exact within a field, never joined across fields or paraphrased', () => {
    const text = '他说："明天见。"\n全班学生保持在座。'
    const context = { ...snapshot, references: [{ id: 'script', label: 'Source shot', text: JSON.stringify({ body: text, next: '等待。' }) }] }
    const raw = (quote: string) => JSON.stringify({ summary: 'Check.', findings: [{ ...finding, evidence: [{ sourceId: 'script', quote }] }] })
    expect(parseQualityReview(raw(text), context).findings).toHaveLength(1)
    expect(() => parseQualityReview(raw(`${text}等待。`), context)).toThrow()
    expect(() => parseQualityReview(raw('他说："明天见。" 全班学生保持在座。'), context)).toThrow()
    const inspected = inspectQualityReview(JSON.stringify({ summary: 'Check.', findings: [finding, { ...finding,
      targetIds: ['invented'], evidence: [{ sourceId: 'invented', quote: text }],
    }] }), snapshot)
    expect(inspected.findings).toEqual([finding])
    expect(inspected.issues.map(issue => issue.code)).toEqual(['unknown_target', 'unknown_source'])
  })

  test('one report-only repair receives field diagnostics, is traced and both responses are cached on resume', async () => {
    const replies = [JSON.stringify({ summary: 'Check.', findings: [{ ...finding, confidence: 'certain' }] }), response]
    const { deps, model, traces } = dependencies(new MockLanguageModelV3({ doStream: async () => stream(replies.shift()!) }))
    const cachedDeps = { ...deps, llmTrace: { ...deps.llmTrace,
      findCompleted: async ({ requestHash }: { requestHash: string }) => traces.find(trace => trace.diagnostics?.requestHash === requestHash)?.responseText,
    } }
    const request = input()
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await appendQualityReview(cachedDeps, request, original, snapshot)
      expect(result.parts[0]).toBe(original.parts[0])
      expect(result.parts[1]).toMatchObject({ status: 'completed', findings: [finding], diagnostics: { attempts: 2,
        issues: [{ attempt: 1, code: 'invalid_shape', path: 'findings[0].confidence' }] } })
      expect(ChatMessagePartSchema.safeParse(result.parts[1]).success).toBe(true)
    }
    expect(model.doStreamCalls).toHaveLength(2)
    expect(traces.map(trace => [trace.stepId, trace.purpose])).toEqual([['quality.review', 'generate'], ['quality.review.repair', 'repair']])
    expect(JSON.stringify(traces[1]?.requestMessages)).toContain('findings[0].confidence')
  })

  test.each(['invalid', 'provider error', 'empty', 'drops verified advice', 'timeout'] as const)('a repair with %s retains verified advice as partial, never a clean verdict', async outcome => {
    const raw = JSON.stringify({ summary: 'Two concerns.', findings: [finding, { ...finding, title: 'Unsupported finding',
      evidence: [{ sourceId: 'script', quote: '虚构的台词' }],
    }] })
    const { deps } = dependencies()
    if (outcome === 'timeout') deps.qualityReview = reviewBudget(1_100)
    let calls = 0
    const result = await appendQualityReview(deps, input(), original, snapshot, async () => {
      if (++calls === 1) return raw
      if (outcome === 'provider error') throw new Error('provider failed')
      if (outcome === 'timeout') return new Promise(() => {})
      if (outcome === 'empty') return JSON.stringify({ summary: 'Everything passed.', findings: [] })
      if (outcome === 'drops verified advice') return JSON.stringify({ summary: 'One concern.', findings: [{ ...finding,
        evidence: [{ sourceId: 'script', quote: '全班学生保持在座。' }],
      }] })
      return raw
    })
    expect(calls).toBe(2)
    expect(result.parts[0]).toBe(original.parts[0])
    expect(result.parts[1]).toMatchObject({ status: 'partial', summary: '', diagnostics: { attempts: 2 } })
    const report = result.parts[1]
    if (report?.type !== 'quality_review') throw new Error('Missing report')
    expect(report.findings).toContainEqual(expect.objectContaining(finding))
    expect(report.findings.some(item => item.title === 'Unsupported finding')).toBe(false)
    expect(ChatMessagePartSchema.safeParse(report).success).toBe(true)
  })

  test('discarding every invalid finding on repair cannot manufacture an empty clean report', async () => {
    const { deps } = dependencies()
    let calls = 0
    const result = await appendQualityReview(deps, input(), original, snapshot, async () => ++calls === 1
      ? JSON.stringify({ summary: 'Check.', findings: [{ ...finding, targetIds: ['fake'] }] })
      : JSON.stringify({ summary: 'Everything passed.', findings: [] }))
    expect(result.parts[1]).toMatchObject({ status: 'unavailable', reason: 'invalid_response', findings: [],
      diagnostics: { issues: [{ code: 'unknown_target' }, { code: 'dropped_findings' }] } })
    expect(calls).toBe(2)
  })

  test('partial reports retain distinct concerns citing the same target and evidence', async () => {
    const { deps } = dependencies()
    const second = { ...finding, title: '确认说话人' }
    const raw = JSON.stringify({ summary: 'Check.', findings: [finding, second, { ...finding, targetIds: ['fake'] }] })
    const result = await appendQualityReview(deps, input(), original, snapshot, async () => raw)
    expect(result.parts[1]).toMatchObject({ status: 'partial', findings: [finding, second] })
  })

  test('insufficient repair time preserves grounded findings and makes no second call', async () => {
    const { deps } = dependencies()
    deps.qualityReview = reviewBudget(500)
    let calls = 0
    const result = await appendQualityReview(deps, input(), original, snapshot, async () => {
      calls++
      return JSON.stringify({ summary: 'Check.', findings: [finding, { ...finding, confidence: 'certain' }] })
    })
    expect(calls).toBe(1)
    expect(result.parts[1]).toMatchObject({ status: 'partial', reason: 'time_budget', findings: [finding], diagnostics: { attempts: 1 } })
  })

  test('cancellation during report repair is propagated instead of reviving the main run', async () => {
    const { deps } = dependencies()
    const controller = new AbortController()
    const request = { ...input(), control: { signal: controller.signal, deadlineAt: Date.now() + 30_000, assertActive: async () => {} } }
    let calls = 0
    await expect(appendQualityReview(deps, request, original, snapshot, async () => {
      if (++calls === 1) return 'broken JSON'
      controller.abort(new Error('cancelled during report repair'))
      throw controller.signal.reason
    })).rejects.toThrow('cancelled during report repair')
    expect(calls).toBe(2)
  })

  test('rate limiting is not retried and does not fail the generated result', async () => {
    const { deps, model } = dependencies(new MockLanguageModelV3({ doStream: async () => { throw Object.assign(new Error('rate limited'), { status: 429 }) } }))
    const result = await appendQualityReview(deps, input(), original, snapshot)
    expect(model.doStreamCalls).toHaveLength(1)
    expect(result).toMatchObject({ status: 'sent', parts: [original.parts[0], { status: 'unavailable' }] })
  })

  test('deadline settles even a transport that ignores abort, preserving the result', async () => {
    const { deps } = dependencies()
    deps.qualityReview = reviewBudget(15)
    const started = Date.now()
    const result = await appendQualityReview(deps, input(), original, snapshot, async () => new Promise(() => {}))
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(result.parts[1]).toMatchObject({ status: 'unavailable', reason: 'timeout' })
  })

  test('a review cut off by its own deadline settles its step on the main run', async () => {
    // A reasoning model streams nothing visible before the deadline.
    const { deps } = dependencies(new MockLanguageModelV3({ doStream: async () => ({ stream: new ReadableStream({ start: () => {} }) }) }))
    deps.qualityReview = reviewBudget(50)
    const request = input()
    const steps: Array<{ stepId: string; status: string; data?: Record<string, unknown> }> = []
    request.publishStep = step => { steps.push(step) }
    const result = await appendQualityReview(deps, request, original, snapshot)
    expect(result.parts[1]).toMatchObject({ status: 'unavailable', reason: 'timeout' })
    const review = steps.filter(step => step.stepId === 'quality.review')
    expect(review[0]?.status).toBe('start')
    expect(review.at(-1)).toMatchObject({ status: 'failed', data: { advisory: true, reason: 'timeout' } })
  })

  test('a model that never starts writing is let go by the first-output window, not the total', async () => {
    const { deps, traces } = dependencies(new MockLanguageModelV3({ doStream: async () => ({ stream: new ReadableStream({ start: () => {} }) }) }))
    deps.qualityReview = { settings: () => ({ enabled: true, firstOutputTimeoutMs: 60, idleTimeoutMs: 5_000, totalTimeoutMs: 10_000 }) }
    const started = Date.now()
    const result = await appendQualityReview(deps, input(), original, snapshot)
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(result.parts[1]).toMatchObject({ status: 'unavailable', reason: 'no_output' })
    // Trace persistence follows the abort asynchronously; it must retain the timeout category.
    for (let i = 0; i < 100 && !traces.length; i++) await new Promise(resolve => setTimeout(resolve, 5))
    expect(traces.at(-1)).toMatchObject({ errorCode: 'AI_PROVIDER_TIMEOUT', diagnostics: { timeoutPhase: 'first_chunk' } })
  })

  test('a review that begins output and then stalls records idle timeout while preserving generation', async () => {
    const { deps, traces } = dependencies(new MockLanguageModelV3({ doStream: async () => ({ stream: new ReadableStream({
      start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] })
        controller.enqueue({ type: 'text-start', id: 't' })
        controller.enqueue({ type: 'text-delta', id: 't', delta: '{' })
      },
    }) }) }))
    deps.qualityReview = { settings: () => ({ enabled: true, firstOutputTimeoutMs: 1000, idleTimeoutMs: 60, totalTimeoutMs: 10_000 }) }
    const result = await appendQualityReview(deps, input(), original, snapshot)
    expect(result.status).toBe('sent')
    expect(result.parts[0]).toEqual(original.parts[0])
    expect(result.parts[1]).toMatchObject({ status: 'unavailable', reason: 'timeout' })
    for (let i = 0; i < 100 && !traces.length; i++) await new Promise(resolve => setTimeout(resolve, 5))
    expect(traces.at(-1)).toMatchObject({ errorCode: 'AI_PROVIDER_TIMEOUT', diagnostics: { timeoutPhase: 'idle' } })
  })

  test('a model that keeps writing outlives the first-output window and completes', async () => {
    const pieces = response.match(/.{1,12}/gs) ?? []
    const slow = new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: [
      { type: 'stream-start' as const, warnings: [] }, { type: 'text-start' as const, id: 'text_1' },
      ...pieces.map(delta => ({ type: 'text-delta' as const, id: 'text_1', delta })), { type: 'text-end' as const, id: 'text_1' },
      { type: 'finish' as const, finishReason: { raw: 'stop', unified: 'stop' } as const,
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } } },
    ], initialDelayInMs: 10, chunkDelayInMs: 10 }) }) })
    const { deps } = dependencies(slow)
    deps.qualityReview = { settings: () => ({ enabled: true, firstOutputTimeoutMs: 100, idleTimeoutMs: 200, totalTimeoutMs: 10_000 }) }
    const started = Date.now()
    const result = await appendQualityReview(deps, input(), original, snapshot)
    expect(Date.now() - started).toBeGreaterThan(100)
    expect(result.parts[1]).toMatchObject({ status: 'completed', findings: [{ title: '核对台词' }] })
  })

  test('review stays in the active task and reports progress before returning the final reply', async () => {
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const { deps, model } = dependencies(new MockLanguageModelV3({ doStream: async () => {
      started.resolve()
      await gate.promise
      return stream(response)
    } }))
    const request = input()
    const steps: Array<{ stepId: string; status: string }> = []
    request.publishStep = step => { steps.push(step) }
    let returned = false
    const pending = appendQualityReview(deps, request, original, snapshot).then(result => { returned = true; return result })
    await started.promise
    expect(returned).toBe(false)
    expect(steps).toContainEqual(expect.objectContaining({ stepId: 'quality.review', status: 'start' }))
    gate.resolve()
    const result = await pending
    expect(result.parts[1]).toMatchObject({ status: 'completed', findings: [{ title: '核对台词' }] })
    expect(result.parts[1]).not.toHaveProperty('deadlineAt')
    expect(model.doStreamCalls).toHaveLength(1)
    expect(steps.at(-1)).toMatchObject({ stepId: 'quality.review', status: 'complete' })
  })

  test('a disabled review adds nothing', async () => {
    const { deps, model } = dependencies()
    deps.qualityReview = { settings: () => ({ enabled: false, firstOutputTimeoutMs: 90_000, idleTimeoutMs: 30_000, totalTimeoutMs: 180_000 }) }
    const request = input()
    expect(await appendQualityReview(deps, request, original, snapshot)).toBe(original)
    expect(model.doStreamCalls).toHaveLength(0)
  })

  test('a cancelled primary run is not revived by fail-open review', async () => {
    const { deps } = dependencies()
    const controller = new AbortController()
    const request = input()
    request.control = { signal: controller.signal, deadlineAt: Date.now() + 30_000,
      assertActive: async () => {},
    }
    await expect(appendQualityReview(deps, request, original, snapshot, async () => {
      controller.abort(new Error('superseded primary run'))
      throw controller.signal.reason
    })).rejects.toThrow('superseded primary run')
  })

  test('oversized/missing context and insufficient remaining time never make a model call', async () => {
    const { deps, model } = dependencies()
    const large = await appendQualityReview(deps, input(), original, { ...snapshot, references: [{ id: 'script', label: 'script', text: '文'.repeat(80_001) }] })
    expect(large.parts[1]).toMatchObject({ status: 'skipped', reason: 'input_limit' })
    const missing = await appendQualityReview(deps, input(), original, { ...snapshot, references: [] })
    expect(missing.parts[1]).toMatchObject({ status: 'skipped', reason: 'missing_context' })
    const request = { ...input(), control: { signal: new AbortController().signal, deadlineAt: Date.now() + 5_500, assertActive: async () => {} } }
    expect((await appendQualityReview(deps, request, original, snapshot)).parts[1]).toMatchObject({ reason: 'time_budget' })
    expect(model.doStreamCalls).toHaveLength(0)
  })

  test('disabled review and explicit repair do not create another paid review', async () => {
    const { deps, model } = dependencies()
    const { qualityReview: _, ...disabled } = deps
    expect(await appendQualityReview(disabled, input(), original, snapshot)).toBe(original)
    const request = input()
    request.run!.runIntent = { mode: 'revise', qualityReview: { messageId: 'original', reviewId: 'report', findingIds: ['finding'] } }
    expect(await appendQualityReview(deps, request, original, snapshot)).toBe(original)
    // The production agent reads results from the workspace and asks for no report.
    const agentRun = input()
    agentRun.run!.runIntent = { mode: 'write_episode_storyboard', skipReview: true }
    expect(await appendQualityReview(deps, agentRun, original, snapshot)).toBe(original)
    expect(model.doStreamCalls).toHaveLength(0)
  })

  test('same-run completed review is replayed without another model charge', async () => {
    const { deps, model, traces } = dependencies()
    const cachedDeps = { ...deps, llmTrace: { ...deps.llmTrace,
      findCompleted: async ({ requestHash }: { requestHash: string }) => traces.find(trace => trace.diagnostics?.requestHash === requestHash)?.responseText,
    } }
    const request = input()
    await appendQualityReview(cachedDeps, request, original, snapshot)
    await appendQualityReview(cachedDeps, request, original, snapshot)
    expect(model.doStreamCalls).toHaveLength(1)
    await appendQualityReview(cachedDeps, request, original, { ...snapshot, targets: [{ ...snapshot.targets[0]!, text: 'Changed text.' }] })
    expect(model.doStreamCalls).toHaveLength(2)
  })

  test('reviewing freely phrased prose with no findings is not a semantic hard rejection', () => {
    const raw = JSON.stringify({ summary: '未发现有证据的问题。', findings: [] })
    expect(parseQualityReview(raw, snapshot).findings).toEqual([])
  })

  test('local revision targets only changed shots with adjacent shots as context', () => {
    const before = ['一', '二', '三', '四'].map((body, index) => `#shot ${index + 1} [sh_000${index + 1}]\nduration: 14s\n---\n${body}`).join('\n\n')
    const review = storyboardReviewSnapshot({ before, content: before.replace('---\n二', '---\n新二'), script: 'script', selection: true })
    expect(review.targets.map(target => target.id)).toEqual(['sh_0002'])
    expect(review.references.map(source => source.id)).toEqual(['script', 'neighbor:sh_0001', 'neighbor:sh_0003'])
    const promptOnly = storyboardReviewSnapshot({ before, content: before, script: 'script', selection: true,
      targetIds: ['sh_0002'], prompts: 'A new video prompt for sh_0002.' })
    expect(promptOnly.targets.map(target => target.id)).toEqual(['sh_0002'])
    expect(promptOnly.references.some(source => source.id === 'video-prompts')).toBe(true)
  })
})

test('asset review sends each full identity once while preserving legacy omission fingerprints', async () => {
  const time = '2026-01-01T00:00:00.000Z'
  const asset = StoryAssetSchema.parse({ id: 'hero', accountId: 'account', refKey: 'char_hero', name: 'Hero', assetType: 'character',
    description: 'IDENTITY-FULL-DESCRIPTION', scope: { type: 'project', id: 'project' }, createdAt: time, updatedAt: time,
    variants: [], images: [], voices: [] })
  const targets = assetReviewTargets([asset])
  const index = targets.find(target => target.id === 'missing-assets')!
  const legacyText = JSON.stringify(targets.filter(target => target.id !== 'missing-assets'))
  expect(index.fingerprintText).toBe(legacyText)
  expect(index.text).not.toContain(asset.description!)
  const { deps, model } = dependencies(new MockLanguageModelV3({ doStream: async () => stream('{"summary":"No supported issues","findings":[]}') }))
  const result = await appendQualityReview(deps, input(), original, { subject: 'assets', scope: 'full', targets,
    references: [{ id: 'script', label: 'Source', text: 'Hero walks home.' }] })
  const payload = JSON.stringify(model.doStreamCalls[0]?.prompt)
  expect(payload.match(/IDENTITY-FULL-DESCRIPTION/g)).toHaveLength(1)
  expect(payload).not.toContain('fingerprintText')
  const review = result.parts.find(part => part.type === 'quality_review')
  if (review?.type !== 'quality_review') throw new Error('Expected review')
  expect(review.targets.find(target => target.id === 'missing-assets')?.fingerprint).toBe(createHash('sha256').update(legacyText).digest('hex'))
  expect(assetReviewTargets([{ ...asset, description: 'Edited identity' }]).at(-1)?.fingerprintText).not.toBe(index.fingerprintText)
  expect(assetReviewTargets([{ ...asset, updatedAt: '2026-02-01T00:00:00.000Z' }]).at(-1)?.fingerprintText).toBe(index.fingerprintText)
})

describe('the canvas quality review switch', () => {
  const onCanvas = (): GenerateAssistantMessageInput => ({ ...input(), thread: { ...input().thread!, workflowId: 'wf_1' } })
  test('off: nothing is reviewed and no model is called; on or unknown canvas: reviewed', async () => {
    const { deps, model } = dependencies()
    const asked: string[] = []
    const switched = (on: boolean) => ({ ...deps, qualityReview: { ...deps.qualityReview,
      enabledFor: async (_accountId: string, workflowId: string) => { asked.push(workflowId); return on } } })
    const off = await appendQualityReview(switched(false), onCanvas(), original, snapshot)
    expect(off).toBe(original)
    expect(model.doStreamCalls).toHaveLength(0)
    expect(asked).toEqual(['wf_1'])
    const on = await appendQualityReview(switched(true), onCanvas(), original, snapshot)
    expect(on.parts[1]).toMatchObject({ type: 'quality_review', status: 'completed' })
    // A reply outside a canvas has no switch to read.
    const outside = await appendQualityReview(switched(false), input(), original, snapshot)
    expect(outside.parts[1]).toMatchObject({ type: 'quality_review' })
  })

  test('a review the person asked for runs with the canvas switch off', async () => {
    const { deps } = dependencies()
    const off = { ...deps, qualityReview: { ...deps.qualityReview, enabledFor: async () => false } }
    const result = await appendQualityReview(off, onCanvas(), original, snapshot, undefined, { requested: true })
    expect(result.parts[1]).toMatchObject({ type: 'quality_review', status: 'completed' })
  })
})
