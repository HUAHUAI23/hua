import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AssetLibraryItemWithRelations, AssetSystemTagKey, CreateTextAssetInput } from '@mina/contracts/modules/assets'
import { assetKeys } from '../api/asset-keys'
import { listAssetFolders, listAssetTags, saveTextToAssetLibrary, updateAsset } from '../api/assets.client'

export function useTextAssetEditor({ asset, name = '', content = '', folderId = '', presetTag }: {
  asset?: AssetLibraryItemWithRelations | undefined
  name?: string | undefined
  content?: string | undefined
  folderId?: string | undefined
  presetTag?: AssetSystemTagKey | undefined
}) {
  const client = useQueryClient()
  const tags = useQuery({ queryKey: assetKeys.tags(), queryFn: listAssetTags })
  const folders = useQuery({ queryKey: assetKeys.folders(), queryFn: listAssetFolders })
  const [displayName, setDisplayName] = useState(asset?.displayName ?? name)
  const [textContent, setTextContent] = useState(asset?.textContent ?? content)
  const [selectedFolderId, setFolderId] = useState(asset?.folderId ?? folderId)
  const [selectedTags, setSelectedTags] = useState<string[] | undefined>(asset?.tags.map(tag => tag.id))
  const tagIds = selectedTags ?? (tags.data?.items.filter(tag => tag.systemKey === presetTag && presetTag).map(tag => tag.id) ?? [])
  const save = useMutation({
    mutationFn: (input: CreateTextAssetInput) => asset
      ? updateAsset(asset.id, { ...input, folderId: input.folderId ?? null })
      : saveTextToAssetLibrary(input),
    onSuccess: () => { void client.invalidateQueries({ queryKey: assetKeys.all }) },
  })
  return { tags, folders, displayName, setDisplayName, textContent, setTextContent, selectedFolderId, setFolderId, tagIds, setSelectedTags, save }
}
