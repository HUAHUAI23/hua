import { getProjectStyleProfile } from '../../api/style-profile.client'
import { assetStateDefaultImage, assetAnchorRenderKey, assetReferenceRequirements, assetReferenceRevision, assetReferencePopulation, assetStyleRevision } from '@mina/contracts/modules/story-assets'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, ImageIcon, Loader2, Minus, MoreHorizontal, Plus, Wand2 } from 'lucide-react'
import { episodeAssetStateIds, type EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import { EpisodeAssetUsageEditor } from './EpisodeAssetUsageEditor'
import { AssetDependencyNotes } from '../../../story-assets/components/asset-dependency-notes'
import { assetReferenceDependencies } from '../../../story-assets/domain/asset-dependencies'
import { StoryAssetStateEditor } from '../../../story-assets/components/story-asset-state-editor'
import type { CanvasSection } from '@mina/contracts/modules/canvas'
import { isActiveTaskStatus, type TaskDraftConfig } from '@mina/contracts/modules/tasks'
import type {
  StoryAsset,
  StoryAssetProductionRecipe,
  StoryAssetRefRewrite,
} from '@mina/contracts/modules/story-assets'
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
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@mina/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { MediaImage } from '../../../../components/media/MediaImage'
import { mediaObjectContentUrl } from '../../../../lib/media-url'
import { storyAssetInvalidationKeys } from '../../../story-assets/api/story-assets-keys'
import { updateStoryAssetProductionRecipe } from '../../../story-assets/api/story-assets.client'
import { useStoryAssetMutations } from '../../../story-assets/hooks/use-story-assets'
import { useGenerationProfileTaskDefaults } from '../../../workflow-canvas/api/use-generation-profile-defaults'
import { ManualRunChanged, manualRun } from '../../../workflow-canvas/domain/manual-run'
import { createWorkflowRun } from '../../../workflow-canvas/api/workflow-queries'
import { createSectionGroupNode, findSectionGroup } from '../../../workflow-canvas/domain/canvas-sections'
import { focusCanvasNode } from '../../../workflow-canvas/react-flow/canvas-viewport-focus'
import { useCanvasStore } from '../../../workflow-canvas/store/canvas-store'
import { useNodeRuntimeStore } from '../../../workflow-canvas/store/node-runtime-store'
import { createStoreId } from '../../../workflow-canvas/store/store-helpers'
import { exportWorkflowYjsSnapshot } from '../../../workflow-canvas/sync/yjs/yjs-snapshot'
import { getWorkflowYjsRuntimeForWorkflow } from '../../../workflow-canvas/sync/yjs/workflow-yjs-store'
import { assetRemakeNode, nextRemakePosition, remakeInputs } from '../../domain/asset-remake'

interface AssetProductionCardProps {
  asset: StoryAsset
  focused: boolean
  inEpisode: boolean
  mergeCandidates: StoryAsset[]
  episodeUsages?: EpisodeAssetUsage[] | undefined
  usageSceneKeys?: readonly string[] | undefined
  usagesPending?: boolean | undefined
  referenceStyleRevision?: string | undefined
  onUsagesChange?(usages: EpisodeAssetUsage[]): void
  /** Hands a planned view (`var_ref#renderKey`) to the generation chain. */
  onGenerateReference?(targetId: string): void
  section?: CanvasSection | undefined
  sectionTitle?: string | undefined
  workflowId: string
  onAddToEpisode(): void
  /** The asset is gone; the rail drops its focus rather than showing a ghost. */
  onDeleted?(): void
  onFocus(): void
  onRemoveFromEpisode(): void
}

const focusedCardClassName = 'flex min-w-0 flex-col gap-4'
const compactCardClassName = 'flex min-w-0 flex-col overflow-hidden rounded-md border border-border-subtle bg-card transition-colors hover:border-border'
const nameClassName = 'truncate text-sm font-semibold text-foreground'
const promptClassName = 'min-h-20 resize-none text-caption leading-5'

/**
 * One asset with the form that makes its imagery. Remaking inserts an
 * image node bound to this asset into the episode's canvas and runs
 * it: one generation path, and durable server publication writes the
 * result back onto the asset.
 */
export function AssetProductionCard({
  asset,
  focused,
  inEpisode,
  onDeleted,
  mergeCandidates,
  episodeUsages, usageSceneKeys, usagesPending, referenceStyleRevision, onUsagesChange, onGenerateReference,
  section,
  sectionTitle = 'Assets',
  workflowId,
  onAddToEpisode,
  onFocus,
  onRemoveFromEpisode,
}: AssetProductionCardProps) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const assetMutations = useStoryAssetMutations(asset.scope)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameValue, setRenameValue] = useState(asset.name)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const cardRef = useRef<HTMLElement | null>(null)
  const defaultVariant = asset.variants.find((variant) => variant.isDefault) ?? asset.variants[0]
  // The states this episode uses are exactly its usage records (or the default
  // state without any) — the same answer readiness, the AI and video use.
  const usedStateIds = inEpisode ? episodeAssetStateIds(asset, episodeUsages) : defaultVariant ? [defaultVariant.id] : []
  const usedStates = usedStateIds.flatMap(id => asset.variants.filter(variant => variant.id === id))
  const episodeVariant = usedStates[0] ?? defaultVariant
  const episodePrimaryImage = episodeVariant && assetStateDefaultImage(asset, episodeVariant)
  const initialVariant = episodeVariant ?? defaultVariant
  const [selectedVariantId, setSelectedVariantId] = useState(initialVariant?.id)
  const [descriptionText, setDescriptionText] = useState(asset.description ?? '')
  const [aliasesText, setAliasesText] = useState(asset.aliases.join(', '))
  const [mergeSourceId, setMergeSourceId] = useState('')
  const [mergePickerOpen, setMergePickerOpen] = useState(false)
  const mergeListId = useId()
  const [mergeRewrites, setMergeRewrites] = useState<StoryAssetRefRewrite[]>([])
  const resolveTaskDefaults = useGenerationProfileTaskDefaults({ workflowId })
  const selectedVariant = asset.variants.find((variant) => variant.id === selectedVariantId)
    ?? asset.variants.find((variant) => variant.isDefault)
    ?? asset.variants[0]
  // New images — uploads and this card's own generations — are the state's
  // main reference. Other planned views are generated from suggestions.
  const renderKey = assetAnchorRenderKey(asset.assetType)
  const selectedReference = selectedVariant ? assetReferenceRequirements(asset, selectedVariant).find(ref => ref.renderKey === renderKey) : undefined
  const sourceRevision = selectedVariant && assetReferenceRevision(asset, selectedVariant, renderKey)
  const targetKey = JSON.stringify([selectedVariant?.id, renderKey, sourceRevision, referenceStyleRevision])
  // The recipe follows the selected state, not the asset: a palace look
  // and a hospital look are different prompts over different base
  // images, so reading one asset-level form would show whichever state
  // was planned last. The asset-level recipe stays as the fallback for
  // assets recorded before per-state recipes; without either, the form
  // starts from the account's image defaults and the state's own
  // description, so the card is never a dead end.
  const saved = selectedVariant?.productionContext?.renderRecipes?.[renderKey] ?? selectedVariant?.productionRecipe
    ?? (selectedVariant?.isDefault === false ? undefined : asset.productionRecipe)
  const staleRecipe = !!saved && (saved.imageProfile?.sourceRevision !== sourceRevision ||
    (!!referenceStyleRevision && saved.imageProfile?.styleRevision !== referenceStyleRevision))
  const recipe = useMemo<StoryAssetProductionRecipe>(() =>
    saved && !staleRecipe ? saved : {
      referenceMediaObjectIds: saved?.referenceMediaObjectIds ?? [],
      imageProfile: { renderKey, tags: [renderKey],
        ...(selectedVariant && assetReferencePopulation(asset, selectedVariant, selectedReference) ? { population: assetReferencePopulation(asset, selectedVariant, selectedReference) } : {}),
        ...(selectedVariant ? { sourceRevision: assetReferenceRevision(asset, selectedVariant, renderKey) } : {}),
        ...(selectedReference?.description ? { description: selectedReference.description.slice(0, 4000) } : {}),
      },
      taskDraft: {
        ...resolveTaskDefaults('image_generation'),
        prompt: selectedVariant?.description
          ? `${asset.description ?? asset.name}\n${selectedVariant.description}`
          : asset.description ?? asset.name,
      },
    }, [asset, renderKey, resolveTaskDefaults, selectedVariant, selectedReference, saved, staleRecipe])
  // The edited form belongs to one state, so the draft is pinned to the
  // state it was typed for. Switching states hands the textarea that
  // state's own recipe instead of carrying the palace turnaround's
  // wording into a remake of the hospital look, and a form nobody has
  // touched follows a run that rewrote the recipe.
  const [draft, setDraft] = useState<{ value: string; targetKey?: string }>({ value: '' })
  const prompt = draft.targetKey === targetKey ? draft.value : recipe.taskDraft.prompt
  const setPrompt = (value: string): void =>
    setDraft({ value, targetKey })
  const insertPlanSubgraph = useCanvasStore((state) => state.insertPlanSubgraph)
  const hydratedWorkflowId = useCanvasStore((state) => state.hydratedWorkflowId)
  const canvasReady = hydratedWorkflowId === workflowId
  const primaryImage = selectedVariant && assetStateDefaultImage(asset, selectedVariant)
  const assetTypeLabel = asset.assetType === 'character'
    ? m.story_assets_type_character()
    : asset.assetType === 'scene'
      ? m.story_assets_type_scene()
      : m.story_assets_type_prop()
  const inheritedVariant = selectedVariant
    ? asset.variants.find((variant) => variant.id === selectedVariant.inheritsFromVariantId)
      ?? asset.variants.find((variant) => variant.isDefault)
    : undefined
  const continuityImage = primaryImage ?? (inheritedVariant && assetStateDefaultImage(asset, inheritedVariant))

  // Opening a card should show what this episode will actually use. A
  // later episode-binding change also returns the preview to that state,
  // while ordinary state-chip clicks remain safe browsing actions.
  useEffect(() => {
    setSelectedVariantId(episodeVariant?.id)
  }, [asset.id, defaultVariant?.id, episodeVariant?.id, focused])

  useEffect(() => {
    setAliasesText(asset.aliases.join(', '))
  }, [asset.aliases])

  useEffect(() => { setDescriptionText(asset.description ?? '') }, [asset.description])

  useEffect(() => {
    setMergeSourceId('')
    setMergeRewrites([])
  }, [asset.id])

  const remake = useMutation({
    mutationFn: async () => {
      if (!canvasReady || !selectedVariant) {
        throw new Error('The episode canvas is not ready yet.')
      }
      return manualRun(workflowId, 'asset:' + selectedVariant.id, async idempotencyKey => {
        const style = (await getProjectStyleProfile(asset.scope)).item
        if (recipe.imageProfile?.styleRevision && recipe.imageProfile.styleRevision !== assetStyleRevision(style?.image)) {
          throw new Error(m.series_studio_recipe_changed())
        }
        const taskPrompt = recipe.imageProfile?.styleRevision ? prompt
          : [prompt, style?.image.prompt, style?.image.negativePrompt ? `Avoid: ${style.image.negativePrompt}` : undefined].filter(Boolean).join('\n\n')
        const imageProfile = recipe.imageProfile?.styleRevision ? recipe.imageProfile
          : { ...recipe.imageProfile, renderKey, tags: [renderKey], styleRevision: assetStyleRevision(style?.image) }
        const { references, inputs } = remakeInputs(recipe.referenceMediaObjectIds, continuityImage?.mediaObjectId)
        const nodeId = 'node_' + idempotencyKey.slice('studio:'.length)
        const readCurrentNodes = () => {
          const runtime = getWorkflowYjsRuntimeForWorkflow(workflowId)
          return runtime ? exportWorkflowYjsSnapshot(runtime.y).nodes : useCanvasStore.getState().nodes
        }
        const currentNodes = readCurrentNodes()
        const previous = currentNodes.find(n => n.id === nodeId)?.data
        if (previous) {
          const previousInputs = previous.nodeType === 'image_generation'
            ? previous.mediaSlots?.inputImages?.map(slot => slot.source.type === 'media_object' ? slot.source.mediaObjectId : null) ?? [] : []
          if (previous.nodeType !== 'image_generation' || previous.config.task?.prompt !== taskPrompt ||
            previous.config.task?.model !== recipe.taskDraft.model || previous.config.task?.provider !== recipe.taskDraft.provider ||
            previous.config.assetBinding?.variantId !== selectedVariant.id ||
            previous.config.assetBinding?.profile?.sourceRevision !== sourceRevision ||
            previous.config.assetBinding?.profile?.styleRevision !== imageProfile.styleRevision ||
            previous.config.assetBinding?.request?.previousImage !== (primaryImage?.refKey ?? null) ||
            JSON.stringify(previousInputs) !== JSON.stringify(inputs)) {
            throw new ManualRunChanged(m.series_studio_check_previous())
          }
          await createWorkflowRun(workflowId, { selectedNodeId: nodeId, idempotencyKey })
          return nodeId
        }
        const existingSection = section ? findSectionGroup(currentNodes, section) : undefined
        const sectionNode = section
          ? existingSection ?? createSectionGroupNode(section, sectionTitle, currentNodes.length, currentNodes)
          : undefined
        const sectionNodeId = sectionNode?.id
        const nodesForPosition = sectionNode && !existingSection
          ? [...currentNodes, sectionNode]
          : currentNodes
        const node = assetRemakeNode({
          asset,
          createId: prefix => prefix === 'node' ? nodeId : createStoreId(prefix),
          previousImage: primaryImage?.refKey ?? null,
          parentId: sectionNodeId,
          position: nextRemakePosition(nodesForPosition, sectionNodeId, recipe.taskDraft as TaskDraftConfig),
          recipe: {
            referenceMediaObjectIds: inputs,
            taskDraft: { ...recipe.taskDraft, prompt: taskPrompt },
          },
          variantId: selectedVariant.id,
          profile: imageProfile,
          // A remake from the state's own picture is an edit the person asked for: it replaces the main image.
          replacePrimary: Boolean(primaryImage),
        })
        // Persist the edited form as this state's recipe so the next
        // remake of the same state starts where this one left off, and
        // the asset's other states keep their own forms.
        await updateStoryAssetProductionRecipe(asset.id, {
          imageProfile,
          referenceMediaObjectIds: references,
          taskDraft: { ...recipe.taskDraft, prompt: taskPrompt },
        }, selectedVariant.id, renderKey)
        insertPlanSubgraph({
          edges: [], nodes: [node],
          ...(sectionNode && !existingSection ? { sectionNode } : {}),
        })
        await createWorkflowRun(workflowId, { selectedNodeId: node.id, idempotencyKey })
        return node.id
      })
    },
    onSuccess: (nodeId) => {
      setRemakeNodeId(nodeId)
      focusCanvasNode(nodeId)
      for (const queryKey of storyAssetInvalidationKeys()) {
        void queryClient.invalidateQueries({ queryKey })
      }
    },
  })

  // The node this card planted, tracked so the button reflects the run
  // it started rather than any activity on the canvas.
  const [remakeNodeId, setRemakeNodeId] = useState<string>()
  const remakeRuntime = useNodeRuntimeStore(
    (state) => (remakeNodeId ? state.byNodeId[remakeNodeId] : undefined),
  )
  const running = remake.isPending || (remakeRuntime?.status ? isActiveTaskStatus(remakeRuntime.status) : false)
  if (!focused) {
    return (
      <article className={compactCardClassName}>
        {/* The whole card opens the asset: one target, no second "manage" button. */}
        <Button aria-label={m.series_studio_assets_open_asset({ name: asset.name })} data-asset-card={asset.id}
          className="h-auto w-full flex-col items-stretch gap-0 rounded-none p-0 text-left font-normal hover:bg-accent focus-visible:ring-inset"
          variant="ghost" onClick={onFocus}>
          <span className="flex aspect-[4/3] w-full items-center justify-center overflow-hidden border-b border-border-subtle bg-muted">
            {episodePrimaryImage ? <MediaImage alt={`${asset.name} · ${episodeVariant?.title ?? ''}`}
              className="size-full object-cover"
              source={{ media: { mediaObjectId: episodePrimaryImage.mediaObjectId, url: mediaObjectContentUrl(episodePrimaryImage.mediaObjectId) }, type: 'media' }} />
              : <span className="grid justify-items-center gap-1.5 text-xs text-muted-foreground"><ImageIcon className="size-5" aria-hidden />{m.story_assets_no_image()}</span>}
          </span>
          <span className="grid min-w-0 gap-1 px-3 py-2.5">
            <span className="flex min-w-0 items-baseline justify-between gap-2">
              <span className={nameClassName}>{asset.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{assetTypeLabel}</span>
            </span>
            <span className="truncate text-xs text-foreground-secondary">
              {usedStates.length ? usedStates.map(variant => variant.title).join('、') : m.story_assets_variant_default()}
            </span>
            <span className="truncate text-xs text-muted-foreground tabular-nums">
              {[m.series_studio_assets_state_count({ count: asset.variants.length }), m.story_assets_image_count({ count: asset.images.filter(image => image.variantId === episodeVariant?.id).length }),
                ...(inEpisode ? [] : [m.series_studio_assets_not_in_episode()])].join(' · ')}
            </span>
          </span>
        </Button>
      </article>
    )
  }

  return (
    <article className={focusedCardClassName} ref={cardRef}>
      <div className="flex items-center gap-2">
        <span className={nameClassName}>{asset.name}</span>
        <Badge variant="secondary">{assetTypeLabel}</Badge>
        {/* The extraction supplied part of this look itself; what it supplied is the tooltip. */}
        {selectedVariant?.productionContext?.assumed
          ? <Badge title={selectedVariant.productionContext.assumed} variant="outline">{m.series_studio_assets_assumed()}</Badge> : null}
        {/* Renaming and deleting live on the asset itself, beside the state and
            image editing that was already here — the whole record is editable
            by hand, not only the parts a chain happened to leave behind. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label={m.series_studio_assets_manage_asset()} className="ml-auto" size="icon-sm" type="button" variant="ghost">
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => { assetMutations.update.reset(); setRenameValue(asset.name); setRenameOpen(true) }}>
              {m.series_studio_assets_rename()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => { assetMutations.remove.reset(); setDeleteOpen(true) }} variant="destructive">
              {m.series_studio_assets_delete()}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Dialog onOpenChange={setRenameOpen} open={renameOpen}>
        <DialogContent aria-describedby={undefined} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{m.series_studio_assets_rename_title()}</DialogTitle>
          </DialogHeader>
          <Input aria-label={m.story_assets_name_placeholder()} onChange={(event) => setRenameValue(event.target.value)} value={renameValue} />
          {assetMutations.update.error ? <p className="text-xs text-destructive" role="alert">{getErrorMessage(assetMutations.update.error, m.assets_mutation_failed())}</p> : null}
          <Button
            disabled={!renameValue.trim() || assetMutations.update.isPending}
            onClick={() => {
              assetMutations.update.mutate({ assetId: asset.id, patch: { name: renameValue.trim() } },
                { onSuccess: () => setRenameOpen(false) })
            }}
            type="button"
          >
            {m.series_studio_assets_rename()}
          </Button>
        </DialogContent>
      </Dialog>
      <AlertDialog onOpenChange={setDeleteOpen} open={deleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.series_studio_assets_delete_title({ name: asset.name })}</AlertDialogTitle>
            <AlertDialogDescription>{m.series_studio_assets_delete_body()}</AlertDialogDescription>
          </AlertDialogHeader>
          {assetMutations.remove.error ? <p className="text-xs text-destructive" role="alert">{getErrorMessage(assetMutations.remove.error, m.assets_mutation_failed())}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{m.series_studio_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              disabled={assetMutations.remove.isPending}
              onClick={(event) => {
                event.preventDefault()
                assetMutations.remove.mutate(asset.id, {
                  onSuccess: () => { setDeleteOpen(false); onDeleted?.() },
                })
              }}
              variant="destructive"
            >
              {m.series_studio_assets_delete()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {asset.description ? <p className="m-0 text-xs leading-5 text-muted-foreground">{asset.description}</p> : null}
      {Object.values(assetMutations).some((mutation) => mutation.error) || remake.error ? (
        <p className="m-0 break-words text-xs text-destructive" role="alert">
          {getErrorMessage(Object.values(assetMutations).find((mutation) => mutation.error)?.error ?? remake.error, m.assets_mutation_failed())}
        </p>
      ) : null}
      <StoryAssetStateEditor
        asset={asset}
        selectedVariantId={selectedVariant?.id}
        onSelectVariant={variantId => { setSelectedVariantId(variantId); setFormOpen(false) }}
        pasteEnabled={focused}
        pasteAreaRef={cardRef}
        referenceStyleRevision={referenceStyleRevision}
        usedStateIds={inEpisode ? usedStateIds : undefined}
        {...(onGenerateReference ? { onGenerateReference } : {})}
        imageNote={selectedVariant ? <AssetDependencyNotes dependencies={assetReferenceDependencies(asset, selectedVariant, selectedReference, referenceStyleRevision)} /> : null}
        imageActions={(
          <Button aria-expanded={formOpen} onClick={() => setFormOpen(open => !open)} size="xs" type="button" variant={formOpen ? 'secondary' : 'ghost'}>
            <Wand2 aria-hidden="true" />
            {m.story_assets_image_generate()}
          </Button>
        )}
        imagePanel={formOpen ? (
          <div className="grid gap-2 rounded-md border border-border-subtle bg-background p-2">
            {staleRecipe && <p className="text-xs text-muted-foreground">{m.series_studio_recipe_changed()}</p>}
            <Textarea aria-label={m.story_assets_image_generate_prompt()} className={promptClassName} onChange={(event) => setPrompt(event.target.value)} value={prompt} />
            <div className="flex items-center justify-end gap-1">
              <Button onClick={() => setFormOpen(false)} size="xs" type="button" variant="ghost">{m.series_studio_cancel()}</Button>
              <Button disabled={running || !canvasReady} onClick={() => remake.mutate()} size="xs" type="button">
                {running ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Wand2 aria-hidden="true" />}
                {m.series_studio_assets_generate()}
              </Button>
            </div>
          </div>
        ) : null}
      />
      {inEpisode && onUsagesChange ? <EpisodeAssetUsageEditor
        key={JSON.stringify(episodeUsages ?? [])} asset={asset} usages={episodeUsages ?? []} defaultState={defaultVariant}
        episodeId={section?.episodeId} sceneKeys={usageSceneKeys}
        pending={usagesPending ?? false} onSave={onUsagesChange} /> : null}

      <section className="grid gap-2 border-t border-border-subtle pt-3">
        <h3 className="m-0 text-xs font-medium text-foreground">{m.story_assets_identity_description()}</h3>
        <Textarea aria-label={m.story_assets_description_placeholder()} onChange={(event) => setDescriptionText(event.target.value)} value={descriptionText} />
        <label className="grid gap-1 text-xs text-muted-foreground">
          {m.story_assets_aliases()}
          <Input
            onChange={(event) => setAliasesText(event.target.value)}
            placeholder={m.story_assets_aliases_placeholder()}
            value={aliasesText}
          />
        </label>
        <Button
          disabled={assetMutations.update.isPending || (aliasesText === asset.aliases.join(', ') && descriptionText === (asset.description ?? ''))}
          onClick={() => assetMutations.update.mutate({
            assetId: asset.id,
            patch: {
              aliases: aliasesText.split(/[,，\n]/u).map((alias) => alias.trim()).filter(Boolean),
              description: descriptionText.trim() || null,
            },
          })}
          size="xs"
          type="button"
          variant="outline"
        >
          {m.story_assets_save()}
        </Button>
        {mergeCandidates.length > 0 ? (
          <div className="grid gap-2 border-t border-border-subtle pt-2">
            <span className="text-xs font-medium text-foreground">{m.story_assets_merge_title()}</span>
            <Popover open={mergePickerOpen} onOpenChange={setMergePickerOpen}>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline" role="combobox" aria-label={m.story_assets_merge_select()} aria-expanded={mergePickerOpen} aria-controls={mergeListId} className="w-full min-w-0 justify-between font-normal">
                  <span className="truncate">{mergeCandidates.find(candidate => candidate.id === mergeSourceId)?.name ?? m.story_assets_merge_select()}</span><ChevronDown aria-hidden className="shrink-0" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" collisionPadding={12} className="w-(--radix-popover-trigger-width) max-w-[calc(100vw-24px)] p-0">
                <Command loop>
                  <CommandInput aria-label={m.assets_search_label()} placeholder={m.canvas_assets_search_story()} />
                  <CommandList id={mergeListId} className="max-h-60">
                    <CommandEmpty>{m.series_studio_assets_empty()}</CommandEmpty>
                    {mergeCandidates.map(candidate => <CommandItem key={candidate.id} value={candidate.id} keywords={[candidate.name, ...candidate.aliases]} onSelect={() => { setMergeSourceId(candidate.id); setMergePickerOpen(false) }}>
                      <Check aria-hidden className={mergeSourceId === candidate.id ? 'opacity-100' : 'opacity-0'} />
                      <span className="min-w-0 truncate">{candidate.name}</span>
                    </CommandItem>)}
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
            <Button
              disabled={!mergeSourceId || assetMutations.merge.isPending}
              onClick={() => assetMutations.merge.mutate({
                sourceAssetId: mergeSourceId,
                targetAssetId: asset.id,
              }, {
                onSuccess: (response) => {
                  setMergeSourceId('')
                  setMergeRewrites(response.refRewrites)
                },
              })}
              size="xs"
              type="button"
              variant="destructive"
            >
              {assetMutations.merge.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              {m.story_assets_merge_confirm()}
            </Button>
          </div>
        ) : null}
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

      <div className="flex items-center gap-2">
        <Button
          className="ml-auto"
          onClick={inEpisode ? onRemoveFromEpisode : onAddToEpisode}
          size="sm"
          variant="ghost"
        >
          {inEpisode ? <Minus aria-hidden="true" /> : <Plus aria-hidden="true" />}
          {inEpisode
            ? m.series_studio_assets_remove_from_episode()
            : m.series_studio_assets_add_to_episode()}
        </Button>
      </div>
    </article>
  )
}
