import { useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreateStudioOperation } from '@mina/contracts/modules/series/studio'
import { createStudioOperation, getStudioOverview, updateStudioOperation, cancelStudioRun } from '../api/studio-workbench.client'
import { chatKeys } from '../../workflow-canvas/agent-chat/api/chat-keys'
import { studioKeys } from '../api/studio-keys'

/** Operation state survives conversations, page reloads and missed socket events. */
export function useStudioOverview(projectId: string) {
  const client = useQueryClient()
  // Overview rows are small; the idle poll also notices operations started elsewhere.
  const query = useQuery({ queryKey: studioKeys.overview(projectId), queryFn: ({ signal }) => getStudioOverview(projectId, signal),
    refetchInterval: query => query.state.data?.batches.some(batch => batch.run && ['queued', 'running', 'retry_wait'].includes(batch.run.status))
      || query.state.data?.operations.some(op => op.state === 'queued' || op.state === 'running') ? 2_000 : 10_000,
    refetchOnWindowFocus: true,
  })
  const stamp = query.data ? JSON.stringify([projectId, query.data.episodeCount, query.data.batches.map(batch => [batch.id, batch.contentVersion, batch.analysisVersion, batch.status, batch.createdEpisodeCount, batch.run?.id, batch.run?.status]), query.data.operations.map(op => [op.id, op.state, op.items.map(item => [item.state, item.messageId])])]) : undefined
  const previous = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!stamp || stamp === previous.current) return
    previous.current = stamp
    void client.invalidateQueries({ queryKey: studioKeys.scriptBatches(projectId) })
    void client.invalidateQueries({ queryKey: studioKeys.episodes(projectId) })
    const threadIds = new Set([...(query.data?.operations.map(op => op.threadId) ?? []), ...(query.data?.batches.flatMap(batch => batch.run ? [batch.run.threadId] : []) ?? [])])
    for (const threadId of threadIds) void client.invalidateQueries({ queryKey: chatKeys.messages(threadId) })
  }, [client, projectId, stamp])
  const refresh = () => client.invalidateQueries({ queryKey: studioKeys.overview(projectId) })
  const create = useMutation({ mutationFn: (input: CreateStudioOperation) => createStudioOperation(projectId, input), onSuccess: refresh })
  const update = useMutation({ mutationFn: (input: { id: string; action: 'pause' | 'resume' | 'retry' | 'cancel' }) => updateStudioOperation(projectId, input.id, input.action), onSuccess: refresh })
  const cancel = useMutation({ mutationFn: (input: { threadId: string; messageId: string }) => cancelStudioRun(input.threadId, input.messageId), onSuccess: refresh })
  return { ...query, create, update, cancel, refresh }
}
