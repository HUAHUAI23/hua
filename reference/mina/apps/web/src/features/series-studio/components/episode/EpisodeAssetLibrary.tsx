import { assetStyleRevision } from '@mina/contracts/modules/story-assets'
import { useStyleProfile } from '../../hooks/use-style-profile'
import { episodeAssetReferenceGaps, episodeAssetReferenceIssues } from '../../domain/episode-asset-readiness'
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, PanelLeftClose, Plus, Search } from 'lucide-react'
import type { CanvasSection } from '@mina/contracts/modules/canvas'
import type { AssetScope, StoryAsset } from '@mina/contracts/modules/story-assets'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { CreateStoryAssetDialog } from '../../../story-assets/components/create-story-asset-dialog'
import { useStoryAssetMutations, useStoryAssets } from '../../../story-assets/hooks/use-story-assets'
import { useEpisodeAssetMutations, useEpisodeAssets } from '../../hooks/use-episode-assets'
import { AssetProductionCard } from './AssetProductionCard'

interface EpisodeAssetLibraryProps {
  episodeId: string
  onClose(): void
  onGenerateMissingAssets(targetIds: string[]): void
  projectId: string
  scope: AssetScope
  workflowId: string
}

const railClassName = 'flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-border bg-background shadow-floating'
const headerClassName = 'flex h-10 flex-none items-center gap-2 border-b border-border px-2'
const bodyClassName = 'min-h-0 flex-1 overflow-y-auto p-3'
const segmentedClassName = 'flex items-center gap-0.5 rounded-md bg-muted p-0.5'
// Two image cards per row at the rail's default width; one when it is dragged narrow.
const gridClassName = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] items-start gap-2.5'
const emptyClassName = 'rounded-md border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground'

const segmentClassName = (active: boolean): string =>
  active
    ? 'rounded-md bg-background px-2 py-1 text-xs font-medium text-foreground'
    : 'rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground'

/**
 * The asset rail beside the episode's asset canvas. Assets
 * belong to the project and are shared by every episode, so this lists
 * the ones this episode uses and switches to the whole library on
 * demand — the same character, one record, two readings. Remaking one
 * plants a node in the canvas section behind it, which is where the
 * work happens.
 */
