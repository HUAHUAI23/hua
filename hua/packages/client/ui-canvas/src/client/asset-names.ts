/** Current canvas or project vocabulary shared by cards and the prompt editor. */
import { createContext, useContext } from 'react'
import { assetNames, type AssetView } from '@hua/story-assets/types'

/** Minimal story asset descriptor offered by the composer's reference picker. */
export type PromptAssetItem = Pick<AssetView, 'id' | 'name' | 'type' | 'refKey'>

/** Unmounted standalone cards have no scoped references. */
export const AssetNamesContext = createContext(assetNames([]))

/** Available story assets for inserting `@` references into a node prompt, or undefined when unavailable. */
export const PromptAssetsContext = createContext<readonly PromptAssetItem[] | undefined>(undefined)

/**
 * Read the current story asset name encoder/decoder from context.
 * @returns The current asset vocabulary.
 */
export function useAssetNames() {
  return useContext(AssetNamesContext)
}

/**
 * Read the current workspace story assets available for prompt reference insertion.
 * @returns Story asset list, or undefined when no asset bridge is mounted.
 */
export function usePromptAssets(): readonly PromptAssetItem[] | undefined {
  return useContext(PromptAssetsContext)
}
