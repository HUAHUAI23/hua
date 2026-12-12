import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreateScriptBatchRequest } from '@mina/contracts/modules/series/script-batch'

import { clearScriptBatches, createScriptBatch, listScriptBatches } from '../api/script-batches.client'
import { refreshStudioExceptBodies, studioKeys } from '../api/studio-keys'
import { saveStoryDocument } from '../api/story-documents.client'

export const useScriptBatches = (projectId: string) => {
  const queryClient = useQueryClient()
  const queryKey = studioKeys.scriptBatches(projectId)
  const query = useQuery({
    queryFn: ({ signal }) => listScriptBatches(projectId, signal),
    queryKey,
    select: (response) => response.items,
  })
  const invalidate = () => refreshStudioExceptBodies(queryClient)

  const create = useMutation({
    mutationFn: (input: CreateScriptBatchRequest) => createScriptBatch(projectId, input),
    onSuccess: invalidate,
  })
  const clear = useMutation({
    mutationFn: () => clearScriptBatches(projectId),
    onSuccess: invalidate,
  })
  const save = useMutation({
    mutationFn: (input: { content: string; documentId: string; expectedVersion: number }) =>
      saveStoryDocument(input.documentId, {
        content: input.content,
        expectedVersion: input.expectedVersion,
      }),
    onSuccess: invalidate,
  })

  // Held steady across renders: a fresh `[]` each time would re-run
  // every effect that watches the batch list.
  const data = useMemo(() => query.data ?? [], [query.data])

  return { clear, create, data, isLoading: query.isLoading, refresh: invalidate, save }
}
