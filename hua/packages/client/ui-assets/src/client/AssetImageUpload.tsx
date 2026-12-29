import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import { IconUploadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssetDetail, VariantId } from '@hua/story-assets/types'
import { ToolbarButton } from '@hua/ui-kit/client'
import { MAX_ASSET_IMAGE_UPLOAD_BYTES } from '../types.ts'
import { useUploadAssetImageMutation, type StoryAssetsActions } from './queries.ts'
import { isAllowedAssetImageMime, isAllowedAssetImageSize, mapAssetErrorKey } from './ref-preview.ts'
import css from './assets.module.css'

/**
 * Bind a local image to the default variant on a card or to the variant open in the gallery.
 * @param props - Live asset, destination variant and display mode.
 * @returns File picker with validation and upload errors.
 */
export function AssetImageUpload({ actions, detail, variantId, compact, t }: PropsLocale<'huaAssets'> & {
  actions: StoryAssetsActions
  detail: AssetDetail
  variantId: VariantId
  compact?: boolean
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadMutation = useUploadAssetImageMutation(actions)
  const [uploadValidationError, setUploadValidationError] = useState<string | null>(null)
  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    setUploadValidationError(null)
    uploadMutation.reset()

    if (!isAllowedAssetImageMime(file.type)) {
      setUploadValidationError(t('galleryInvalidFile'))
      return
    }
    if (file.size > MAX_ASSET_IMAGE_UPLOAD_BYTES) {
      setUploadValidationError(t('galleryFileTooLarge'))
      return
    }
    if (!isAllowedAssetImageSize(file.size)) {
      setUploadValidationError(t('galleryInvalidFile'))
      return
    }
    if (!actions.uploadImage) {
      setUploadValidationError(t('galleryUploadUnavailable'))
      return
    }
    uploadMutation.mutate({
      scope: detail.scope,
      assetId: detail.id,
      request: {
        variantId,
        file,
        mimeType: file.type,
      },
    })
  }
  const label = uploadMutation.isPending ? t('galleryUploading') : t('galleryUpload')
  const disabled = uploadMutation.isPending || !actions.uploadImage
  const error = uploadValidationError ?? (uploadMutation.error && t(mapAssetErrorKey(uploadMutation.error)))
  const choose = useCallback(() => { fileInputRef.current?.click() }, [])
  return <>
    <input accept="image/png,image/jpeg,image/webp,image/gif" className={css.hiddenFileInput}
      data-testid={compact ? undefined : 'hua-gallery-file-input'} onChange={handleFileChange} ref={fileInputRef} type="file" />
    {compact
      ? <ToolbarButton label={label} className={css.coverUpload} disabled={disabled} onClick={choose}>
        <IconUploadOutlineRegular aria-hidden="true" size={16} />
      </ToolbarButton>
      : <button className={css.secondaryButton} data-testid="hua-gallery-upload-btn" disabled={disabled}
        onClick={choose} type="button">{label}</button>}
    {error && <p className={css.errorText} data-testid="hua-gallery-upload-error" role="alert">{error}</p>}
  </>
}
