import { expect, test } from 'bun:test'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import { resolveSourceNormalization } from './source-boundaries'
import { splitContentHash } from '../../../../series/script-split-plan'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'

const input: GenerateAssistantMessageInput = { accountId: 'a', userId: 'u', locale: 'zh-Hans', history: [] }
const source = ['一', '二', '三'].map((number, index) => `# 第${index + 1}集 · 第 ${index + 1} 集\n\n《夏末长信》\n\n第${number}集\n\n林岚：第${index + 1}次见面。\n`).join('\n---\n\n')
const fixture = (classify: (candidate: { line: number; heading: string }, index: number, call: number) => string,
  evidence?: (heading: string, call: number) => string) => {
  let calls = 0
  const model = new MockLanguageModelV3({ doStream: async options => {
    calls++
    const message = options.prompt.findLast(message => message.role === 'user')!
    const text = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    const page = JSON.parse(text.split('\nCorrect the classifications:')[0]!)
    const response = { decisions: page.candidates.map((candidate: { line: number; heading: string }, index: number) => ({
      line: candidate.line, kind: classify(candidate, index, calls), evidence: evidence?.(candidate.heading, calls) ?? candidate.heading,
      reason: '外层集标题后再次出现同一集号，正文只出现一次。',
    })) }
    return { stream: simulateReadableStream({ initialDelayInMs: null, chunkDelayInMs: null, chunks: [
      { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: JSON.stringify(response) }, { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } } },
    ] }) }
  } })
  return { model, deps: { modelFactory: { createModel: () => model, providerName: () => 'test' }, llmTrace: { record: async () => {} }, timeoutMs: 1000 } as unknown as ChainRuntimeDeps }
}
const parseMetadata = (normalization: Awaited<ReturnType<typeof resolveSourceNormalization>>) => {
  const result = normalization.parse(JSON.stringify({ storySummary: '相遇。', continuityNotes: [],
    episodes: normalization.fixedEpisodes.map(episode => ({ startLine: episode.startLine, title: '相遇', synopsis: '林岚说话。' })) }))
  if (!result.ok) throw new Error(result.errors.join('; '))
  return result.value
}

test('semantic review resolves the real 3-to-6 duplicate-heading regression without deleting any source text', async () => {
  const { deps, model } = fixture(candidate => candidate.heading.startsWith('#') ? 'episode' : 'repeated_heading')
  const normalization = await resolveSourceNormalization(deps, input, source, 1)
  expect(normalization.fixedEpisodes).toHaveLength(3)
  const result = parseMetadata(normalization)
  expect(result.script).toBe(source)
  expect(result.summary.splitPlan?.segments).toHaveLength(3)
  expect(result.summary.splitPlan?.segments.map(segment => source.slice(segment.sourceStart, segment.sourceEnd)).join('')).toBe(source)
  expect(result.summary.splitPlan?.boundaryDecisions?.filter(decision => decision.kind === 'repeated_heading')).toHaveLength(3)
  expect(model.doStreamCalls).toHaveLength(1)
})

test('workbench provenance fixes three units without spending a boundary-review model call', async () => {
  const { deps, model } = fixture(() => { throw new Error('must not call') })
  const starts = [...source.matchAll(/^# 第/gm)].map(match => match.index!)
  const normalization = await resolveSourceNormalization(deps, input, source, 1, { importSnapshot: {
    scriptId: 'script', sourceVersion: 1, sourceHash: splitContentHash(source), sourceLength: source.length,
    episodes: starts.map((start, index) => ({ start, end: starts[index + 1] ?? source.length, number: index + 1, title: `第 ${index + 1} 集` })),
  } })
  expect(normalization.fixedEpisodes).toHaveLength(3)
  expect(parseMetadata(normalization).script).toBe(source)
  expect(model.doStreamCalls).toHaveLength(0)
})

test('full alternate bodies are retained; a repeated number is insufficient reason to merge', async () => {
  const { deps, model } = fixture((_candidate, index, call) => index === 0 ? 'episode' : call === 1 ? 'repeated_heading' : 'alternate_version')
  const text = '第1集\n甲：离开。\n第1集\n甲：留下。'
  const result = parseMetadata(await resolveSourceNormalization(deps, input, text, 1))
  expect(result.summary.episodes).toHaveLength(2)
  expect(result.script).toContain('甲：离开。')
  expect(result.script).toContain('甲：留下。')
  expect(model.doStreamCalls).toHaveLength(2)
})

test('invented evidence is repaired and uncertainty never falls back to six episodes', async () => {
  const { deps, model } = fixture(candidate => candidate.heading.startsWith('#') ? 'episode' : 'repeated_heading', (heading, call) => call === 1 ? '不存在的证据' : heading)
  expect((await resolveSourceNormalization(deps, input, source, 1)).fixedEpisodes).toHaveLength(3)
  expect(model.doStreamCalls).toHaveLength(2)
  const uncertain = fixture(() => 'uncertain')
  await expect(resolveSourceNormalization(uncertain.deps, input, source, 1)).rejects.toMatchObject({ code: 'SCRIPT_SOURCE_BOUNDARIES_AMBIGUOUS' })
})

test('title pages attach to the following body and a short dialogue remains a valid episode', async () => {
  const { deps } = fixture(candidate => candidate.heading.startsWith('#') ? 'front_matter' : 'episode')
  const result = parseMetadata(await resolveSourceNormalization(deps, input, source, 1))
  expect(result.summary.splitPlan?.segments).toHaveLength(3)
  for (const segment of result.summary.splitPlan!.segments) expect(result.script.slice(segment.start, segment.end)).toMatch(/^# 第/)
  const short = await resolveSourceNormalization(deps, input, '第1集\n甲：走。', 1)
  expect(short.fixedEpisodes).toHaveLength(1)
})
