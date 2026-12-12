import { describe, expect, test } from 'bun:test'
import type { LanguageModel } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'

import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import { ModelCallError } from '../../../../../lib/ai/model-errors'
import { followedReferenceShots, productionReviewChain, storyboardBlock } from './chain'

const reply = (text: string) => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'stream-start' as const, warnings: [] },
      { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: text }, { type: 'text-end' as const, id: 't' },
      { type: 'finish' as const, finishReason: { raw: 'stop', unified: 'stop' } as const,
        usage: { inputTokens: { cacheRead: undefined, cacheWrite: undefined, noCache: 10, total: 10 }, outputTokens: { reasoning: undefined, text: 1, total: 1 } } },
    ],
    chunkDelayInMs: null, initialDelayInMs: null,
  }),
})

const harness = (editing?: 'simple' | 'advanced') => {
  const seen: Array<{ texts: string[]; files: number; system: string }> = []
  const model = new MockLanguageModelV3({
    doStream: async options => {
      const parts = options.prompt.flatMap(message => Array.isArray(message.content) ? message.content as Array<{ type: string; text?: string }> : [])
      const system = options.prompt.flatMap(message => message.role === 'system' && typeof message.content === 'string' ? [message.content] : []).join('\n')
      seen.push({ texts: parts.flatMap(part => part.type === 'text' ? [part.text ?? ''] : []), files: parts.filter(part => part.type === 'file').length, system })
      return reply('#1 sh_a: one office; the street is missing.')
    },
  })
  const read: string[] = []
  const watched: string[] = []
  const deps = {
    modelFactory: { isConfigured: () => true, providerName: () => 'test', createModel: () => model as LanguageModel, modelId: () => 'vision-model' },
    timeoutMs: 60_000, llmTrace: { record: async () => undefined },
    promptModulesService: { listActiveModules: async () => ({ items: [] }) },
    referenceVideos: {
      videoImages: async (_account: string, mediaObjectId: string, detail: string) => {
        read.push(`${mediaObjectId}:${detail}`)
        if (mediaObjectId === 'media_gone') throw new Error('not found')
        return { seconds: 12, images: [{ data: new Uint8Array([0xff, 0xd8, 0xff]), times: [0.5, 1] }, { data: new Uint8Array([0xff, 0xd8, 0xff]), times: [1.5, 2] }] }
      },
    },
    mediaViewing: {
      // The first look at a shot loses its connection once; the review tries it again before calling it unread.
      // A model that went silent is not tried again.
      watch: async (_account: string, mediaObjectId: string) => {
        watched.push(mediaObjectId)
        if (mediaObjectId === 'media_slow') throw new ModelCallError('AI_PROVIDER_TIMEOUT', { failureSource: 'local_timeout' })
        if (mediaObjectId === 'media_gone' || watched.filter(id => id === mediaObjectId).length === 1) throw new ModelCallError('AI_PROVIDER_NETWORK', { failureSource: 'network' })
        return { mediaObjectId, range: [0, 12_000], method: 'frames', cached: false, tokens: 10, result: { summary: 'an office', picture: [], defects: [], usable: [], sound: { speech: [], pauses: [], recognized: false } } }
      },
    },
  } as unknown as ChainRuntimeDeps
  const run = (request: string) => ({
    accountId: 'account_1', userId: 'user_1', locale: 'en',
    history: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: request }] }] as unknown as GenerateAssistantMessageInput['history'],
    run: { id: 'run_1', attempt: 1, chainKey: 'production.review', runIntent: { mode: 'review_shots', skipReview: true, detail: 'quality', ...(editing ? { editing } : {}), shots: [
      { id: 'sh_a', label: '#1 sh_a', mediaObjectId: 'media_a' }, { id: 'sh_b', label: '#2 sh_b', mediaObjectId: 'media_gone' }] } } as unknown as GenerateAssistantMessageInput['run'],
  }) as GenerateAssistantMessageInput
  return { execute: (request: string) => productionReviewChain.createExecutor(deps)(run(request), () => undefined), seen, read, watched }
}

describe('production.review', () => {
  test('in simple editing mode the review is told the cut joins current takes whole, and says only whether to render again (design 40 §2.2)', async () => {
    const h = harness('simple')
    await h.execute('Look.')
    const texts = h.seen[0]!.texts.join('\n')
    expect(texts).toContain('Editing mode: simple')
    expect(texts).not.toContain('audioShiftMs')
    expect(h.seen[0]!.system).toContain('whether regeneration is needed')
    expect(h.seen[0]!.system).not.toContain('one of three conclusions')
  })
  test('each rendered shot is shown as its stills at the chosen detail beside its observation; a shot that cannot be read is said so', async () => {
    const h = harness()
    const result = await h.execute('Her hair looks like it floats.')
    expect(result).toMatchObject({ status: 'sent', parts: [{ type: 'text', text: '#1 sh_a: one office; the street is missing.' }] })
    expect(h.read).toEqual(['media_a:quality', 'media_gone:quality'])
    // A failed observation is tried once more; one that fails again is reported unread.
    // Shots are read side by side (design 40 §2.5), so only each shot's own order is fixed.
    expect([...h.watched].sort()).toEqual(['media_a', 'media_a', 'media_gone', 'media_gone'])
    expect(h.seen).toHaveLength(1)
    expect(h.seen[0]!.files).toBe(2)
    const texts = h.seen[0]!.texts.join('\n')
    expect(texts).toContain('## Request\nHer hair looks like it floats.')
    expect(texts).toContain('[Rendered #1 sh_a · 12s · image 1 of 2 · the next image holds its picture at 0.5s, 1s]')
    expect(texts).toContain('[Rendered #2 sh_b · its picture could not be read]')
    expect(texts).toContain('"summary":"an office"')
    expect(texts).toContain('"error":"AI_PROVIDER_NETWORK: The selected model could not complete this observation."')
    expect(h.seen[0]!.system).toContain('compare picture with picture')
    expect(h.seen[0]!.system).toContain('one of three conclusions')
    expect(texts).toContain('audioShiftMs')
    expect(h.seen[0]!.system).not.toContain('No visual input')
  })

  test('a shot\'s own storyboard block and the reference shots it names are found for its stills', () => {
    const storyboard = '#shot 1 [sh_a]\nduration: 12s\n---\n参考镜头: R2–R4\n办公室\n\n#shot 2 [sh_b] - [k1]\nduration: 13s\n---\nReference shots: R5-R6\nstreet'
    expect(storyboardBlock(storyboard, 'sh_a')).toBe('#shot 1 [sh_a]\nduration: 12s\n---\n参考镜头: R2–R4\n办公室')
    expect(storyboardBlock(storyboard, 'sh_b')).toContain('Reference shots: R5-R6')
    expect(storyboardBlock(storyboard, 'sh_x')).toBeUndefined()
    expect(followedReferenceShots(storyboardBlock(storyboard, 'sh_a')!)).toEqual([2, 3, 4])
    expect(followedReferenceShots(storyboardBlock(storyboard, 'sh_b')!)).toEqual([5, 6])
    expect(followedReferenceShots('no line')).toEqual([])
  })
})
