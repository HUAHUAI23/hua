/** Live names for the current scope of an asset card or chain review. */
import { useEffect, useState } from 'react'
import { assetNames, type AssetScope, type AssetView } from '@hua/story-assets/types'

/** Optional live lookup for cards with a resolved scope. */
export interface NameActions {
  listAssets?(this: void, scope: AssetScope): Promise<readonly AssetView[]>
  onAssetsChanged?(refresh: () => void): () => void
}

const empty = assetNames([])

/**
 * @param actions Card actions bound to the active connection.
 * @param scope Verified canvas or project.
 * @returns Labels and prompt rendering for this scope.
 */
export function useAssetNames(actions: NameActions, scope: AssetScope | undefined) {
  const [current, setCurrent] = useState<{ scope: AssetScope; names: typeof empty }>()
  useEffect(() => {
    const list = actions.listAssets
    if (!scope || !list) return
    let version = 0
    const refresh = () => {
      const request = ++version
      void list(scope).then(items => {
        if (request === version) setCurrent({ scope, names: assetNames(items) })
      }, () => {
        if (request === version) setCurrent(undefined)
      })
    }
    const dispose = actions.onAssetsChanged?.(refresh)
    refresh()
    return () => { version++; dispose?.() }
  }, [actions, scope])
  return current && current.scope.kind === scope?.kind && current.scope.id === scope.id ? current.names : empty
}
