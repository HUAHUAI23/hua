import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { StoryDocument, StoryDocumentListResponse, StoryDocumentType } from '@mina/contracts/modules/series/story-document'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import {
  createStoryDocument,
  finalizeStoryDocument,
  getStoryDocument,
  listStoryDocuments,
  saveStoryDocument,
} from '../api/story-documents.client'
import { studioKeys } from '../api/studio-keys'

/**
 * The current document in one slot. Chain runs land new versions
 * server-side, so the panel refetches on the thread's document event
 * rather than owning the content.
 */
export const useStoryDocument = (
  scope: AssetScope | undefined,
  docType: StoryDocumentType,
  episodeId?: string,
) => {
  const queryClient = useQueryClient()
  const queryKey = studioKeys.documents(
    scope ?? { id: 'none', type: 'project' },
    docType,
    episodeId,
  )
  const query = useQuery({
    enabled: Boolean(scope),
    queryFn: ({ signal }) => listStoryDocuments(scope as AssetScope, {
      docType,
      ...(episodeId ? { episodeId } : {}),
    }, signal),
    queryKey,
    select: (response) => response.items[0],
  })

  // Autosave returns the saved document: write it into the slot instead of re-downloading it.
  const save = useMutation({
    mutationFn: ({ content, expectedVersion }: { content: string; expectedVersion: number }) =>
      saveStoryDocument(query.data?.id ?? '', { content, expectedVersion }),
    onSuccess: (response) => {
      queryClient.setQueryData<StoryDocumentListResponse>(queryKey, current => current
        ? { ...current, items: current.items.map(item => item.id === response.item.id && item.version <= response.item.version ? response.item : item) }
        : current)
    },
  })

  const create = useMutation({
    mutationFn: (input: { content: string; title: string }) => createStoryDocument({
      content: input.content,
      docType,
      ...(episodeId ? { episodeId } : {}),
      format: docType === 'storyboard' ? 'storyboard' : 'screenplay',
      scope: scope as AssetScope,
      title: input.title,
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  })

  const finalize = useMutation({
    mutationFn: () => {
      const documentId = query.data?.id
      if (!documentId) {
        throw new Error('The document is not ready to finalize.')
      }
      return finalizeStoryDocument(documentId)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  })

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey })
  }, [queryClient, queryKey])

  return {
    create,
    document: query.data,
    finalize,
    isLoading: query.isLoading,
    refresh,
    save,
  }
}

/**
 * The body of a listed story document at its listed version. Batch lists carry
 * summaries; a version's body never changes, so it is read once and reused.
 */
export const useStoryDocumentBody = (document: { id: string; version: number } | undefined) => useQuery({
  enabled: Boolean(document),
  queryKey: studioKeys.body(document?.id ?? 'none', document?.version ?? 0),
  queryFn: async ({ signal }): Promise<StoryDocument> => (await getStoryDocument(document!.id, signal)).item,
  staleTime: Infinity,
  placeholderData: previous => previous?.id === document?.id ? previous : undefined,
})
