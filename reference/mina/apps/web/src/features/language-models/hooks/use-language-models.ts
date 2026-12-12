import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreateLanguageModel, UpdateLanguageModel, LanguageModelPreferencesQuery, UpdateLanguageModelPreferences } from '@mina/contracts/modules/language-models'

import {
  createLanguageModel,
  deleteLanguageModel,
  getAdminLanguageModels,
  getLanguageModels,
  getPlatformLanguageModels,
  reorderLanguageModels,
  updateLanguageModel,
  getModelPreferences,
  updateModelPreferences,
} from '../api/language-models.client'

export const languageModelKeys = {
  all: ['language-models'] as const,
  enabled: () => [...languageModelKeys.all, 'enabled'] as const,
  admin: () => [...languageModelKeys.all, 'admin'] as const,
  platform: () => [...languageModelKeys.all, 'platform'] as const,
  preferences: (scope: LanguageModelPreferencesQuery = {}) => [...languageModelKeys.all, 'preferences', scope] as const,
}

export const useModelPreferences = (scope: LanguageModelPreferencesQuery = {}) => useQuery({
  queryKey: languageModelKeys.preferences(scope), queryFn: () => getModelPreferences(scope), staleTime: 30_000,
})

export const useSaveModelPreferences = () => {
  const client = useQueryClient()
  return useMutation({ mutationFn: (input: UpdateLanguageModelPreferences) => updateModelPreferences(input),
    onSuccess: () => client.invalidateQueries({ queryKey: [...languageModelKeys.all, 'preferences'] }),
  })
}

/** The platform's models a conversation may switch to, with their credit prices. */
export const usePlatformLanguageModels = (enabled = true) => useQuery({
  enabled,
  queryFn: getPlatformLanguageModels,
  queryKey: languageModelKeys.platform(),
  staleTime: 60_000,
})

/** The catalogue people pick from; a picker without it still lists what it was given. */
export const useLanguageModels = () => useQuery({
  queryFn: getLanguageModels,
  queryKey: languageModelKeys.enabled(),
  staleTime: 60_000,
})

export const useAdminLanguageModels = () => useQuery({ queryFn: getAdminLanguageModels, queryKey: languageModelKeys.admin() })

export const useLanguageModelMutations = () => {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: languageModelKeys.all })
  return {
    create: useMutation({ mutationFn: (input: CreateLanguageModel) => createLanguageModel(input), onSuccess: refresh }),
    update: useMutation({ mutationFn: ({ id, input }: { id: string; input: UpdateLanguageModel }) => updateLanguageModel(id, input), onSuccess: refresh }),
    remove: useMutation({ mutationFn: (id: string) => deleteLanguageModel(id), onSuccess: refresh }),
    reorder: useMutation({ mutationFn: (ids: string[]) => reorderLanguageModels(ids), onSuccess: refresh }),
  }
}
