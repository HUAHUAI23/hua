import { describe, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import type { ChatMessage } from '@mina/contracts/modules/chat'

import { studioKeys } from '../api/studio-keys'
import { activeMessageIds, knownMessageIds, refreshStudioAfterTurn, settledSince } from './use-document-events'
import { studioDocumentRefreshKeys } from './use-studio-thread'

const message = (id: string, status: ChatMessage['status'], role: ChatMessage['role'] = 'assistant') => ({ id, status, role }) as ChatMessage
const cache = (...items: ChatMessage[]) => ({ items }) as Parameters<typeof activeMessageIds>[0]

describe('thread settle detection', () => {
  test('streamed chunks of a running message are not a settle', () => {
    const before = activeMessageIds(cache(message('m1', 'sent'), message('m2', 'streaming')))
    const during = activeMessageIds(cache(message('m1', 'sent'), message('m2', 'streaming')))
    expect(settledSince(before, during)).toBe(false)
  })

  test('a message leaving streaming or retrying settles the turn', () => {
    const before = activeMessageIds(cache(message('m2', 'streaming')))
    expect(settledSince(before, activeMessageIds(cache(message('m2', 'sent'))))).toBe(true)
    expect(settledSince(activeMessageIds(cache(message('m3', 'retrying'))), activeMessageIds(cache(message('m3', 'failed'))))).toBe(true)
  })

  test('a new message starting is not a settle', () => {
    expect(settledSince(new Set(), activeMessageIds(cache(message('m4', 'streaming'))))).toBe(false)
  })

  test('an assistant reply that arrives already settled is a settle; history and user sends are not', () => {
    const before = cache(message('a1', 'sent'))
    const states = (data: ReturnType<typeof cache>) => [activeMessageIds(data), knownMessageIds(data)] as const
    const [active0, known0] = states(before)
    const [active1, known1] = states(cache(message('a1', 'sent'), message('a2', 'sent')))
    expect(settledSince(active0, active1, known0, known1)).toBe(true)
    const [active2, known2] = states(cache(message('a1', 'sent'), message('u1', 'sent', 'user')))
    expect(settledSince(active0, active2, known0, known2)).toBe(false)
    const [activeEmpty, knownEmpty] = states(cache())
    expect(settledSince(activeEmpty, active1, knownEmpty, known1)).toBe(false)
  })

  test('a settled turn refreshes the studio as before, except immutable bodies', async () => {
    const client = new QueryClient()
    const touched: string[] = []
    const original = client.invalidateQueries.bind(client)
    client.invalidateQueries = ((filters?: Parameters<QueryClient['invalidateQueries']>[0]) => {
      touched.push(JSON.stringify(filters?.queryKey))
      return original(filters)
    }) as QueryClient['invalidateQueries']
    client.setQueryData(studioKeys.overview('project_1'), { item: {} })
    client.setQueryData(studioKeys.body('doc_1', 3), { id: 'doc_1' })
    await refreshStudioAfterTurn(client, 'project_1')
    expect(touched).toContain(JSON.stringify(studioKeys.all))
    expect(client.getQueryState(studioKeys.overview('project_1'))?.isInvalidated).toBe(true)
    expect(client.getQueryState(studioKeys.body('doc_1', 3))?.isInvalidated).toBe(false)
  })
})

describe('studioDocumentRefreshKeys', () => {
  test('a batch document refreshes batch rows, the master projection and the rail; an episode script refreshes the rail', () => {
    const batch = studioDocumentRefreshKeys('project_1', { docType: 'script_batch', documentId: 'doc_b' }).map(key => JSON.stringify(key))
    expect(batch).toContain(JSON.stringify(studioKeys.scriptBatches('project_1')))
    expect(batch).toContain(JSON.stringify(studioKeys.episodes('project_1')))
    const episode = studioDocumentRefreshKeys('project_1', { docType: 'episode_script', documentId: 'doc_e', episodeId: 'ep_1' }).map(key => JSON.stringify(key))
    expect(episode).toContain(JSON.stringify(studioKeys.episodes('project_1')))
    expect(episode).not.toContain(JSON.stringify(studioKeys.scriptBatches('project_1')))
    expect([...batch, ...episode]).not.toContain(JSON.stringify(studioKeys.all))
  })
})
