import type { ChainKey } from '@mina/contracts/modules/agent/chain'

/**
 * Synthetic ids for chain-default prompt modules. Defaults are virtual
 * (not persisted) until the user first edits a chain's module list, so
 * their ids must be recognizable and never collide with stored rows.
 */
export const defaultPromptModuleId = (chainKey: ChainKey, index: number): string =>
  `default_prompt_module_${chainKey.replaceAll('.', '_')}_${index + 1}`

export const isDefaultPromptModuleId = (id: string | undefined): boolean =>
  id?.startsWith('default_prompt_module_') ?? false
