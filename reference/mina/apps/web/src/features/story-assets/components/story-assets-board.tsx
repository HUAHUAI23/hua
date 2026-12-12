import { StoryAssetStateEditor } from './story-asset-state-editor'
import { useStyleProfile } from '../../series-studio/hooks/use-style-profile'
import { SelectField } from '@mina/ui/components/select-field'
/** Shared responsive browser and focused editor for project and workflow story assets. */
import { useRef, useState } from 'react'
import { assetStyleRevision, type AssetScope, type StoryAsset, type StoryAssetRefRewrite, type StoryAssetType } from '@mina/contracts/modules/story-assets'
import { ArrowLeft, CheckSquare, ImagePlus, Loader2, Mic, MoreHorizontal, Plus, Square, Trash2 } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@mina/ui/components/dropdown-menu'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { toast } from 'sonner'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { CreateStoryAssetDialog } from './create-story-asset-dialog'
import { mediaObjectContentUrl } from '../../../lib/media-url'
import {
  defaultStoryAssetImage,
  defaultStoryAssetVariant,
  missingStoryAssetVariantCount,
  storyAssetTypeLabel,
} from '../domain/story-asset-presentation'
import { useStoryAssetMutations, useStoryAssets } from '../hooks/use-story-assets'
import { StoryAssetImagePreview } from './story-asset-image-preview'

const assetTypes: StoryAssetType[] = ['character', 'scene', 'prop']

const assetsByType = (assets: StoryAsset[]) => ({
  character: assets.filter((asset) => asset.assetType === 'character'),
  prop: assets.filter((asset) => asset.assetType === 'prop'),
  scene: assets.filter((asset) => asset.assetType === 'scene'),
}) satisfies Record<StoryAssetType, StoryAsset[]>

interface PendingAssetDeletion {
  assetIds: string[]
  description: string
  title: string
}

export type StoryAssetsBoardSurface = 'page' | 'panel'

/**
 * Scope-aware story asset browser/editor. Works identically for a
 * project scope (project pages) and a workflow scope (the standalone
 * canvas asset drawer).
 */
