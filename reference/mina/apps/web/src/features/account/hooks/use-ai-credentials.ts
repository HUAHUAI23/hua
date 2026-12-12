import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type {
  AiCapability,
  AiCapabilitySelection,
  AiCredential,
  CreateAiCredential,
  CreateAiCredentialBundleInput,
  UpdateAiCredentialBundle,
  RetireAiCredential,
  RevokeAiCredential,
  UpdateAiCredential,
} from '@mina/contracts/modules/ai-credentials'
import type { AiCredentialOverviewResponse, UpdatePlatformAiSettings } from '@mina/contracts/modules/ai-credentials/platform'

import { accountKeys } from '../api/account-keys'
import {
  createAiCredential,
  createAiCredentialBundle,
  deleteAiCredential,
  updateAiCredentialBundle,
  getAiCredentialOverview,
  getPlatformAiReadiness,
  getPublicAiPlatformSettings,
  restoreAiCredential,
  retireAiCredential,
  revokeAiCredential,
  updateAiCapabilitySetting,
  updateAiCredential,
  updatePlatformAiSettings,
  verifyAiCredential,
} from '../api/ai-credentials.client'
import { generationProfileKeys } from '../../agent-settings/api/generation-profile-keys'

export const useAiCredentialOverview = () => useQuery({
  queryFn: getAiCredentialOverview,
  queryKey: accountKeys.aiCredentials(),
})

export const usePublicAiPlatformSettings = () => useQuery({
  queryFn: getPublicAiPlatformSettings,
  queryKey: accountKeys.aiPlatform(),
  staleTime: 30_000,
})

export const usePlatformAiReadiness = (enabled = true) => useQuery({
  enabled,
  queryFn: getPlatformAiReadiness,
  queryKey: accountKeys.aiPlatformReadiness(),
})

/** Everything that reads which AI an account uses, after that changes. */
const invalidateAiSources = (queryClient: QueryClient) => Promise.all([
  queryClient.invalidateQueries({ queryKey: accountKeys.aiCredentials() }),
  queryClient.invalidateQueries({ queryKey: ['workflow-canvas', 'task-model-catalog'] }),
  queryClient.invalidateQueries({ queryKey: generationProfileKeys.all }),
  queryClient.invalidateQueries({ queryKey: ['language-models'] }),
  queryClient.invalidateQueries({ queryKey: ['tasks', 'costEstimate'] }),
  queryClient.invalidateQueries({ queryKey: accountKeys.billing() }),
])

/**
 * Moves capabilities that run on the account's own keys to the platform's AI: the one named,
 * or every one of them. Reads the current revisions first, so it never races the settings page.
 */
export const useSwitchToPlatformAi = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (capability?: AiCapability) => {
      const overview = await queryClient.fetchQuery({ queryKey: accountKeys.aiCredentials(), queryFn: getAiCredentialOverview, staleTime: 0 })
      for (const setting of overview.settings) {
        if (setting.source !== 'user' || (capability && setting.capability !== capability)) continue
        await updateAiCapabilitySetting(setting.capability, { source: 'system' }, setting.revision)
      }
    },
    onSettled: () => invalidateAiSources(queryClient),
  })
}

export const useAiCredentialMutations = () => {
  const queryClient = useQueryClient()
  const updateCredentialInCache = (updated: AiCredential) => {
    queryClient.setQueryData<AiCredentialOverviewResponse>(accountKeys.aiCredentials(), current => current
      ? { ...current, items: current.items.map(item => item.id === updated.id ? updated : item) }
      : current)
  }
  const invalidate = async () => {
    await invalidateAiSources(queryClient)
  }
  return {
    delete: useMutation({
      mutationFn: deleteAiCredential,
      onSuccess: async (_response, credentialId) => {
        queryClient.setQueryData<AiCredentialOverviewResponse>(accountKeys.aiCredentials(), current => current
          ? { ...current, items: current.items.filter(item => item.id !== credentialId) }
          : current)
        await invalidate()
      },
      onError: invalidate,
    }),
    create: useMutation({
      gcTime: 0,
      mutationFn: (input: CreateAiCredential) => createAiCredential(input),
      onSuccess: invalidate,
    }),
    retire: useMutation({
      mutationFn: ({ credentialId, input }: { credentialId: string; input?: RetireAiCredential }) =>
        retireAiCredential(credentialId, input),
      onError: invalidate,
      onSuccess: async updated => { updateCredentialInCache(updated); await invalidate() },
    }),
    restore: useMutation({ mutationFn: restoreAiCredential, onError: invalidate, onSuccess: async updated => { updateCredentialInCache(updated); await invalidate() } }),
    revoke: useMutation({
      mutationFn: ({ credentialId, input }: { credentialId: string; input?: RevokeAiCredential }) =>
        revokeAiCredential(credentialId, input),
      onError: invalidate,
      onSuccess: async updated => { updateCredentialInCache(updated); await invalidate() },
    }),
    select: useMutation({
      mutationFn: (input: {
        capability: AiCapability
        expectedRevision: number
        selection: AiCapabilitySelection & { weights?: Record<string, number> }
      }) => updateAiCapabilitySetting(input.capability, input.selection, input.expectedRevision),
      onError: invalidate,
      onSuccess: invalidate,
    }),
    update: useMutation({
      gcTime: 0,
      mutationFn: ({ credentialId, input }: { credentialId: string; input: UpdateAiCredential }) =>
        updateAiCredential(credentialId, input),
      onError: invalidate,
      onSuccess: invalidate,
    }),
    verify: useMutation({ mutationFn: verifyAiCredential, onSuccess: invalidate }),
    createBundle: useMutation({ gcTime: 0, mutationFn: (input: CreateAiCredentialBundleInput) => createAiCredentialBundle(input), onSuccess: invalidate }),
    updateBundle: useMutation({
      gcTime: 0,
      mutationFn: ({ bundleId, input }: { bundleId: string; input: UpdateAiCredentialBundle }) => updateAiCredentialBundle(bundleId, input),
      onError: invalidate,
      onSuccess: invalidate,
    }),
    /** Every connection of a bundle in turn; the first failure stops and is reported. */
    eachOf: async (ids: readonly string[], action: (id: string) => Promise<unknown>) => {
      try { for (const id of ids) await action(id) } finally { await invalidate() }
    },
  }
}

export const useUpdatePlatformAiSettings = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: UpdatePlatformAiSettings) => updatePlatformAiSettings(input),
    onError: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountKeys.aiPlatform() }),
        queryClient.invalidateQueries({ queryKey: accountKeys.aiPlatformReadiness() }),
      ])
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountKeys.aiPlatform() }),
        queryClient.invalidateQueries({ queryKey: accountKeys.aiPlatformReadiness() }),
        queryClient.invalidateQueries({ queryKey: ['workflow-canvas', 'task-model-catalog'] }),
        queryClient.invalidateQueries({ queryKey: generationProfileKeys.all }),
        queryClient.invalidateQueries({ queryKey: ['language-models'] }),
        queryClient.invalidateQueries({ queryKey: ['tasks', 'costEstimate'] }),
        queryClient.invalidateQueries({ queryKey: accountKeys.billing() }),
      ])
    },
  })
}
