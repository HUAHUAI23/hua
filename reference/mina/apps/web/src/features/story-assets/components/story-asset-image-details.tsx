import { useId, useState } from 'react'
import { assetImageIsCurrent, type StoryAsset, type StoryAssetImage, type StoryAssetVariant,
  type UpdateStoryAssetImageRequest } from '@mina/contracts/modules/story-assets'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../app/i18n-provider'

/**
 * What one image is. The description is the only thing AI reads to tell a
 * state's images apart — an angle, a close-up, a shot's keyframe — so it is
 * the one field here. An image made before its state changed asks for a
 * confirmation instead of a regeneration.
 */
export function StoryAssetImageDetails({ asset, variant, image, pending, styleRevision, onUpdate }: {
  asset: StoryAsset
  variant: StoryAssetVariant
  image: StoryAssetImage
  pending: boolean
  styleRevision?: string | undefined
  onUpdate(patch: UpdateStoryAssetImageRequest): void
}) {
  const m = useMessages()
  const fieldId = useId()
  const saved = image.profile?.description ?? ''
  const [description, setDescription] = useState(saved)
  const needsReview = !assetImageIsCurrent(asset, variant, image, { styleRevision })
  const profile = { ...image.profile, tags: image.profile?.tags ?? [], description: description.trim() }
  const changed = description.trim() !== saved
  return <div className="grid gap-2 text-xs">
    <label className="font-medium text-foreground" htmlFor={fieldId}>{m.story_assets_image_description()}</label>
    <Textarea id={fieldId} aria-describedby={`${fieldId}-hint`} className="min-h-16 text-xs" maxLength={4000} value={description}
      onChange={event => setDescription(event.target.value)} placeholder={m.story_assets_image_description_hint()} />
    <div className="flex min-h-7 items-center gap-2">
      <p id={`${fieldId}-hint`} className={`m-0 min-w-0 flex-1 leading-5 ${saved.trim() ? 'text-muted-foreground' : 'text-warning'}`}>
        {saved.trim() ? m.story_assets_image_description_used() : m.story_assets_image_description_missing()}
      </p>
      {changed ? <Button disabled={pending} size="xs" variant="outline" onClick={() => onUpdate({ profile })}>{m.story_assets_image_description_save()}</Button> : null}
    </div>
    {needsReview ? <div className="grid gap-2 rounded-md border border-warning/30 bg-warning/10 p-2">
      <p className="m-0 leading-5">{m.story_assets_image_review_hint()}</p>
      <Button className="justify-self-start" disabled={pending} size="xs" variant="outline" onClick={() => onUpdate({ confirmCurrentReference: true,
        profile: { ...profile, ...(styleRevision ? { styleRevision } : {}) } })}>{m.story_assets_image_review_confirm()}</Button>
    </div> : null}
  </div>
}
