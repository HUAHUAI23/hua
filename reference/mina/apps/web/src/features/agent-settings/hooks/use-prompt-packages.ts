import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import {
  PromptPackageExportSchema,
  type AgentPromptPackage,
  type CreatePromptPackageRequest,
  type ImportPromptPackageRequest,
  type PromptPackageExport,
  type PromptPackageModuleListResponse,
  type UpdatePromptPackageRequest,
} from '@mina/contracts/modules/agent/prompt-package'
import type { ReplacePromptModulesRequest } from '@mina/contracts/modules/agent/prompt-module'
import type { MinaLocale } from '@mina/i18n'

import {
  activatePromptPackage,
  deactivatePromptPackage,
  createPromptPackage,
  deletePromptPackage,
  exportPromptPackage,
  getAgentChains,
  getPromptPackageModules,
  getPromptPackagePreview,
  getPromptPackages,
  importPromptPackage,
  replacePromptPackageModules,
  updatePromptPackage,
} from '../api/agent-settings.client'

export const promptPackageKeys = {
  all: ['agent-settings', 'prompt-packages'] as const,
  chains: () => [...promptPackageKeys.all, 'chains'] as const,
  list: () => [...promptPackageKeys.all, 'list'] as const,
  modules: (packageId: string, chainKey: ChainKey, locale: MinaLocale) =>
    [...promptPackageKeys.all, 'modules', packageId, chainKey, locale] as const,
  preview: (packageId: string, chainKey: ChainKey, locale: MinaLocale) =>
    [...promptPackageKeys.all, 'preview', packageId, chainKey, locale] as const,
}

const packageFileName = (name: string): string =>
  `${name.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/gi, '-').replace(/^-|-$/g, '') || 'prompt-package'}.json`

const downloadJson = (data: PromptPackageExport): void => {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = packageFileName(data.package.name)
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function usePromptPackages() {
  const queryClient = useQueryClient()
  const packagesQuery = useQuery({
    queryFn: async () => (await getPromptPackages()).items,
    queryKey: promptPackageKeys.list(),
  })

  const invalidateList = async () => {
    await queryClient.invalidateQueries({ queryKey: promptPackageKeys.list() })
  }

  const activate = async (packageId: string): Promise<void> => {
    await activatePromptPackage(packageId)
    await invalidateList()
  }

  const deactivate = async (packageId: string): Promise<void> => {
    await deactivatePromptPackage(packageId)
    await invalidateList()
  }

  const create = async (input: CreatePromptPackageRequest): Promise<AgentPromptPackage> => {
    const response = await createPromptPackage(input)
    await invalidateList()
    return response.item
  }

  const remove = async (packageId: string): Promise<void> => {
    await deletePromptPackage(packageId)
    await invalidateList()
  }

  const update = async (packageId: string, input: UpdatePromptPackageRequest): Promise<AgentPromptPackage> => {
    const response = await updatePromptPackage(packageId, input)
    await invalidateList()
    return response.item
  }

  const exportFile = async (packageId: string): Promise<void> => {
    const response = await exportPromptPackage(packageId)
    downloadJson(response.data)
  }

  const importFile = async (file: File, activate = false): Promise<AgentPromptPackage> => {
    const parsed = PromptPackageExportSchema.parse(JSON.parse(await file.text()))
    const input: ImportPromptPackageRequest = { activate, data: parsed }
    const response = await importPromptPackage(input)
    await invalidateList()
    return response.item
  }

  return {
    activate,
    deactivate,
    create,
    exportFile,
    importFile,
    packages: packagesQuery.data ?? [],
    packagesQuery,
    remove,
    update,
  }
}

export function usePromptPackageChains() {
  return useQuery({
    queryFn: async () => (await getAgentChains()).items,
    queryKey: promptPackageKeys.chains(),
    staleTime: 10 * 60_000,
  })
}

export function usePromptPackageModules(packageId: string, chainKey: ChainKey | undefined, locale: MinaLocale) {
  return useQuery({
    enabled: Boolean(chainKey),
    queryFn: async () => (await getPromptPackageModules(packageId, chainKey as ChainKey)).items,
    queryKey: chainKey ? promptPackageKeys.modules(packageId, chainKey, locale) : promptPackageKeys.all,
  })
}

export function usePromptPackagePreview(packageId: string, chainKey: ChainKey | undefined, locale: MinaLocale) {
  return useQuery({
    enabled: Boolean(chainKey),
    queryFn: async () => (await getPromptPackagePreview(packageId, chainKey as ChainKey)).prompt,
    queryKey: chainKey ? promptPackageKeys.preview(packageId, chainKey, locale) : promptPackageKeys.all,
  })
}

export async function savePromptPackageModules(input: {
  chainKey: ChainKey
  items: ReplacePromptModulesRequest['items']
  packageId: string
}): Promise<PromptPackageModuleListResponse> {
  return replacePromptPackageModules(input.packageId, input.chainKey, { items: input.items })
}