export function StoryAssetsBoard({
  scope,
  surface = 'panel',
}: {
  scope: AssetScope
  surface?: StoryAssetsBoardSurface | undefined
}) {
  const m = useMessages()
  const assetsQuery = useStoryAssets(scope)
  const mutations = useStoryAssetMutations(scope)
  const [createOpen, setCreateOpen] = useState(false)
  const [selectedAssetId, setSelectedAssetId] = useState<string | undefined>(undefined)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedAssetIds, setSelectedAssetIds] = useState<Set<string>>(() => new Set())
  const [pendingDeletion, setPendingDeletion] = useState<PendingAssetDeletion | undefined>(undefined)

  const assets = assetsQuery.data ?? []
  const selectedAsset = assets.find((asset) => asset.id === selectedAssetId)
  const selectedAssets = assets.filter((asset) => selectedAssetIds.has(asset.id))
  const groupedAssets = assetsByType(assets)
  const selectedCount = selectedAssets.length
  const deleting = mutations.removeMany.isPending
  const uploadingAssetId = mutations.uploadAndBindImage.variables?.assetId
  const assetIdsByType = (type: StoryAssetType) => groupedAssets[type].map((asset) => asset.id)
  const requestDelete = (assetIds: string[], title: string, description: string) => {
    if (assetIds.length === 0 || deleting) {
      return
    }
    setPendingDeletion({ assetIds, description, title })
  }
  const requestDeleteType = (type: StoryAssetType) => {
    requestDelete(
      assetIdsByType(type),
      m.story_assets_delete_type_title({ type: storyAssetTypeLabel(m, type) }),
      m.story_assets_delete_type_description({
        count: groupedAssets[type].length,
        type: storyAssetTypeLabel(m, type),
      }),
    )
  }
  const toggleSelectionMode = () => {
    setSelectionMode((enabled) => {
      if (enabled) {
        setSelectedAssetIds(new Set())
      }
      return !enabled
    })
  }
  const toggleSelectedAsset = (assetId: string) => {
    setSelectedAssetIds((current) => {
      const next = new Set(current)
      if (next.has(assetId)) {
        next.delete(assetId)
      } else {
        next.add(assetId)
      }
      return next
    })
  }

  return (
    <div className="grid min-h-0 content-start gap-4">
      <div className="sticky top-0 z-20 -mx-3 -mt-3 grid gap-2 border-b border-border bg-surface-container-lowest px-3 py-2">
        <div className="flex min-w-0 items-center gap-1">
          {selectedAsset ? (
            <>
              <Button
                aria-label={m.series_studio_assets_back_to_list()}
                onClick={() => setSelectedAssetId(undefined)}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <ArrowLeft aria-hidden="true" />
              </Button>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{selectedAsset.name}</span>
              <Badge className="shrink-0" variant="secondary">{m.series_studio_assets_manage_asset()}</Badge>
            </>
          ) : (
            <>
              <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
                {assetTypes.map((type) => (
                  <span
                    className="shrink-0 text-micro font-medium text-foreground-quaternary after:mx-1.5 after:text-foreground-faint after:content-['/'] last:after:content-none"
                    key={type}
                  >
                    {m.story_assets_type_count({
                      count: groupedAssets[type].length,
                      type: storyAssetTypeLabel(m, type),
                    })}
                  </span>
                ))}
              </div>
              <Button
            aria-pressed={selectionMode}
            aria-label={selectionMode ? m.story_assets_cancel_selection() : m.story_assets_select_delete()}
            className="size-7 rounded-full border border-transparent text-muted-foreground shadow-none hover:border-border hover:bg-accent hover:text-foreground"
            onClick={toggleSelectionMode}
            size="icon-sm"
            type="button"
            variant="ghost"
              >
                <CheckSquare aria-hidden className="size-4" />
              </Button>
              <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={m.story_assets_bulk_delete()}
                className="size-7 rounded-full border border-transparent text-muted-foreground shadow-none hover:border-border hover:bg-accent hover:text-foreground"
                disabled={assets.length === 0 || deleting}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <MoreHorizontal aria-hidden className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuLabel>{m.story_assets_bulk_delete()}</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={groupedAssets.character.length === 0 || deleting}
                onSelect={() => requestDeleteType('character')}
                variant="destructive"
              >
                {m.story_assets_delete_characters()}
                <span className="ml-auto text-xs text-foreground-quaternary">{groupedAssets.character.length}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={groupedAssets.prop.length === 0 || deleting}
                onSelect={() => requestDeleteType('prop')}
                variant="destructive"
              >
                {m.story_assets_delete_props()}
                <span className="ml-auto text-xs text-foreground-quaternary">{groupedAssets.prop.length}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={groupedAssets.scene.length === 0 || deleting}
                onSelect={() => requestDeleteType('scene')}
                variant="destructive"
              >
                {m.story_assets_delete_scenes()}
                <span className="ml-auto text-xs text-foreground-quaternary">{groupedAssets.scene.length}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={assets.length === 0 || deleting}
                onSelect={() =>
                  requestDelete(
                    assets.map((asset) => asset.id),
                    m.story_assets_delete_all_title(),
                    m.story_assets_delete_all_description({ count: assets.length }),
                  )}
                variant="destructive"
              >
                {m.story_assets_delete_all()}
                <span className="ml-auto text-xs text-foreground-quaternary">{assets.length}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
              </DropdownMenu>
              <Button
            aria-label={m.story_assets_create()}
            className="size-7"
            onClick={() => setCreateOpen(true)}
            size="icon-sm"
            type="button"
              >
                <Plus aria-hidden className="size-4" />
              </Button>
            </>
          )}
        </div>
        {!selectedAsset && selectionMode ? (
          <div className="flex min-w-0 items-center gap-1.5 rounded-md bg-surface-container-low px-2 py-1.5">
            <span aria-hidden className="size-1.5 rounded-full bg-primary" />
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground-secondary">
              {m.story_assets_selected_count({ count: selectedCount })}
            </span>
            <Button
              disabled={assets.length === 0 || selectedCount === assets.length || deleting}
              onClick={() => setSelectedAssetIds(new Set(assets.map((asset) => asset.id)))}
              size="xs"
              type="button"
              variant="ghost"
            >
              {m.story_assets_select_all()}
            </Button>
            <Button
              disabled={selectedCount === 0 || deleting}
              onClick={() => setSelectedAssetIds(new Set())}
              size="xs"
              type="button"
              variant="ghost"
            >
              {m.story_assets_clear_selection()}
            </Button>
            <Button
              disabled={selectedCount === 0 || deleting}
              onClick={() =>
                requestDelete(
                  selectedAssets.map((asset) => asset.id),
                  m.story_assets_delete_selected_title({ count: selectedCount }),
                  m.story_assets_delete_selected_description({ count: selectedCount }),
                )}
              size="xs"
              type="button"
              variant="destructive"
            >
              {m.story_assets_delete_selected({ count: selectedCount })}
            </Button>
          </div>
        ) : null}
      </div>
      {assetsQuery.isLoading && !selectedAsset ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 aria-hidden className="size-4 animate-spin" />
          {m.story_assets_loading()}
        </p>
      ) : null}
      {selectedAsset ? (
        <StoryAssetDetailPanel
          asset={selectedAsset}
          assets={assets}
          key={selectedAsset.id}
          mutations={mutations}
          onClose={() => setSelectedAssetId(undefined)}
        />
      ) : assetTypes.map((type) => {
        const typed = assets.filter((asset) => asset.assetType === type)
        if (typed.length === 0) {
          return null
        }
        return (
          <section className="grid gap-2.5" key={type}>
            <header className="flex min-w-0 items-center gap-2">
              <h2 className="m-0 text-xs font-semibold text-muted-foreground">
                {storyAssetTypeLabel(m, type)}
              </h2>
              <span className="text-micro text-foreground-quaternary">{typed.length}</span>
            </header>
            <div className={surface === 'page'
              ? 'grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3'
              : 'grid grid-cols-1 gap-2'}>
              {typed.map((asset) => (
                <StoryAssetCard
                  asset={asset}
                  key={asset.id}
                  onOpen={() => setSelectedAssetId(asset.id)}
                  onUpload={(file) => {
                    const variant = defaultStoryAssetVariant(asset)
                    if (variant) {
                      mutations.uploadAndBindImage.mutate({ assetId: asset.id, file, variantId: variant.id })
                    }
                  }}
                  onSelect={() => toggleSelectedAsset(asset.id)}
                  selected={selectedAssetIds.has(asset.id)}
                  selectionMode={selectionMode}
                  uploading={uploadingAssetId === asset.id && mutations.uploadAndBindImage.isPending}
                />
              ))}
            </div>
          </section>
        )
      })}
      {!selectedAsset && !assetsQuery.isLoading && assets.length === 0 ? (
        <p className="rounded-md border border-dashed border-input bg-surface-container-low px-3 py-6 text-center text-sm text-muted-foreground">
          {m.story_assets_empty()}
        </p>
      ) : null}

      {createOpen ? (
        <CreateStoryAssetDialog
          creating={mutations.createWithImage.isPending}
          error={mutations.createWithImage.error}
          onCreate={(input, file) => {
            mutations.createWithImage.mutate({ asset: input, ...(file ? { file } : {}) }, {
              onSuccess: ({ imageUploadError, response }) => {
                setCreateOpen(false)
                setSelectedAssetId(response.item.id)
                if (imageUploadError) {
                  toast.error(getErrorMessage(imageUploadError, m.assets_mutation_failed()))
                }
              },
            })
          }}
          onOpenChange={setCreateOpen}
        />
      ) : null}
      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setPendingDeletion(undefined)
          }
        }}
        open={Boolean(pendingDeletion)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingDeletion?.title}</AlertDialogTitle>
            <AlertDialogDescription>{pendingDeletion?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{m.story_assets_delete_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting || !pendingDeletion}
              onClick={(event) => {
                event.preventDefault()
                const assetIds = pendingDeletion?.assetIds ?? []
                mutations.removeMany.mutate(assetIds, {
                  onSuccess: () => {
                    setPendingDeletion(undefined)
                    setSelectedAssetIds(new Set())
                    setSelectionMode(false)
                    setSelectedAssetId(undefined)
                  },
                })
              }}
              variant="destructive"
            >
              {deleting ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null}
              {m.story_assets_delete_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function StoryAssetCard({
  asset,
  onOpen,
  onSelect,
  onUpload,
  selected,
  selectionMode,
  uploading,
}: {
  asset: StoryAsset
  onOpen(): void
  onSelect(): void
  onUpload(file: File): void
  selected: boolean
  selectionMode: boolean
  uploading: boolean
}) {
  const m = useMessages()
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const cover = defaultStoryAssetImage(asset)
  const defaultVariant = defaultStoryAssetVariant(asset)
  const missingCount = missingStoryAssetVariantCount(asset)
  const typeLabel = storyAssetTypeLabel(m, asset.assetType)
  return (
    <article
      className={selectionMode && selected
        ? 'group relative grid grid-cols-[5rem_minmax(0,1fr)] gap-3 rounded-md border border-primary bg-card p-3 text-left ring-1 ring-primary/20 transition'
        : 'group relative grid grid-cols-[5rem_minmax(0,1fr)] gap-3 rounded-md border border-border-subtle bg-card p-3 text-left transition-colors hover:border-border hover:bg-accent/20'}
    >
      {selectionMode ? (
        <button
          aria-label={selected ? m.story_assets_clear_selection() : m.story_assets_select_delete()}
          className={selected
            ? 'absolute right-2 top-2 z-10 grid size-6 place-items-center rounded-full bg-primary text-primary-foreground'
            : 'absolute right-2 top-2 z-10 grid size-6 place-items-center rounded-full bg-surface-container-lowest/90 text-foreground-faint ring-1 ring-border'}
          onClick={onSelect}
          type="button"
        >
          {selected ? <CheckSquare className="size-3.5" /> : <Square className="size-3.5" />}
        </button>
      ) : null}
      <StoryAssetImagePreview
        alt={`${asset.name} · ${defaultVariant?.title ?? typeLabel}`}
        compact
        emptyLabel={m.story_assets_no_image()}
        hint={m.series_studio_assets_hover_preview()}
        image={cover}
        onOpen={selectionMode ? onSelect : onOpen}
      />
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-semibold leading-5 text-foreground">{asset.name}</span>
          <Badge className="shrink-0" variant="secondary">{typeLabel}</Badge>
        </div>
        {asset.description ? (
          <p className="m-0 line-clamp-2 text-xs leading-5 text-muted-foreground">{asset.description}</p>
        ) : null}
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="truncate">{defaultVariant?.title ?? m.story_assets_variant_default()}</span>
          <span className="ml-auto shrink-0">{m.story_assets_image_count({ count: asset.images.length })}</span>
          {asset.voices.length > 0 ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Mic aria-hidden className="size-3" />
              {asset.voices.length}
            </span>
          ) : null}
        </div>
        {missingCount > 0 ? (
          <span className="text-micro text-warning">{m.story_assets_variant_missing_count({ count: missingCount })}</span>
        ) : null}
        {!selectionMode ? (
          <div className="mt-auto flex items-center gap-1">
            <Button onClick={onOpen} size="xs" type="button" variant="outline">
              {m.series_studio_assets_manage_asset()}
            </Button>
            <>
              <input
                accept="image/*"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) {
                    onUpload(file)
                  }
                  event.target.value = ''
                }}
                ref={imageInputRef}
                type="file"
              />
              <Button
                aria-label={`${m.story_assets_add_image()} · ${asset.name}`}
                className="ml-auto"
                disabled={!defaultVariant || uploading}
                onClick={() => imageInputRef.current?.click()}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                {uploading ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ImagePlus aria-hidden="true" />}
              </Button>
            </>
          </div>
        ) : null}
      </div>
    </article>
  )
}

