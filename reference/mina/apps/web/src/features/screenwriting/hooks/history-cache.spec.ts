import { describe, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { resetScriptHistoryCache } from './history-cache'
import { screenwritingKeys } from '../api/keys'

describe('history availability changes', () => {
  test('reset clears summaries and details, ignores late old responses and preserves current manuscripts and other scripts', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const detail = [...screenwritingKeys.script('one'), 'checkpoint', 'expired']
    const history = [...screenwritingKeys.script('one'), 'confirmation-history', {}]
    const stages = screenwritingKeys.checkpoints('one', 1)
    const manuscript = screenwritingKeys.documents('one'), other = [...screenwritingKeys.script('two'), 'checkpoint', 'kept']
    for (const key of [detail, history, stages, other]) client.setQueryData(key, { saved: true })
    client.setQueryData(manuscript, { items: [{ id: 'document-one', scriptId: 'one', content: 'Current text' }] })
    const proposal = screenwritingKeys.proposals('document-one', 'old'), version = screenwritingKeys.documentVersion('document-one', 1)
    const currentDocument = screenwritingKeys.document('document-one'), otherProposal = screenwritingKeys.proposals('document-two', 'kept')
    for (const key of [proposal, version, otherProposal]) client.setQueryData(key, { saved: true })
    client.setQueryData(currentDocument, { item: { id: 'document-one', scriptId: 'one', content: 'Current text' } })
    let finish!: (value: { stalePayload: string }) => void
    const pending = client.fetchQuery({ queryKey: detail, queryFn: () => new Promise<{ stalePayload: string }>(resolve => { finish = resolve }) }).catch(() => undefined)
    await resetScriptHistoryCache(client, 'one')
    expect(client.getQueryData(detail)).toBeUndefined()
    expect(client.getQueryData(history)).toBeUndefined()
    expect(client.getQueryData(stages)).toBeUndefined()
    expect(client.getQueryData(manuscript)).toEqual({ items: [{ id: 'document-one', scriptId: 'one', content: 'Current text' }] })
    expect(client.getQueryData(currentDocument)).toEqual({ item: { id: 'document-one', scriptId: 'one', content: 'Current text' } })
    expect(client.getQueryData(proposal)).toBeUndefined()
    expect(client.getQueryData(version)).toBeUndefined()
    expect(client.getQueryData(otherProposal)).toEqual({ saved: true })
    expect(client.getQueryData(other)).toEqual({ saved: true })
    finish({ stalePayload: 'must not reappear' }); await pending
    expect(client.getQueryData(detail)).toBeUndefined()
    client.clear()
  })
})