export function EpisodeAssetLibrary({
  episodeId,
  onClose,
  onGenerateMissingAssets,
  projectId,
  scope,
  workflowId,
}: EpisodeAssetLibraryProps) {
  const m = useMessages()
  const [showAll, setShowAll] = useState(false)
  const [search, setSearch] = useState('')
  const [assetType, setAssetType] = useState<StoryAsset['assetType'] | 'all'>('all')
  const [focusedAssetId, setFocusedAssetId] = useState<string>()
  // The list unmounts while a detail is open: return to the card by asset id, not by element.
  const [returnToAssetId, setReturnToAssetId] = useState<string>()
  const [createOpen, setCreateOpen] = useState(false)
  const [createNotice, setCreateNotice] = useState<string>()
  const assetMutations = useStoryAssetMutations(scope)
  const episodeAssetsQuery = useEpisodeAssets(episodeId)
  const allAssetsQuery = useStoryAssets(scope)
  const style = useStyleProfile(scope, undefined)
  const referenceStyleRevision = assetStyleRevision(style.profile?.image)
  const membership = useEpisodeAssetMutations(episodeId, projectId)

  const episodeAssetIds = useMemo(
    () => new Set((episodeAssetsQuery.data ?? []).map((item) => item.asset.id)),
    [episodeAssetsQuery.data],
  )
  const allAssets = useMemo<StoryAsset[]>(() => allAssetsQuery.data ?? [], [allAssetsQuery.data])
  const episodeItemsByAssetId = useMemo(
    () => new Map((episodeAssetsQuery.data ?? []).map((item) => [item.asset.id, item])),
    [episodeAssetsQuery.data],
  )
  const usageSceneKeys = useMemo(() => [...new Set((episodeAssetsQuery.data ?? [])
    .flatMap(item => item.usages?.flatMap(usage => usage.segmentKey ? [usage.segmentKey] : []) ?? []))], [episodeAssetsQuery.data])
  const referenceGaps = useMemo(() => episodeAssetReferenceGaps(episodeAssetsQuery.data ?? [], referenceStyleRevision), [episodeAssetsQuery.data, referenceStyleRevision])
  const referenceIssues = episodeAssetReferenceIssues(episodeAssetsQuery.data ?? [], referenceStyleRevision).filter(issue => issue.kind !== 'missing_image')
  const missingEpisodeStateRefs = referenceGaps.map(gap => gap.targetId)
  const visibleAssets = showAll
    ? allAssets
    : (episodeAssetsQuery.data ?? []).map((item) => item.asset)
  const focusedAsset = visibleAssets.find((asset) => asset.id === focusedAssetId)
  const query = search.trim().toLocaleLowerCase()
  const displayedAssets = visibleAssets.filter(asset =>
    (assetType === 'all' || asset.assetType === assetType) && [asset.name, ...asset.aliases, asset.description ?? '', ...asset.variants.map(variant => `${variant.title} ${variant.description ?? ''}`)].join(' ').toLocaleLowerCase().includes(query))
  const section = useMemo<CanvasSection>(() => ({ episodeId, kind: 'episode_assets' }), [episodeId])
  const categories = [
    { type: 'character', label: m.story_assets_type_character() },
    { type: 'scene', label: m.story_assets_type_scene() },
    { type: 'prop', label: m.story_assets_type_prop() },
  ] as const

  const renderAsset = (asset: StoryAsset, focused: boolean) => (
    <AssetProductionCard
      asset={asset}
      episodeUsages={episodeItemsByAssetId.get(asset.id)?.usages}
      usageSceneKeys={usageSceneKeys}
      usagesPending={membership.setUsages.isPending}
      referenceStyleRevision={referenceStyleRevision}
      onUsagesChange={usages => membership.setUsages.mutate({ assetId: asset.id, usages })}
      onGenerateReference={targetId => onGenerateMissingAssets([targetId])}
      focused={focused}
      inEpisode={episodeAssetIds.has(asset.id)}
      key={asset.id}
      mergeCandidates={allAssets.filter((candidate) =>
        candidate.id !== asset.id && candidate.assetType === asset.assetType)}
      onAddToEpisode={() => membership.add.mutate(asset.id)}
      onDeleted={() => setFocusedAssetId(undefined)}
      onFocus={() => setFocusedAssetId(asset.id)}
      onRemoveFromEpisode={() => membership.remove.mutate(asset.id)}
      section={section}
      sectionTitle={m.workflow_canvas_section_episode_assets()}
      workflowId={workflowId}
    />
  )

  const scopeControl = (
    <div className={segmentedClassName} role="group" aria-label={m.series_studio_assets_scope_label()}>
      <Button aria-pressed={!showAll} className={segmentClassName(!showAll)} onClick={() => setShowAll(false)} size="xs" variant="ghost" type="button">
        {m.series_studio_assets_scope_episode({ count: episodeAssetIds.size })}
      </Button>
      <Button aria-pressed={showAll} className={segmentClassName(showAll)} onClick={() => setShowAll(true)} size="xs" variant="ghost" type="button">
        {m.series_studio_assets_scope_all({ count: allAssets.length })}
      </Button>
    </div>
  )
  const typeControl = (
    <div className={segmentedClassName} role="group" aria-label={m.series_studio_assets_type_filter()}>
      <Button aria-pressed={assetType === 'all'} className={segmentClassName(assetType === 'all')} onClick={() => setAssetType('all')} size="xs" variant="ghost" type="button">
        {m.series_studio_assets_type_all()}
      </Button>
      {categories.map(category => <Button key={category.type} aria-pressed={assetType === category.type} className={segmentClassName(assetType === category.type)}
        onClick={() => setAssetType(category.type)} size="xs" variant="ghost" type="button">
        {category.label}
        <span className="tabular-nums text-muted-foreground">{visibleAssets.filter(asset => asset.assetType === category.type).length}</span>
      </Button>)}
    </div>
  )
  const mutationError = createNotice || membership.add.error || membership.remove.error || membership.setUsages.error ? (
    <p className="mb-3 break-words text-xs text-destructive" role="alert">
      {createNotice ?? getErrorMessage(membership.add.error ?? membership.remove.error ?? membership.setUsages.error, m.assets_mutation_failed())}
    </p>
  ) : null
  const closeDetail = () => {
    setReturnToAssetId(focusedAssetId)
    setFocusedAssetId(undefined)
  }
  // Back to the card that opened the detail, so a keyboard user keeps their place in the list.
  useEffect(() => {
    if (focusedAsset || !returnToAssetId) return
    document.querySelector<HTMLElement>(`[data-asset-card="${CSS.escape(returnToAssetId)}"]`)?.focus()
    setReturnToAssetId(undefined)
  }, [focusedAsset, returnToAssetId])

  return (
    <aside className={railClassName}>
      {focusedAsset ? (
        // The detail opens in place: the canvas stays beside it, so a reference generated here
        // appears as a node you can watch, and back returns to the same list.
        <div className={headerClassName}>
          {/* The asset's own header (name, type, its menu) follows below; this row only leads back. */}
          <Button aria-label={m.series_studio_assets_back_to_list()} onClick={closeDetail} size="sm" type="button" variant="ghost" className="px-2 text-muted-foreground hover:text-foreground">
            <ArrowLeft aria-hidden="true" />
            {m.series_studio_assets_library()}
          </Button>
          <Button aria-label={m.series_studio_assets_library_close()} className="ml-auto" onClick={onClose} size="icon-sm" variant="ghost">
            <PanelLeftClose aria-hidden="true" />
          </Button>
        </div>
      ) : (
        <>
          <div className={headerClassName}>
            {scopeControl}
            <div className="ml-auto flex items-center gap-1">
              {/* Assets are written by the extraction chain and by hand, in the same place: someone
                  who already knows the character should not have to ask a model for it. */}
              <HoverTooltip label={m.series_studio_assets_create()} side="bottom">
                <Button aria-label={m.series_studio_assets_create()} disabled={assetMutations.createWithImage.isPending || membership.add.isPending} onClick={() => { assetMutations.createWithImage.reset(); setCreateNotice(undefined); setCreateOpen(true) }} size="icon-sm" type="button" variant="ghost">
                  <Plus aria-hidden="true" />
                </Button>
              </HoverTooltip>
              <Button aria-label={m.series_studio_assets_library_close()} onClick={onClose} size="icon-sm" variant="ghost">
                <PanelLeftClose aria-hidden="true" />
              </Button>
            </div>
          </div>
          <div className="grid flex-none gap-2 border-b border-border px-3 py-2">
            <div className="relative">
              <Search aria-hidden className="pointer-events-none absolute left-2 top-2 size-4 text-muted-foreground" />
              <Input aria-label={m.assets_search_label()} placeholder={m.canvas_assets_search_story()} className="pl-8" value={search} onChange={event => setSearch(event.target.value)} />
            </div>
            {typeControl}
          </div>
        </>
      )}
      <div className={bodyClassName}>
        {mutationError}
        {focusedAsset ? <>
          {referenceIssues.filter(issue => issue.assetId === focusedAsset.id).map((issue, index) => (
            <p key={`${issue.variantId}:${index}`} className="mb-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground-secondary">
              {issue.title} · {issue.kind === 'missing_state' ? m.story_assets_missing_state() : m.story_assets_image_review_required()}
            </p>
          ))}
          {renderAsset(focusedAsset, true)}
        </> : <>
          {referenceIssues.map((issue, index) => (
            <div key={`${issue.assetId}:${issue.variantId}:${index}`} className="mb-2 flex items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground-secondary">
              <span className="min-w-0">{issue.title} · {issue.kind === 'missing_state' ? m.story_assets_missing_state() : m.story_assets_image_review_required()}</span>
              <Button size="xs" variant="ghost" onClick={() => setFocusedAssetId(issue.assetId)}>{m.series_studio_assets_manage_asset()}</Button>
            </div>
          ))}
          {missingEpisodeStateRefs.length > 0 ? (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground-secondary">
              <span title={referenceGaps.map(gap => gap.title).join("\n")}>{m.series_studio_episode_variant_missing_summary({ count: missingEpisodeStateRefs.length })}</span>
              <HoverTooltip label={m.series_studio_episode_variant_plan_hint()} side="bottom">
                <Button aria-label={m.series_studio_episode_variant_plan_missing()} onClick={() => onGenerateMissingAssets(missingEpisodeStateRefs)} size="xs" type="button" variant="outline">
                  {m.series_studio_episode_variant_plan_missing()}
                </Button>
              </HoverTooltip>
            </div>
          ) : null}
          {displayedAssets.length === 0 ? (
            <p className={emptyClassName}>{m.series_studio_assets_empty()}</p>
          ) : (
            <section aria-label={m.series_studio_assets_library()} className={gridClassName}>
              {displayedAssets.map(asset => renderAsset(asset, false))}
            </section>
          )}
        </>}
      </div>
      {createOpen ? (
        <CreateStoryAssetDialog
          creating={assetMutations.createWithImage.isPending || membership.add.isPending}
          error={assetMutations.createWithImage.error}
          onCreate={async (input, file) => {
            try {
              const { response, imageUploadError } = await assetMutations.createWithImage.mutateAsync({ asset: input, ...(file ? { file } : {}) })
              if (imageUploadError) setCreateNotice(getErrorMessage(imageUploadError, m.assets_mutation_failed()))
              try {
                await membership.add.mutateAsync(response.item.id)
              } catch {
                // Keep the durable asset visible so retrying only adds its membership.
                setShowAll(true)
              }
              setFocusedAssetId(response.item.id)
              setCreateOpen(false)
            } catch {
              // The creation dialog displays the mutation error and keeps the draft.
            }
          }}
          onOpenChange={(open) => {
            if (!assetMutations.createWithImage.isPending && !membership.add.isPending) setCreateOpen(open)
          }}
        />
      ) : null}
    </aside>
  )
}
