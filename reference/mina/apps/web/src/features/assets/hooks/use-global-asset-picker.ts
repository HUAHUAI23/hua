import { useEffect, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AssetLibraryItemWithRelations } from '@mina/contracts/modules/assets'
import { useMessages } from '../../../app/i18n-provider'
import { assetKeys } from '../api/asset-keys'
import { listAssetFolders, listAssets, listAssetTags, useAsset } from '../api/assets.client'

export function useGlobalAssetPicker(kinds: readonly ('text' | 'image')[], onSelect: (asset: AssetLibraryItemWithRelations) => void | Promise<void>, onClose: () => void) {
  const m = useMessages()
  const client = useQueryClient()
  const [kind, setKind] = useState<'text' | 'image'>(kinds[0] ?? 'text')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [tagId, setTagId] = useState('')
  const [folderId, setFolderId] = useState('')
  const [favoriteOnly, setFavoriteOnly] = useState(false)
  const [selected, setSelected] = useState<AssetLibraryItemWithRelations>()
  useEffect(() => { const timer = setTimeout(() => setQuery(search.trim()), 180); return () => clearTimeout(timer) }, [search])
  const filters = { kind, q: query, tagIds: tagId ? [tagId] : [], folderId, favoriteOnly, tagMatch: 'all' as const, sort: query ? 'relevance' as const : 'recent' as const, limit: 36 }
  const assets = useInfiniteQuery({
    queryKey: [...assetKeys.all, 'reference-picker', filters],
    queryFn: ({ pageParam }) => listAssets({ ...filters, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
  })
  const tags = useQuery({ queryKey: assetKeys.tags(), queryFn: listAssetTags })
  const folders = useQuery({ queryKey: assetKeys.folders(), queryFn: listAssetFolders })
  const choose = useMutation({
    mutationFn: async (id: string) => {
      // Read the authorized current asset again before inserting a snapshot.
      const { item } = await useAsset(id)
      if ((item.textContent !== undefined && kind === 'text') || (item.mediaObject?.kind === 'image' && kind === 'image')) await onSelect(item)
      else throw new Error(m.canvas_assets_attach_failed())
    },
    onSuccess: () => { void client.invalidateQueries({ queryKey: assetKeys.all }); onClose() },
  })
  return { kind, setKind, search, setSearch, tagId, setTagId, folderId, setFolderId, favoriteOnly, setFavoriteOnly, selected, setSelected, assets, tags, folders, choose }
}