function StoryAssetDetailPanel({
  asset,
  assets,
  mutations,
  onClose,
}: {
  asset: StoryAsset
  assets: StoryAsset[]
  mutations: ReturnType<typeof useStoryAssetMutations>
  onClose(): void
}) {
  const m = useMessages()
  const voiceInputRef = useRef<HTMLInputElement | null>(null)
  const [description, setDescription] = useState(asset.description ?? '')
  const [aliasesText, setAliasesText] = useState(asset.aliases.join(', '))
  const [mergeSourceId, setMergeSourceId] = useState('')
  const [mergeRewrites, setMergeRewrites] = useState<StoryAssetRefRewrite[]>([])
  const [selectedVariantId, setSelectedVariantId] = useState(defaultStoryAssetVariant(asset)?.id)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const panelRef = useRef<HTMLElement | null>(null)
  const style = useStyleProfile(asset.scope, undefined)
  const uploadingVoice = mutations.uploadAndBindVoice.isPending
  const mergeCandidates = assets.filter((candidate) =>
    candidate.id !== asset.id && candidate.assetType === asset.assetType)
  const identityChanged = aliasesText !== asset.aliases.join(', ') || description !== (asset.description ?? '')

  return (
    <article className="grid gap-4" ref={panelRef}>
      {/* The board's toolbar already names the asset beside the back button. */}
      <header className="flex min-w-0 items-center gap-2">
        <Badge className="shrink-0" variant="secondary">{storyAssetTypeLabel(m, asset.assetType)}</Badge>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label={m.series_studio_assets_manage_asset()} className="ml-auto" size="icon-sm" type="button" variant="ghost">
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => { mutations.remove.reset(); setDeleteOpen(true) }} variant="destructive">
              {m.series_studio_assets_delete()}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      {asset.description ? <p className="-mt-2 m-0 line-clamp-3 text-xs leading-5 text-muted-foreground">{asset.description}</p> : null}

      <StoryAssetStateEditor
        asset={asset}
        onSelectVariant={setSelectedVariantId}
        pasteEnabled
        pasteAreaRef={panelRef}
        referenceStyleRevision={assetStyleRevision(style.profile?.image)}
        selectedVariantId={selectedVariantId}
      />

      {asset.assetType === 'character' ? (
        <section className="grid gap-2 border-t border-border-subtle pt-3" aria-label={m.story_assets_voices()}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 text-xs font-medium text-foreground">{m.story_assets_voices()}</h3>
            <input
              accept="audio/*"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) mutations.uploadAndBindVoice.mutate({ assetId: asset.id, file })
                event.target.value = ''
              }}
              ref={voiceInputRef}
              type="file"
            />
            <Button disabled={uploadingVoice} onClick={() => voiceInputRef.current?.click()} size="xs" type="button" variant="ghost">
              {uploadingVoice ? <Loader2 aria-hidden className="animate-spin" /> : <Mic aria-hidden />}
              {m.story_assets_add_voice()}
            </Button>
          </div>
          {asset.voices.length ? (
            <ul className="m-0 grid list-none gap-1.5 p-0">
              {asset.voices.map((voice, index) => (
                <li className="flex min-w-0 items-center gap-2" key={voice.id}>
                  <span className="shrink-0 text-xs text-muted-foreground">{m.story_assets_voice_label({ index: index + 1 })}</span>
                  {voice.isPrimary ? <Badge variant="secondary">{m.story_assets_voice_primary()}</Badge> : null}
                  <audio className="h-8 min-w-0 flex-1" controls preload="none" src={mediaObjectContentUrl(voice.mediaObjectId)} />
                  <Button
                    aria-label={m.story_assets_remove()}
                    onClick={() => mutations.removeVoice.mutate({ assetId: asset.id, voiceId: voice.id })}
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          ) : <p className="m-0 text-xs text-muted-foreground">{m.story_assets_voices_empty()}</p>}
        </section>
      ) : null}

      <section className="grid gap-2 border-t border-border-subtle pt-3">
        <h3 className="m-0 text-xs font-medium text-foreground">{m.story_assets_identity_description()}</h3>
        <Textarea
          aria-label={m.story_assets_identity_description()}
          className="min-h-20 text-xs"
          onChange={(event) => setDescription(event.target.value)}
          placeholder={m.story_assets_description_placeholder()}
          value={description}
        />
        <label className="grid gap-1 text-xs text-muted-foreground">
          {m.story_assets_aliases()}
          <Input
            onChange={(event) => setAliasesText(event.target.value)}
            placeholder={m.story_assets_aliases_placeholder()}
            value={aliasesText}
          />
        </label>
        {identityChanged ? (
          <Button
            className="justify-self-start"
            disabled={mutations.update.isPending}
            onClick={() => mutations.update.mutate({
              assetId: asset.id,
              patch: {
                aliases: aliasesText.split(/[,，\n]/u).map((alias) => alias.trim()).filter(Boolean),
                description: description.trim() ? description.trim() : null,
              },
            })}
            size="xs"
            type="button"
            variant="outline"
          >
            {m.story_assets_save()}
          </Button>
        ) : null}
      </section>

      {mergeCandidates.length > 0 ? (
        <section className="grid gap-2 border-t border-border-subtle pt-3">
          <h3 className="m-0 text-xs font-medium text-foreground">{m.story_assets_merge_title()}</h3>
          <p className="m-0 text-xs leading-5 text-muted-foreground">{m.story_assets_merge_description()}</p>
          <div className="flex min-w-0 items-center gap-2">
            <SelectField
              aria-label={m.story_assets_merge_select()}
              className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs"
              onValueChange={(nextValue) => setMergeSourceId(nextValue)}
              value={String(mergeSourceId)}
              options={[{ value: '', label: m.story_assets_merge_select() }, ...mergeCandidates.map((candidate) => ({
                value: String(candidate.id), label: candidate.name,
              }))]}
            />
            <Button
              disabled={!mergeSourceId || mutations.merge.isPending}
              onClick={() => mutations.merge.mutate({ sourceAssetId: mergeSourceId, targetAssetId: asset.id }, {
                onSuccess: (response) => {
                  setMergeSourceId('')
                  setMergeRewrites(response.refRewrites)
                },
              })}
              size="xs"
              type="button"
              variant="destructive"
            >
              {mutations.merge.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}
              {m.story_assets_merge_confirm()}
            </Button>
          </div>
          {mergeRewrites.length > 0 ? (
            <div className="grid gap-1 rounded-md border border-warning/30 bg-warning/10 p-2 text-xs">
              <span className="font-medium text-foreground">{m.story_assets_merge_rewrites()}</span>
              {mergeRewrites.map((rewrite) => (
                <code className="break-words text-micro" key={`${rewrite.fromRefKey}:${rewrite.toRefKey}`}>
                  @{rewrite.fromRefKey} → @{rewrite.toRefKey}
                </code>
              ))}
              <span className="text-muted-foreground">{m.workflow_canvas_agent_asset_ref_rewrites_hint()}</span>
            </div>
          ) : null}
        </section>
      ) : null}

      <AlertDialog onOpenChange={setDeleteOpen} open={deleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.series_studio_assets_delete_title({ name: asset.name })}</AlertDialogTitle>
            <AlertDialogDescription>{m.series_studio_assets_delete_body()}</AlertDialogDescription>
          </AlertDialogHeader>
          {mutations.remove.error ? <p className="text-xs text-destructive" role="alert">{getErrorMessage(mutations.remove.error, m.assets_mutation_failed())}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{m.series_studio_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              disabled={mutations.remove.isPending}
              onClick={(event) => {
                event.preventDefault()
                mutations.remove.mutate(asset.id, { onSuccess: () => { setDeleteOpen(false); onClose() } })
              }}
              variant="destructive"
            >
              {m.series_studio_assets_delete()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  )
}
