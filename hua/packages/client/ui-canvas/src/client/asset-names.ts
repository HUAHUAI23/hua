/** Current canvas or project vocabulary shared by cards and the prompt editor. */
import { createContext, useContext } from 'react'
import { assetNames } from '@hua/story-assets/types'

/** Unmounted standalone cards have no scoped references. */
export const AssetNamesContext = createContext(assetNames([]))

/** @returns The current asset vocabulary. */
export function useAssetNames() {
  return useContext(AssetNamesContext)
}
