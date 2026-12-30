/** Owns scope-aware story-asset queries and mutation workflows. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AssetScope,
  BindStoryAssetImageRequest,
  BindStoryAssetVoiceRequest,
  CreateStoryAssetRequest,
  CreateStoryAssetVariantRequest,
  UpdateStoryAssetImageRequest,
  UpdateStoryAssetRequest,
  UpdateStoryAssetVariantRequest,
} from '@mina/contracts/modules/story-assets'

import { uploadMediaObject } from '../../workflow-canvas/api/media-mutations'
import {
  bindStoryAssetImage,
  bindStoryAssetVoice,
  createStoryAsset,
  createStoryAssetVariant,
  deleteStoryAsset,
  deleteStoryAssetImage,
  deleteStoryAssetVoice,
  deleteStoryAssetVariant,
  listStoryAssets,
  mergeStoryAssets,
  updateStoryAsset,
  updateStoryAssetImage,
  updateStoryAssetVariant,
} from '../api/story-assets.client'
import { storyAssetKeys } from '../api/story-assets-keys'
import { defaultStoryAssetVariant } from '../domain/story-asset-presentation'
import { storyAssetUploadOptions } from '../domain/story-asset-upload'
import { studioKeys } from '../../series-studio/api/studio-keys'
export { storyAssetKeys } from '../api/story-assets-keys'

/**
 * The canvas opens this board as a panel that can stay mounted for as long as the canvas does,
 * which makes it the one surface where a dropped `workflow.story-assets.changed` event is never
 * corrected -- a standalone route at least re-requests when you navigate to it. Refetching on
 * every mount and on window focus gives the panel the same floor: opening it, or coming back to
 * the tab, is always a fresh read. Live events remain the fast path.
 */
export const useStoryAssets = (scope: AssetScope, options: { enabled?: boolean; coversOnly?: boolean } = {}) =>
  useQuery({
    enabled: options.enabled ?? true,
    queryFn: async () => (await listStoryAssets(scope, options.coversOnly)).items,
    queryKey: options.coversOnly ? [...storyAssetKeys.scope(scope), 'covers'] : storyAssetKeys.scope(scope),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  })

export const useStoryAssetMutations = (scope: AssetScope) => {
  const queryClient = useQueryClient()
  const invalidate = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: storyAssetKeys.scope(scope) }),
    queryClient.invalidateQueries({ queryKey: studioKeys.episodesRoot() }),
  ])

  const uploadAndBindImageFile = async (input: {
    assetId: string
    file: File
    isPrimary?: boolean | undefined
    variantId: string
    profile?: BindStoryAssetImageRequest['profile']
  }) => {
    const media = await uploadMediaObject(input.file, storyAssetUploadOptions(scope))
    const request: BindStoryAssetImageRequest = {
      ...(input.isPrimary === undefined ? {} : { isPrimary: input.isPrimary }),
      mediaObjectId: media.item.id,
      variantId: input.variantId,
      ...(input.profile ? { profile: input.profile } : {}),
    }
    return bindStoryAssetImage(input.assetId, request)
  }

  const create = useMutation({
    mutationFn: (input: CreateStoryAssetRequest) => createStoryAsset(scope, input),
    onSuccess: invalidate,
  })
  const createWithImage = useMutation({
    mutationFn: async (input: { asset: CreateStoryAssetRequest; file?: File | undefined }) => {
      const created = await createStoryAsset(scope, input.asset)
      if (!input.file) {
        return { response: created }
      }
      const defaultVariant = defaultStoryAssetVariant(created.item)
      if (!defaultVariant) {
        return { response: created }
      }
      try {
        return {
          response: await uploadAndBindImageFile({
            assetId: created.item.id,
            file: input.file,
            isPrimary: true,
            variantId: defaultVariant.id,
          }),
        }
      } catch (imageUploadError) {
        // The durable identity already exists. Surface the partial failure
        // while opening that identity so retrying cannot create a duplicate.
        return { imageUploadError, response: created }
      }
    },
    onSettled: invalidate,
  })
  const update = useMutation({
    mutationFn: (input: { assetId: string; patch: UpdateStoryAssetRequest }) =>
      updateStoryAsset(input.assetId, input.patch),
    onSuccess: invalidate,
  })
  const remove = useMutation({
    mutationFn: (assetId: string) => deleteStoryAsset(assetId),
    onSuccess: invalidate,
  })
  const removeMany = useMutation({
    mutationFn: async (assetIds: string[]) => {
      await Promise.all(assetIds.map((assetId) => deleteStoryAsset(assetId)))
    },
    onSettled: invalidate,
  })
  const merge = useMutation({
    mutationFn: (input: { sourceAssetId: string; targetAssetId: string }) =>
      mergeStoryAssets(input.targetAssetId, input.sourceAssetId),
    onSuccess: invalidate,
  })
  const uploadAndBindImage = useMutation({
    mutationFn: uploadAndBindImageFile,
    onSuccess: invalidate,
  })
  const createVariant = useMutation({
    mutationFn: (input: { assetId: string; variant: CreateStoryAssetVariantRequest }) =>
      createStoryAssetVariant(input.assetId, input.variant),
    onSuccess: invalidate,
  })
  const updateVariant = useMutation({
    mutationFn: (input: { variantId: string; patch: UpdateStoryAssetVariantRequest }) =>
      updateStoryAssetVariant(input.variantId, input.patch),
    onSuccess: invalidate,
  })
  const removeVariant = useMutation({
    mutationFn: (variantId: string) => deleteStoryAssetVariant(variantId),
    onSuccess: invalidate,
  })
  const updateImage = useMutation({
    mutationFn: (input: { assetId: string; imageId: string; patch: UpdateStoryAssetImageRequest }) =>
      updateStoryAssetImage(input.assetId, input.imageId, input.patch),
    onSuccess: invalidate,
  })
  const removeImage = useMutation({
    mutationFn: (input: { assetId: string; imageId: string }) =>
      deleteStoryAssetImage(input.assetId, input.imageId),
    onSuccess: invalidate,
  })
  const uploadAndBindVoice = useMutation({
    mutationFn: async (input: { assetId: string; file: File }) => {
      const media = await uploadMediaObject(input.file, storyAssetUploadOptions(scope))
      const request: BindStoryAssetVoiceRequest = {
        isPrimary: true,
        mediaObjectId: media.item.id,
      }
      return bindStoryAssetVoice(input.assetId, request)
    },
    onSuccess: invalidate,
  })
  const removeVoice = useMutation({
    mutationFn: (input: { assetId: string; voiceId: string }) =>
      deleteStoryAssetVoice(input.assetId, input.voiceId),
    onSuccess: invalidate,
  })

  return {
    create,
    createWithImage,
    createVariant,
    merge,
    remove,
    removeMany,
    removeImage,
    removeVoice,
    removeVariant,
    update,
    updateImage,
    updateVariant,
    uploadAndBindImage,
    uploadAndBindVoice,
  }
}
