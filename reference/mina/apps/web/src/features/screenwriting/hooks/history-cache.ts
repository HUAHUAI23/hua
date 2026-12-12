import type { QueryClient } from '@tanstack/react-query'
import { ApiClientError } from '../../../lib/http'
import { screenwritingKeys } from '../api/keys'

export const isExpiredCheckpoint = (error: unknown) => error instanceof ApiClientError && error.code === 'SCRIPT_CHECKPOINT_EXPIRED'
export const isExpiredProposal = (error: unknown) => error instanceof ApiClientError && error.code === 'SCRIPT_PROPOSAL_EXPIRED'

/** Reset clears old data and cancels in-flight responses; invalidation alone
 * keeps the previous snapshot visible until the replacement request settles. */
export const resetScriptHistoryCache = (client: QueryClient, scriptId: string) => {
  const documentIds = new Set((client.getQueryData<{ items: Array<{ id: string }> }>(screenwritingKeys.documents(scriptId))?.items ?? []).map(item => item.id))
  for (const query of client.getQueryCache().findAll({ queryKey: ['screenwriting', 'document'] })) {
    const data = query.state.data as { item?: { id?: string; scriptId?: string } } | undefined
    if (query.queryKey.length === 3 && data?.item?.scriptId === scriptId && data.item.id) documentIds.add(data.item.id)
  }
  return Promise.all([
    client.resetQueries({ queryKey: screenwritingKeys.script(scriptId),
      predicate: query => ['checkpoint', 'checkpoints', 'confirmation-history'].includes(String(query.queryKey[3])) }),
    client.resetQueries({ queryKey: ['screenwriting', 'document'], predicate: query => documentIds.has(String(query.queryKey[2]))
      && ['history', 'draft-history', 'proposal', 'version'].includes(String(query.queryKey[3])) }),
  ])
}
