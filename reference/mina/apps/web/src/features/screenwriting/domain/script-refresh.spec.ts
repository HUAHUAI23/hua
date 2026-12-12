import { describe, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import type { ScriptDocument, ScriptOverview, ScriptRunEvent } from '@mina/contracts/modules/screenwriting'

import { screenwritingKeys } from '../api/keys'
import { refreshScreenwritingExceptBodies, refreshScriptTargets, SCRIPT_RECONNECT_TARGETS, scriptRefreshTargets, summarizeScriptDocument, writeBackScriptDocument } from './script-refresh'
import { relaxWhileRealtime, SCRIPT_REALTIME_FALLBACK_MS } from './script-realtime'

const event = (type: ScriptRunEvent['type'], payload: Record<string, unknown> = {}) => ({ type, payload })

const document = (version: number, content: string): ScriptDocument => ({
  id: 'doc_1', accountId: 'acct', scriptId: 'script_1', docType: 'episode_screenplay', title: 'Episode 1',
  content, version, actorType: 'human', changeKind: 'manual', createdAt: '2026-10-30T00:00:00.000Z', updatedAt: '2026-10-30T00:00:00.000Z',
})

/** Records which keys an invalidation touched, without running any query. */
const recordingClient = () => {
  const client = new QueryClient()
  const touched: string[] = []
  const original = client.invalidateQueries.bind(client)
  client.invalidateQueries = ((filters?: Parameters<QueryClient['invalidateQueries']>[0]) => {
    touched.push(JSON.stringify(filters?.queryKey))
    return original(filters)
  }) as QueryClient['invalidateQueries']
  return { client, touched }
}

describe('scriptRefreshTargets', () => {
  test('progress ticks refresh nothing', () => {
    expect(scriptRefreshTargets(event('stream.progress', { phase: 'model_progress' }))).toEqual([])
    expect(scriptRefreshTargets(event('step.delta', { phase: 'model_progress' }))).toEqual([])
    expect(scriptRefreshTargets(event('step.delta', { phase: 'target_started' }))).toEqual([])
    expect(scriptRefreshTargets(event('step.delta', { phase: 'cast_started' }))).toEqual([])
    expect(scriptRefreshTargets(event('step.delta', { phase: 'reply_started' }))).toEqual([])
  })

  test('in-step events name a small target set', () => {
    expect(scriptRefreshTargets(event('step.delta', { phase: 'generating' }))).toEqual(['steps'])
    expect(scriptRefreshTargets(event('step.delta', { phase: 'target_completed', documentId: 'doc_1' }))).toEqual(['steps', 'documents', 'outputs'])
    expect(scriptRefreshTargets(event('step.delta', { phase: 'reply_completed' }))).toEqual(['messages'])
    expect(scriptRefreshTargets(event('step.validated'))).toEqual(['steps', 'checks'])
    expect(scriptRefreshTargets(event('step.started'))).toEqual(['overview', 'steps'])
  })

  test('state transitions re-read the whole script as before', () => {
    for (const type of ['step.proposed', 'step.blocked', 'step.interrupted', 'stage.gate_required', 'stage.needs_rebase', 'stage.done',
      'document.adopted', 'checkpoint.baseline', 'checkpoint.committed', 'checkpoint.rolled_back', 'stage.operation_completed'] as const) {
      expect(scriptRefreshTargets(event(type))).toEqual(['script', 'proposals'])
    }
    expect(SCRIPT_RECONNECT_TARGETS).toEqual(['script', 'proposals'])
  })
})

describe('refreshScriptTargets', () => {
  test('in-step events never refresh the whole script or the feature', async () => {
    const { client, touched } = recordingClient()
    const inStep = [event('step.delta', { phase: 'generating' }), event('step.delta', { phase: 'target_completed' }),
      event('step.delta', { phase: 'reply_completed' }), event('step.started'), event('step.validated')]
    await refreshScriptTargets(client, 'script_1', inStep.flatMap(scriptRefreshTargets))
    expect(touched).not.toContain(JSON.stringify(screenwritingKeys.script('script_1')))
    expect(touched).not.toContain(JSON.stringify(screenwritingKeys.all))
    // Each target is invalidated once however many events named it.
    expect(new Set(touched).size).toBe(touched.length)
  })

  test('cached bodies survive every refresh, including a full script refresh', async () => {
    const client = new QueryClient()
    client.setQueryData(screenwritingKeys.documents('script_1'), { items: [summarizeScriptDocument(document(2, 'body'))] })
    client.setQueryData(screenwritingKeys.documentBody('doc_1', 2), { item: document(2, 'body') })
    client.setQueryData(screenwritingKeys.proposals('doc_1', 'proposal_1'), { item: {} })
    await refreshScriptTargets(client, 'script_1', SCRIPT_RECONNECT_TARGETS)
    expect(client.getQueryState(screenwritingKeys.documentBody('doc_1', 2))?.isInvalidated).toBe(false)
    expect(client.getQueryState(screenwritingKeys.documents('script_1'))?.isInvalidated).toBe(true)
    expect(client.getQueryState(screenwritingKeys.proposals('doc_1', 'proposal_1'))?.isInvalidated).toBe(true)
    await refreshScreenwritingExceptBodies(client)
    expect(client.getQueryState(screenwritingKeys.documentBody('doc_1', 2))?.isInvalidated).toBe(false)
  })
})

describe('writeBackScriptDocument', () => {
  test('a save patches list and overview summaries and seeds the new body without a refetch', () => {
    const client = new QueryClient()
    const before = summarizeScriptDocument(document(1, ''))
    client.setQueryData(screenwritingKeys.documents('script_1'), { items: [before] })
    client.setQueryData(screenwritingKeys.overview('script_1'), { item: { documents: [before] } as unknown as ScriptOverview })
    writeBackScriptDocument(client, document(2, '第一场 内景 夜'))
    const listed = client.getQueryData<{ items: Array<{ version: number; hasContent: boolean; excerpt: string }> }>(screenwritingKeys.documents('script_1'))!.items[0]!
    expect({ version: listed.version, hasContent: listed.hasContent, excerpt: listed.excerpt }).toEqual({ version: 2, hasContent: true, excerpt: '第一场 内景 夜' })
    expect(client.getQueryData<{ item: ScriptOverview }>(screenwritingKeys.overview('script_1'))!.item.documents[0]!.version).toBe(2)
    expect(client.getQueryData<{ item: ScriptDocument }>(screenwritingKeys.documentBody('doc_1', 2))!.item.content).toBe('第一场 内景 夜')
  })

  test('an older response never overwrites a newer summary', () => {
    const client = new QueryClient()
    client.setQueryData(screenwritingKeys.documents('script_1'), { items: [summarizeScriptDocument(document(5, 'new'))] })
    writeBackScriptDocument(client, document(4, 'old'))
    expect(client.getQueryData<{ items: Array<{ version: number }> }>(screenwritingKeys.documents('script_1'))!.items[0]!.version).toBe(5)
  })

  test('summaries mark whitespace-only bodies empty and cap the excerpt', () => {
    expect(summarizeScriptDocument(document(1, ' \n\t ')).hasContent).toBe(false)
    expect(summarizeScriptDocument(document(1, 'x'.repeat(1000))).excerpt.length).toBe(160)
    expect('content' in summarizeScriptDocument(document(1, 'x'))).toBe(false)
  })
})

describe('relaxWhileRealtime', () => {
  test('stretches the healthy cadence only while the socket is open', () => {
    expect(relaxWhileRealtime(1500, true, false)).toBe(SCRIPT_REALTIME_FALLBACK_MS)
    expect(relaxWhileRealtime(1500, false, false)).toBe(1500)
    expect(relaxWhileRealtime(false, true, false)).toBe(false)
    // Error backoff keeps its own schedule.
    expect(relaxWhileRealtime(3000, true, true)).toBe(3000)
  })
})
