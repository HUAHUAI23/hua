import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useAuth } from '../../../auth/components/auth-provider'
import { ApiClientError } from '../../../../lib/http'
import { knowledgeKeys } from '../api/knowledge-keys'

export function useKnowledgeQuery<T>(key: readonly unknown[], query: (signal: AbortSignal) => Promise<T>, enabled = true, keepPrevious = false, pollMs: number | false = false) {
  const { user, session } = useAuth()
  return useQuery<T>({ queryKey: [...knowledgeKeys.scope(user?.id ?? '', session?.id ?? ''), ...key], queryFn: ({ signal }) => query(signal),
    enabled: user?.role === 'admin' && enabled, gcTime: 0, refetchInterval: pollMs,
    ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
    retry: (count, error) => !(error instanceof ApiClientError && [401, 403, 404, 409, 422].includes(error.status)) && count < 2,
  })
}
export function useKnowledgeMutation<TInput, TOutput>(fn: (input: TInput) => Promise<TOutput>, resource?: string) {
  const cache = useQueryClient(), { user, session } = useAuth()
  const key = resource ? [...knowledgeKeys.scope(user?.id ?? '', session?.id ?? ''), resource] : knowledgeKeys.all
  return useMutation({ mutationFn: fn, gcTime: 0, onSuccess: async () => { await cache.invalidateQueries({ queryKey: key }) } })
}
export function useKnowledgeRefresh() {
  const cache = useQueryClient(), { user, session } = useAuth()
  return useCallback((resources: string[]) => Promise.all(resources.map(resource => cache.invalidateQueries({ queryKey: [...knowledgeKeys.scope(user?.id ?? '', session?.id ?? ''), resource] }))), [cache, user?.id, session?.id])
}
