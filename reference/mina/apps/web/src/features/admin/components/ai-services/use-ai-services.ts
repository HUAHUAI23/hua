import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SystemSettingsOverview } from '@mina/contracts/modules/admin'
import { generationProfileKeys } from '../../../agent-settings/api/generation-profile-keys'
import { useAuth } from '../../../auth/components/auth-provider'
import { getSystemSettings } from '../../api/system-settings.client'
import { systemModelsQueryKey } from '../system-model-picker'

export const aiServicesQueryKey = ['admin', 'system-settings'] as const

export const useAiServices = () => {
  const { user } = useAuth()
  return useQuery({ queryKey: aiServicesQueryKey, queryFn: getSystemSettings, enabled: user?.role === 'admin', refetchOnWindowFocus: false })
}

/**
 * Every channel, split and setting change answers with the whole overview: the page takes it as
 * is, and whatever reads model availability elsewhere is told to look again. A change may hand back
 * more than the overview, alongside it.
 */
export const useAiServicesMutation = <Input, Result extends SystemSettingsOverview | { overview: SystemSettingsOverview } = SystemSettingsOverview>(
  mutationFn: (input: Input) => Promise<Result>,
) => {
  const queryClient = useQueryClient()
  return useMutation({
    gcTime: 0,
    mutationFn,
    onSuccess: async result => {
      queryClient.setQueryData(aiServicesQueryKey, 'overview' in result ? result.overview : result)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['workflow-canvas', 'task-model-catalog'] }),
        queryClient.invalidateQueries({ queryKey: generationProfileKeys.all }),
        queryClient.invalidateQueries({ queryKey: systemModelsQueryKey }),
        queryClient.invalidateQueries({ queryKey: ['language-models'] }),
      ])
    },
  })
}
