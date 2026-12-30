/**
 * One asset's states and their images — the whole visual model: an asset has
 * states, a state has images, one image is the state's primary. Shared by the
 * production workbench and the free canvas so both show the same thing. Views,
 * state keys and ref codes are internal and never shown here.
 */
import { useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { assetStateDefaultImage, assetAnchorRenderKey, assetImageIsCurrent, assetReferenceRequirements, assetReferenceRevision, assetStateSuggestedReferences,
  assetReferencePopulation, type StoryAsset } from '@mina/contracts/modules/story-assets'
import { Check, ImagePlus, Loader2, MoreHorizontal, Plus, Sparkles, Star, Trash2, Upload } from 'lucide-react'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mina/ui/components/select'
import { Textarea } from '@mina/ui/components/textarea'

import { useMessages } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import { getErrorMessage } from '../../../lib/http'
import { mediaObjectContentUrl } from '../../../lib/media-url'
import { usePasteFile } from '../../../lib/use-paste-file'
import { useStoryAssetMutations } from '../hooks/use-story-assets'
import { DeleteStoryAssetVariantButton } from './delete-story-asset-variant-button'
import { StoryAssetImageDetails } from './story-asset-image-details'
import { StoryAssetImagePreview } from './story-asset-image-preview'
import { StoryAssetCandidates } from './story-asset-candidates'
import { AssetDependencyNotes } from './asset-dependency-notes'
import { assetReferenceDependencies } from '../domain/asset-dependencies'

export interface StoryAssetStateEditorProps {
  asset: StoryAsset
  selectedVariantId: string | undefined
  onSelectVariant(variantId: string): void
  /** Whether Ctrl/⌘+V adds images to the open state (the editor is on screen and in use). */
  pasteEnabled: boolean
  /** The surrounding card or panel that counts as "here" for pastes; defaults to the editor itself. */
  pasteAreaRef?: RefObject<HTMLElement | null> | undefined
  referenceStyleRevision?: string | undefined
  /** States marked with a check: the ones the current episode uses. */
  usedStateIds?: readonly string[] | undefined
  /** Extra controls beside "add image", such as AI generation. */
  imageActions?: ReactNode | ((selected: StoryAsset['images'][number] | undefined) => ReactNode)
  /** What the main generation uses, shown under its button; nothing when it uses nothing. */
  imageNote?: ReactNode
  /** Content under the image header, such as a generation form. */
  imagePanel?: ReactNode
  /** Hands a planned view (`var_ref#renderKey`) to the generation chain. */
  onGenerateReference?(targetId: string): void
}

export function StoryAssetStateEditor({
  asset, selectedVariantId, onSelectVariant, pasteEnabled, pasteAreaRef, referenceStyleRevision, usedStateIds,
  imageActions, imageNote, imagePanel, onGenerateReference,
}: StoryAssetStateEditorProps) {
  const m = useMessages()
  const mutations = useStoryAssetMutations(asset.scope)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const variantFieldId = useId()
  const [selectedImageId, setSelectedImageId] = useState<string>()
  const [variantFormOpen, setVariantFormOpen] = useState(false)
  const [variantFormMode, setVariantFormMode] = useState<'create' | 'edit'>('create')
  const [deleteVariantOpen, setDeleteVariantOpen] = useState(false)
  const [variantBaseId, setVariantBaseId] = useState<string>()
  const [variantTitle, setVariantTitle] = useState('')
  const [variantDescription, setVariantDescription] = useState('')
  const selectedVariant = asset.variants.find(variant => variant.id === selectedVariantId)
    ?? asset.variants.find(variant => variant.isDefault)
    ?? asset.variants[0]
  const variantImages = selectedVariant ? asset.images.filter(image => image.variantId === selectedVariant.id) : []
  const primaryImage = selectedVariant && assetStateDefaultImage(asset, selectedVariant, { styleRevision: referenceStyleRevision })
  const selectedImage = variantImages.find(image => image.id === selectedImageId) ?? primaryImage
  const selectedImageIndex = variantImages.findIndex(image => image.id === selectedImage?.id)
  const suggestedReferences = selectedVariant ? assetStateSuggestedReferences(asset, selectedVariant, referenceStyleRevision) : []
  const variantBase = asset.variants.find(variant => variant.id === variantBaseId)
  const inheritedVariant = selectedVariant
    ? asset.variants.find(variant => variant.id === selectedVariant.inheritsFromVariantId) ?? asset.variants.find(variant => variant.isDefault)
    : undefined
  const appearancePlaceholder = asset.assetType === 'character'
    ? m.story_assets_variant_description_placeholder()
    : asset.assetType === 'scene'
      ? m.story_assets_variant_scene_description_placeholder()
      : m.story_assets_variant_prop_description_placeholder()
  const defaultAppearancePlaceholder = asset.assetType === 'character'
    ? m.story_assets_variant_default_description_placeholder()
    : asset.assetType === 'scene'
      ? m.story_assets_variant_default_scene_description_placeholder()
      : m.story_assets_variant_default_prop_description_placeholder()

  const openVariantForm = (mode: 'create' | 'edit') => {
    mutations.createVariant.reset()
    mutations.updateVariant.reset()
    setVariantFormMode(mode)
    setVariantBaseId(selectedVariant?.id)
    setVariantTitle(mode === 'edit' ? selectedVariant?.title ?? '' : '')
    setVariantDescription(mode === 'edit' ? selectedVariant?.description ?? '' : '')
    setVariantFormOpen(true)
  }

  const uploadImage = (file: File | undefined) => {
    if (!file?.type.startsWith('image/') || !selectedVariant || mutations.uploadAndBindImage.isPending) return
    const knownImageIds = new Set(asset.images.map(image => image.id))
    // An upload is the state's main reference, stamped as current for the state as it is now.
    const renderKey = assetAnchorRenderKey(asset.assetType)
    const reference = assetReferenceRequirements(asset, selectedVariant).find(ref => ref.renderKey === renderKey)
    // What the image depicts, not who is present in the story of this state.
    const population = assetReferencePopulation(asset, selectedVariant, reference)
    mutations.uploadAndBindImage.mutate({ assetId: asset.id, file, variantId: selectedVariant.id,
      profile: { renderKey, sourceRevision: assetReferenceRevision(asset, selectedVariant, renderKey),
        ...(population ? { population } : {}), tags: [] } }, {
      // Open the new image so its description can be written right away.
      onSuccess: ({ item }) => setSelectedImageId(item.images.find(image => !knownImageIds.has(image.id))?.id),
    })
  }

  // Ctrl/⌘+V adds an image to the open state whenever this editor is where the
  // user is working: hovered, focused or last clicked. Captured first, so a
  // canvas composer behind the panel does not take the same paste.
  usePasteFile({
    areaRef: pasteAreaRef ?? rootRef,
    capture: true,
    enabled: pasteEnabled && Boolean(selectedVariant) && !variantFormOpen,
    accept: file => file.type.startsWith('image/'),
    onFile: uploadImage,
  })

  const mutationError = [mutations.uploadAndBindImage, mutations.updateImage, mutations.removeImage, mutations.updateVariant, mutations.removeVariant]
    .find(mutation => mutation.error)?.error

  return (
    <div className="grid gap-3" ref={rootRef}>
      {mutationError && !variantFormOpen ? <p className="m-0 break-words text-xs text-destructive" role="alert">{getErrorMessage(mutationError, m.assets_mutation_failed())}</p> : null}
      <section className="grid gap-2" aria-label={m.story_assets_states_heading({ count: asset.variants.length })}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="m-0 text-xs font-medium">{m.story_assets_states_heading({ count: asset.variants.length })}</h3>
          <Button onClick={() => openVariantForm('create')} size="xs" type="button" variant="ghost">
            <Plus aria-hidden="true" />
            {m.story_assets_variant_add()}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {[...asset.variants].sort((left, right) => left.sortOrder - right.sortOrder).map((variant) => (
            <Button
              aria-pressed={selectedVariant?.id === variant.id}
              key={variant.id}
              onClick={() => { onSelectVariant(variant.id); setSelectedImageId(undefined) }}
              size="xs"
              type="button"
              variant={selectedVariant?.id === variant.id ? 'secondary' : 'ghost'}
            >
              {usedStateIds?.includes(variant.id) ? <Check aria-hidden="true" /> : null}
              {variant.title}
              {variant.isDefault ? ` · ${m.story_assets_variant_default()}` : ''}
            </Button>
          ))}
        </div>
      </section>

      {selectedVariant ? (
        <section
          aria-label={selectedVariant.title}
          className="grid gap-3 rounded-md border border-border-subtle bg-muted/30 p-3"
          onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
          onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); uploadImage(Array.from(event.dataTransfer.files).find(file => file.type.startsWith('image/'))) } }}
        >
          <header className="flex items-start gap-2">
            <div className="grid min-w-0 flex-1 gap-1">
              <span className="truncate text-sm font-medium text-foreground">{selectedVariant.title}</span>
              <p className={`m-0 line-clamp-3 text-xs leading-5 ${selectedVariant.description ? 'text-muted-foreground' : 'text-foreground-quaternary'}`}>
                {selectedVariant.description || m.story_assets_state_no_description()}
              </p>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button aria-label={m.story_assets_state_actions()} size="icon-sm" type="button" variant="ghost">
                  <MoreHorizontal aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => openVariantForm('edit')}>{m.story_assets_state_edit()}</DropdownMenuItem>
                {!selectedVariant.isDefault ? (
                  <>
                    <DropdownMenuItem onClick={() => mutations.updateVariant.mutate({ patch: { isDefault: true }, variantId: selectedVariant.id })}>
                      {m.story_assets_variant_set_default()}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setDeleteVariantOpen(true)} variant="destructive">{m.story_assets_variant_delete()}</DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </header>

          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="m-0 text-xs font-medium text-foreground">{m.story_assets_images_heading({ count: variantImages.length })}</h4>
              <div className="flex items-center gap-1">
                <input
                  accept="image/*"
                  className="hidden"
                  onChange={(event) => { uploadImage(event.target.files?.[0]); event.target.value = '' }}
                  ref={imageInputRef}
                  type="file"
                />
                {typeof imageActions === 'function' ? imageActions(selectedImage) : imageActions}
              </div>
            </div>
            {imageNote}
            {imagePanel}
            <div className="grid grid-cols-3 gap-2">
                {variantImages.map((image, index) => {
                  const outdated = !assetImageIsCurrent(asset, selectedVariant, image, { styleRevision: referenceStyleRevision })
                  const description = image.profile?.description?.trim()
                  return (
                    <button
                      aria-label={`${asset.name} · ${selectedVariant.title} · ${index + 1}`}
                      aria-pressed={selectedImage?.id === image.id}
                      className={`grid min-w-0 gap-1 rounded-md p-1 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selectedImage?.id === image.id ? 'bg-background shadow-sm ring-1 ring-primary' : 'hover:bg-background/70'}`}
                      key={image.id}
                      onClick={() => setSelectedImageId(image.id)}
                      type="button"
                    >
                      <span className="relative block aspect-square overflow-hidden rounded bg-muted">
                        <MediaImage alt="" className="size-full object-cover"
                          source={{ media: { mediaObjectId: image.mediaObjectId, url: mediaObjectContentUrl(image.mediaObjectId) }, type: 'media' }} />
                        {image.isPrimary ? (
                          <span className="absolute right-1 top-1 inline-flex items-center gap-0.5 rounded-full bg-background/90 px-1.5 py-0.5 text-[10px] font-medium text-foreground shadow-sm">
                            <Star aria-hidden="true" className="size-2.5 text-warning" fill="currentColor" />
                            {m.story_assets_primary_badge()}
                          </span>
                        ) : null}
                        {/* Where the picture came from: the person's own, or rendered. */}
                        <HoverTooltip className="absolute bottom-1 left-1" label={image.profile ? m.story_assets_image_source_generated() : m.story_assets_image_source_person()}>
                          <span className="grid size-4 place-items-center rounded-full bg-background/90 text-foreground-secondary shadow-sm">
                            {image.profile ? <Sparkles aria-hidden="true" className="size-2.5" /> : <Upload aria-hidden="true" className="size-2.5" />}
                          </span>
                        </HoverTooltip>
                        {outdated ? (
                          <span className="absolute left-1 top-1 rounded-full bg-warning/90 px-1.5 py-0.5 text-[10px] font-medium text-background">{m.story_assets_image_outdated_badge()}</span>
                        ) : null}
                      </span>
                      <span className={`line-clamp-1 text-[11px] leading-4 ${description ? 'text-muted-foreground' : 'text-warning'}`}>
                        {description || m.story_assets_image_no_description()}
                      </span>
                    </button>
                  )
                })}
                <button
                  aria-label={m.story_assets_add_image()}
                  className="grid min-w-0 gap-1 rounded-md p-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  disabled={mutations.uploadAndBindImage.isPending}
                  onClick={() => imageInputRef.current?.click()}
                  type="button"
                >
                  <span className="grid aspect-square place-items-center content-center gap-1 rounded border border-dashed border-border bg-background/60 px-1 text-center text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground">
                    {mutations.uploadAndBindImage.isPending ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <ImagePlus aria-hidden="true" className="size-4" />}
                    <span className="text-[11px] font-medium leading-4">{m.story_assets_add_image()}</span>
                    <span className="text-[10px] leading-3">{m.story_assets_image_add_tile_hint()}</span>
                  </span>
                </button>
              </div>
            <p className="m-0 text-[11px] leading-4 text-muted-foreground">{m.story_assets_images_hint()}</p>
          </div>

          <StoryAssetCandidates asset={asset} variant={selectedVariant} />

          {suggestedReferences.length ? (
            <div className="grid gap-1.5 border-t border-border-subtle pt-3">
              <h4 className="m-0 text-xs font-medium text-foreground">{m.story_assets_suggested_heading()}</h4>
              <p className="m-0 text-[11px] leading-4 text-muted-foreground">{m.story_assets_suggested_hint()}</p>
              {suggestedReferences.map(reference => (
                <div className="flex items-center gap-2 rounded-md bg-background px-2 py-1.5" key={reference.renderKey}>
                  <div className="grid min-w-0 flex-1">
                    <span className="truncate text-xs text-foreground">{reference.title}</span>
                    {reference.description ? <span className="truncate text-[11px] text-muted-foreground" title={reference.description}>{reference.description}</span> : null}
                    <AssetDependencyNotes dependencies={assetReferenceDependencies(asset, selectedVariant, reference, referenceStyleRevision)} />
                  </div>
                  {onGenerateReference ? (
                    <Button aria-label={m.story_assets_suggested_generate_label({ title: reference.title })} onClick={() => onGenerateReference(`${selectedVariant.refKey}#${reference.renderKey}`)} size="xs" type="button" variant="outline">
                      {m.series_studio_assets_generate()}
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {selectedImage ? (
            <div className="grid gap-3 border-t border-border-subtle pt-3">
              <div className="flex items-start gap-3">
                <div className="w-24 flex-none">
                  <StoryAssetImagePreview
                    alt={`${asset.name} · ${selectedVariant.title}`}
                    emptyLabel={m.story_assets_no_image()}
                    hint={m.series_studio_assets_hover_preview()}
                    image={selectedImage}
                    positionLabel={`${Math.max(selectedImageIndex + 1, 1)}/${variantImages.length}`}
                  />
                </div>
                <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
                  {selectedImage.isPrimary ? (
                    <Badge variant="secondary"><Star aria-hidden="true" fill="currentColor" />{m.story_assets_state_primary()}</Badge>
                  ) : (
                    <Button disabled={mutations.updateImage.isPending} onClick={() => mutations.updateImage.mutate({ assetId: asset.id, imageId: selectedImage.id, patch: { isPrimary: true } })}
                      size="xs" type="button" variant="outline">
                      <Star aria-hidden="true" />
                      {m.story_assets_state_set_primary()}
                    </Button>
                  )}
                  {asset.variants.length > 1 ? (
                    <div className="grid w-full max-w-48 gap-0.5 text-[11px] text-muted-foreground">
                    {m.story_assets_image_state_label()}
                    <Select
                      disabled={mutations.updateImage.isPending}
                      onValueChange={(variantId) => {
                        mutations.updateImage.mutate({ assetId: asset.id, imageId: selectedImage.id, patch: { variantId } },
                          { onSuccess: () => onSelectVariant(variantId) })
                      }}
                      value={selectedImage.variantId}
                    >
                      <SelectTrigger aria-label={m.story_assets_image_move_to_state()} size="sm" className="h-7 w-full text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent position="popper" collisionPadding={12} className="max-w-[calc(100vw-24px)]">
                        {asset.variants.map(variant => <SelectItem key={variant.id} value={variant.id}>{variant.title}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    </div>
                  ) : null}
                  <Button disabled={mutations.removeImage.isPending} onClick={() => mutations.removeImage.mutate({ assetId: asset.id, imageId: selectedImage.id })}
                    size="xs" type="button" variant="ghost">
                    <Trash2 aria-hidden="true" />
                    {m.story_assets_image_delete()}
                  </Button>
                </div>
              </div>
              <StoryAssetImageDetails
                key={`${selectedImage.id}:${selectedImage.updatedAt}`} asset={asset} variant={selectedVariant} image={selectedImage}
                pending={mutations.updateImage.isPending} styleRevision={referenceStyleRevision}
                onUpdate={patch => mutations.updateImage.mutate({ assetId: asset.id, imageId: selectedImage.id, patch })}
              />
            </div>
          ) : null}
        </section>
      ) : null}

      <Dialog open={variantFormOpen} onOpenChange={open => {
        if (mutations.createVariant.isPending || mutations.updateVariant.isPending) return
        setVariantFormOpen(open)
      }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" showCloseButton={!mutations.createVariant.isPending} onPaste={event => event.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>{variantFormMode === 'create' ? m.story_assets_variant_add() : m.story_assets_state_edit()}</DialogTitle>
            <DialogDescription>
              {variantFormMode === 'create'
                ? m.story_assets_variant_create_context({ asset: asset.name, name: variantBase?.title ?? m.story_assets_variant_default() })
                : m.story_assets_state_edit_context({ name: selectedVariant?.title ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <form className="grid gap-4" onSubmit={event => {
            event.preventDefault()
            if (!variantTitle.trim()) return
            if (variantFormMode === 'edit') {
              if (!selectedVariant || mutations.updateVariant.isPending) return
              mutations.updateVariant.mutate({
                patch: { title: variantTitle.trim(), description: variantDescription.trim() || null },
                variantId: selectedVariant.id,
              }, { onSuccess: () => setVariantFormOpen(false) })
              return
            }
            if (mutations.createVariant.isPending) return
            const stateKey = `state-${crypto.randomUUID().slice(0, 8)}`
            mutations.createVariant.mutate({
              assetId: asset.id,
              variant: {
                ...(variantDescription.trim() ? { description: variantDescription.trim() } : {}),
                ...(variantBase ? { inheritsFromVariantId: variantBase.id } : {}),
                stateKey,
                title: variantTitle.trim(),
              },
            }, {
              onSuccess: ({ item }) => {
                { const created = item.variants.find(variant => variant.stateKey === stateKey); if (created) onSelectVariant(created.id) }
                setVariantFormOpen(false)
              },
            })
          }}>
            <fieldset className="m-0 grid min-w-0 gap-4 border-0 p-0" disabled={mutations.createVariant.isPending || mutations.updateVariant.isPending}>
              <div className="grid gap-1.5">
                <label className="text-xs font-medium" htmlFor={`${variantFieldId}-name`}>{m.story_assets_variant_title()}</label>
                <Input id={`${variantFieldId}-name`} required onChange={event => setVariantTitle(event.target.value)} placeholder={m.story_assets_variant_title_placeholder()} value={variantTitle} />
              </div>
              <div className="grid gap-1.5">
                <label className="text-xs font-medium" htmlFor={`${variantFieldId}-description`}>{m.story_assets_variant_appearance()}</label>
                <Textarea id={`${variantFieldId}-description`} aria-describedby={`${variantFieldId}-hint`} onChange={event => setVariantDescription(event.target.value)}
                  placeholder={variantFormMode === 'edit' && selectedVariant?.isDefault ? defaultAppearancePlaceholder : appearancePlaceholder}
                  value={variantDescription} className="min-h-28 max-h-40 overflow-y-auto" />
                <p id={`${variantFieldId}-hint`} className="m-0 text-xs leading-5 text-muted-foreground">
                  {variantFormMode === 'edit' && selectedVariant?.isDefault
                    ? m.story_assets_variant_default_description_hint()
                    : m.story_assets_variant_description_hint({ name: (variantFormMode === 'create' ? variantBase : inheritedVariant)?.title ?? m.story_assets_variant_default() })}
                </p>
              </div>
            </fieldset>
            {(variantFormMode === 'create' ? mutations.createVariant.error : mutations.updateVariant.error)
              ? <p className="m-0 break-words text-xs text-destructive" role="alert">{getErrorMessage(variantFormMode === 'create' ? mutations.createVariant.error : mutations.updateVariant.error, m.assets_mutation_failed())}</p>
              : null}
            <div className="flex justify-end gap-2">
              <Button disabled={mutations.createVariant.isPending || mutations.updateVariant.isPending} onClick={() => setVariantFormOpen(false)} type="button" variant="outline">{m.series_studio_cancel()}</Button>
              <Button disabled={!variantTitle.trim() || mutations.createVariant.isPending || mutations.updateVariant.isPending} type="submit">
                {mutations.createVariant.isPending || mutations.updateVariant.isPending ? <Loader2 aria-hidden className="animate-spin" /> : variantFormMode === 'create' ? <Plus aria-hidden /> : null}
                {variantFormMode === 'create' ? m.story_assets_variant_create() : m.story_assets_variant_save()}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {selectedVariant && !selectedVariant.isDefault ? (
        <DeleteStoryAssetVariantButton open={deleteVariantOpen} onOpenChange={setDeleteVariantOpen} title={selectedVariant.title} imageCount={variantImages.length}
          pending={mutations.removeVariant.isPending} onDelete={() => mutations.removeVariant.mutateAsync(selectedVariant.id)} />
      ) : null}
    </div>
  )
}
