import { assetNames } from '@hua/story-assets/types'
/** Main Story Assets board panel: category filter, search, list, create/edit, soft-delete, and asset detail panel. */
import { useCallback, useMemo, useState } from 'react'
import { QueryClientProvider, useMutation, type QueryClient } from '@tanstack/react-query'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasMeta } from '@hua/canvas/types'
import type { CanvasId, ProjectId } from '@hua/ids'
import type { AssetId, AssetInput, AssetScope, AssetType, AssetView } from '@hua/story-assets/types'
import { AssetCover } from './AssetCover.tsx'
import { AssetDetailPanel } from './AssetDetailPanel.tsx'
import { AssetFormModal, type FormTargetStatus } from './AssetFormModal.tsx'
import { CopyAssetDialog } from './CopyAssetDialog.tsx'
import { DeleteAssetDialog } from './DeleteAssetDialog.tsx'
import {
  isSameAssetScope,
  resolveCanvasAssetScope,
  useCanvasScopesQuery,
  useDeleteStoryAssetMutation,
  useReservedAssetRefsQuery,
  useStoryAssetsQuery,
  useUpsertStoryAssetMutation,
  type StoryAssetsActions,
} from './queries.ts'
import {
  ASSET_TYPES,
  assetTypeLocaleKey,
  countAssetsByType,
  filterStoryAssets,
} from './ref-preview.ts'
import css from './assets.module.css'

type Translate = PropsLocale<'huaAssets'>['t']

/** Props for {@link StoryAssetsBoard}. */
export interface StoryAssetsBoardProps {
  /** Remote data accessors and event emitter. */
  readonly actions: StoryAssetsActions
  /** Shared TanStack QueryClient owned by the plugin or test. */
  readonly queryClient: QueryClient
  /** Restrict the board to the mounted canvas and use its conversation. */
  readonly drawer?: { close: () => void; insert: (item: AssetView | string) => boolean }
  /** Optional explicit scope. Defaults to the current workspace. */
  readonly scope?: AssetScope
  /** Optional explicit canvas ID for canvas image-node jump when `scope` is a project scope. */
  readonly canvasId?: CanvasId
  /** Optional asset ID opened in the detail panel initially. */
  readonly initialSelectedAssetId?: AssetId
  /** Localized message lookup. */
  readonly t: Translate
}

/**
 * Story assets board wrapped in a TanStack `QueryClientProvider`.
 * @param props - Injected actions, query client, optional scope, and translator.
 * @returns Story assets main panel.
 */
export function StoryAssetsBoard({
  actions,
  queryClient,
  scope,
  canvasId,
  drawer,
  initialSelectedAssetId,
  t,
}: StoryAssetsBoardProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <StoryAssetsBoardContent
        actions={actions}
        drawer={drawer}
        explicitCanvasId={canvasId}
        explicitScope={scope}
        initialSelectedAssetId={initialSelectedAssetId}
        t={t}
      />
    </QueryClientProvider>
  )
}

interface LockedFormTarget {
  readonly scope: AssetScope
  readonly canvasId: string | null
}

interface OpenFormState {
  readonly open: true
  readonly asset: AssetView | null
  readonly target: LockedFormTarget
}

function StoryAssetsBoardContent({
  actions,
  drawer,
  explicitCanvasId,
  explicitScope,
  initialSelectedAssetId,
  t,
}: {
  readonly actions: StoryAssetsActions
  readonly drawer: StoryAssetsBoardProps['drawer']
  readonly explicitCanvasId: CanvasId | undefined
  readonly explicitScope: AssetScope | undefined
  readonly initialSelectedAssetId: AssetId | undefined
  readonly t: Translate
}) {
  const [insertFailed, setInsertFailed] = useState(false)
  const insert = useCallback((item: AssetView | string) => { setInsertFailed(!drawer?.insert(item)) }, [drawer])
  const [selectedCanvasId, setSelectedCanvasId] = useState<string | null>(null)
  const [selectedAssetId, setSelectedAssetId] = useState<AssetId | null>(initialSelectedAssetId ?? null)
  const [typeFilter, setTypeFilter] = useState<AssetType | 'all'>('all')
  const [search, setSearch] = useState('')
  const [formState, setFormState] = useState<OpenFormState | null>(null)
  const [pendingDelete, setPendingDelete] = useState<AssetView | null>(null)
  const [pendingCopy, setPendingCopy] = useState<{ asset: AssetView; targetId: ProjectId } | null>(null)
  const [copied, setCopied] = useState<{ name: string; workspace: string } | null>(null)

  const scopesQuery = useCanvasScopesQuery(actions, explicitScope === undefined)
  const createCanvas = useMutation({
    ...(actions.createCanvas && { mutationFn: actions.createCanvas }),
    onSuccess: async canvas => {
      setSelectedCanvasId(canvas.id)
      await scopesQuery.refetch()
    },
  })
  const canvases = scopesQuery.data?.items ?? []
  const projects = scopesQuery.data?.workspaces
  const currentProjectId = scopesQuery.data?.currentProjectId
  const selectedProject = drawer ? undefined : projects?.find(item => item.projectId === (selectedCanvasId ?? currentProjectId)) ?? projects?.[0]
  const workspaceOptions = useMemo(() => {
    const counts = new Map<string, number>()
    const options = (projects ?? []).map(({ projectId, title }) => {
      const label = title === 'default-workspace' ? t('defaultWorkspace') : title
      counts.set(label, (counts.get(label) ?? 0) + 1)
      return { value: projectId, label }
    })
    return options.map((option, index) => counts.get(option.label) === 1
      ? option
      : { ...option, label: `${option.label} (${index + 1})` })
  }, [projects, t])

  const selectedCanvas: CanvasMeta | null = useMemo(() => {
    if (explicitScope !== undefined) return null
    if (drawer) return canvases.find(canvas => canvas.id === explicitCanvasId) ?? null
    if (selectedProject) return canvases.find(item => item.projectId === selectedProject.projectId) ?? null
    const first = canvases[0]
    if (!first) return null
    const matched = selectedCanvasId ? canvases.find(canvas => canvas.id === selectedCanvasId) : undefined
    return matched ?? first
  }, [canvases, drawer, explicitCanvasId, explicitScope, selectedCanvasId, selectedProject])

  const activeScope: AssetScope | null = useMemo(() => {
    if (explicitScope) return explicitScope
    if (selectedProject) return { kind: 'project', id: selectedProject.projectId }
    return selectedCanvas ? resolveCanvasAssetScope(selectedCanvas) : null
  }, [explicitScope, selectedCanvas, selectedProject])

  const activeCanvasId: CanvasId | null = useMemo(() => {
    if (explicitCanvasId) return explicitCanvasId
    if (selectedCanvas) return selectedCanvas.id
    if (activeScope?.kind === 'canvas') return activeScope.id
    return null
  }, [activeScope, explicitCanvasId, selectedCanvas])

  const assetsQuery = useStoryAssetsQuery(actions, activeScope)
  const reservedRefsQuery = useReservedAssetRefsQuery(actions, activeScope)
  const sourceId = pendingCopy?.asset.scope.id ?? selectedProject?.projectId
  const targets = workspaceOptions.filter(option => option.value !== sourceId)
  const defaultTarget = targets.find(option => option.value === currentProjectId) ?? targets[0]
  const upsertMutation = useUpsertStoryAssetMutation(actions)
  const deleteMutation = useDeleteStoryAssetMutation(actions)

  const usesReservedRefs = actions.listReservedRefs !== undefined
  const scopeDataState: 'ready' | 'loading' | 'error' = useMemo(() => {
    if (activeScope === null) return 'loading'
    if (assetsQuery.isError || (usesReservedRefs && reservedRefsQuery.isError)) return 'error'
    if (assetsQuery.isPending || (usesReservedRefs && reservedRefsQuery.isPending)) return 'loading'
    return 'ready'
  }, [activeScope, assetsQuery.isError, assetsQuery.isPending, reservedRefsQuery.isError, reservedRefsQuery.isPending, usesReservedRefs])
  const canCreate = activeScope !== null && scopeDataState === 'ready'

  const retryScopeData = useCallback((): void => {
    if (assetsQuery.isError) void assetsQuery.refetch()
    if (usesReservedRefs && reservedRefsQuery.isError) void reservedRefsQuery.refetch()
  }, [assetsQuery, reservedRefsQuery, usesReservedRefs])

  const formTargetStatus: FormTargetStatus = useMemo(() => {
    if (!formState) return 'valid'
    const { target } = formState
    if (target.canvasId === null) {
      if (explicitScope && !isSameAssetScope(explicitScope, target.scope)) return 'changed'
      return 'valid'
    }
    if (scopesQuery.isError) return 'error'
    if (scopesQuery.isPending) return 'valid'
    const currentCanvas = canvases.find(canvas => canvas.id === target.canvasId)
    if (!currentCanvas) return 'missing'
    const resolvedScope = resolveCanvasAssetScope(currentCanvas)
    if (!isSameAssetScope(resolvedScope, target.scope)) return 'changed'
    return 'valid'
  }, [canvases, explicitScope, formState, scopesQuery.isError, scopesQuery.isPending])

  const formTargetScope = formState && formTargetStatus === 'valid' ? formState.target.scope : null
  const formAssetsQuery = useStoryAssetsQuery(actions, formTargetScope)
  const formReservedRefsQuery = useReservedAssetRefsQuery(actions, formTargetScope)
  const formScopeDataState: 'ready' | 'loading' | 'error' = useMemo(() => {
    if (formTargetScope === null) return 'loading'
    if (formAssetsQuery.isError || (usesReservedRefs && formReservedRefsQuery.isError)) return 'error'
    if (formAssetsQuery.isPending || (usesReservedRefs && formReservedRefsQuery.isPending)) return 'loading'
    return 'ready'
  }, [
    formAssetsQuery.isError,
    formAssetsQuery.isPending,
    formReservedRefsQuery.isError,
    formReservedRefsQuery.isPending,
    formTargetScope,
    usesReservedRefs,
  ])

  const retryFormScopeData = useCallback((): void => {
    if (formTargetStatus === 'error') void scopesQuery.refetch()
    if (formAssetsQuery.isError) void formAssetsQuery.refetch()
    if (usesReservedRefs && formReservedRefsQuery.isError) void formReservedRefsQuery.refetch()
  }, [formAssetsQuery, formReservedRefsQuery, formTargetStatus, scopesQuery, usesReservedRefs])

  const assets = assetsQuery.data ?? []
  const { labels } = useMemo(() => assetNames(assets), [assets])
  const counts = useMemo(() => countAssetsByType(assets), [assets])
  const filteredAssets = useMemo(
    () => filterStoryAssets(assets, typeFilter, search),
    [assets, search, typeFilter],
  )
  const selectedAsset = useMemo(
    () => (selectedAssetId ? assets.find(item => item.id === selectedAssetId) ?? null : null),
    [assets, selectedAssetId],
  )
  const activeTakenRefKeys = useMemo(() => {
    const keys = new Set<string>(reservedRefsQuery.data ?? [])
    for (const asset of assets) keys.add(asset.refKey)
    return keys
  }, [assets, reservedRefsQuery.data])

  const formAssets = formAssetsQuery.data ?? []
  const openCreate = (): void => {
    if (activeScope === null || scopeDataState !== 'ready') return
    upsertMutation.reset()
    setFormState({
      open: true,
      asset: null,
      target: {
        scope: activeScope,
        canvasId: explicitScope === undefined ? (selectedCanvas?.id ?? null) : null,
      },
    })
  }

  const openEdit = useCallback((asset: AssetView, targetOverride?: LockedFormTarget): void => {
    upsertMutation.reset()
    setFormState({
      open: true,
      asset,
      target: targetOverride ?? {
        scope: asset.scope,
        canvasId: explicitScope === undefined ? (selectedCanvas?.id ?? null) : null,
      },
    })
  }, [explicitScope, selectedCanvas, upsertMutation])

  const handleEditExisting = useCallback((existing: AssetView): void => {
    openEdit(existing, formState?.target)
  }, [formState?.target, openEdit])

  const openDelete = (asset: AssetView): void => {
    deleteMutation.reset()
    setPendingDelete(asset)
  }

  const closeCopy = useCallback((): void => { setPendingCopy(null) }, [])
  const finishCopy = useCallback((name: string, workspace: string): void => {
    setPendingCopy(null)
    setCopied({ name, workspace })
  }, [])

  const closeForm = useCallback((): void => { setFormState(null) }, [])
  const handleFormSubmit = useCallback((input: AssetInput): void => {
    if (!formState || formTargetStatus !== 'valid') return
    upsertMutation.mutate({ scope: formState.target.scope, input }, {
      onSuccess: saved => {
        setFormState(null)
        if (drawer) setSelectedAssetId(saved.id)
      },
    })
  }, [drawer, formState, formTargetStatus, upsertMutation])
  const closeDelete = useCallback((): void => { setPendingDelete(null) }, [])
  const handleDeleteConfirm = useCallback((): void => {
    if (!pendingDelete) return
    const deletedId = pendingDelete.id
    deleteMutation.mutate(pendingDelete, {
      onSuccess: () => {
        setPendingDelete(null)
        if (selectedAssetId === deletedId) setSelectedAssetId(null)
      },
    })
  }, [deleteMutation, pendingDelete, selectedAssetId])

  const closeDetail = useCallback((): void => { setSelectedAssetId(null) }, [])

  const hasFilters = typeFilter !== 'all' || search.trim().length > 0
  const canOpenDetail = actions.getAsset !== undefined
  const Container = drawer ? 'div' : 'main'

  return (
    <Container className={css.board} data-testid="hua-assets-board">
      {drawer ? <header className={css.drawerHeader}>
        {selectedAsset ? <>
          <button type="button" className={css.secondaryButton} onClick={closeDetail}>{t('drawerBack')}</button>
          <button type="button" className={css.dangerGhostButton} onClick={() => { openDelete(selectedAsset) }}>{t('delete')}</button>
        </> : <>
          <h2>{t('drawerTitle')}</h2>
          {assets.length > 0 && <button type="button" className={css.primaryButton} disabled={!canCreate}
            onClick={openCreate}>{t('drawerNew')}</button>}
        </>}
        <button type="button" aria-label={t('drawerClose')} className={css.closeButton} onClick={drawer.close}>×</button>
      </header> : <header className={css.header}>
        <div className={css.titleBlock}>
          <div className={css.titleRow}>
            <h1 className={css.title}>{t('title')}</h1>
            <div className={css.counts} data-testid="hua-assets-counts">
              <span className={css.countChip}>
                {t('typeCountCharacters', { count: counts.character })}
              </span>
              <span className={css.countChip}>
                {t('typeCountScenes', { count: counts.scene })}
              </span>
              <span className={css.countChip}>
                {t('typeCountProps', { count: counts.prop })}
              </span>
            </div>
          </div>
          <p className={css.subtitle}>{t('subtitle')}</p>
        </div>

        <div className={css.headerActions}>
          {explicitScope === undefined && (projects?.length || canvases.length > 0) ? (
            <label className={css.scopeLabel}>
              <span>{t('scopeLabel')}</span>
              <select
                aria-label={t('scopeLabel')}
                className={css.scopeSelect}
                onChange={event => {
                  setSelectedCanvasId(event.currentTarget.value)
                  setSelectedAssetId(null)
                  setCopied(null)
                }}
                value={selectedProject?.projectId ?? selectedCanvas?.id ?? ''}
              >
                {projects ? workspaceOptions.map(item => <option key={item.value} value={item.value}>{item.label}</option>) : canvases.map(canvas => (
                  <option key={canvas.id} value={canvas.id}>
                    {canvas.projectId
                      ? t('scopeCanvasProject', { title: canvas.title })
                      : t('scopeCanvas', { title: canvas.title })}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {activeScope && (assets.length > 0 || assetsQuery.isError) && (
            <button className={css.primaryButton} disabled={!canCreate} onClick={openCreate} type="button">
              {t('newAsset')}
            </button>
          )}
        </div>
      </header>}

      {activeScope && !(drawer && selectedAsset) ? <div className={css.toolbar}>
        <div aria-label={t('fieldType')} className={css.filterGroup} role="tablist">
          <button
            aria-selected={typeFilter === 'all'}
            className={css.filterTab}
            onClick={() => { setTypeFilter('all') }}
            role="tab"
            type="button"
          >
            <span>{t('filterAll')}</span>
            <span className={css.filterCount}>{assets.length}</span>
          </button>
          {ASSET_TYPES.map(type => (
            <button
              aria-selected={typeFilter === type}
              className={css.filterTab}
              key={type}
              onClick={() => { setTypeFilter(type) }}
              role="tab"
              type="button"
            >
              <span>{t(assetTypeLocaleKey(type))}</span>
              <span className={css.filterCount}>{counts[type]}</span>
            </button>
          ))}
        </div>

        <div className={css.searchWrap}>
          <input
            aria-label={t('searchLabel')}
            className={css.searchInput}
            onChange={event => { setSearch(event.currentTarget.value) }}
            placeholder={t(drawer ? 'drawerSearch' : 'searchPlaceholder')}
            role="searchbox"
            type="search"
            value={search}
          />
          {search.length > 0 ? (
            <button
              aria-label={t('clearSearch')}
              className={css.searchClear}
              onClick={() => { setSearch('') }}
              type="button"
            >
              ×
            </button>
          ) : null}
        </div>
      </div> : null}

      <div className={css.workspace} data-detail-open={selectedAsset ? 'true' : 'false'}>
        <section className={css.content} hidden={!!drawer && !!selectedAsset}>
          {copied !== null && <p className={css.stateDescription} role="status">{t('copied', copied)}</p>}
          {insertFailed && <p className={css.errorText} role="alert">{t('insertError')}</p>}
          {explicitScope === undefined && scopesQuery.isPending ? (
            <div className={css.stateBox} data-testid="hua-assets-loading" role="status">
              <p className={css.stateDescription}>{t('loadingScopes')}</p>
            </div>
          ) : explicitScope === undefined && scopesQuery.isError ? (
            <div className={css.errorBox} data-testid="hua-assets-error" role="alert">
              <p className={css.errorText}>{t('scopeError')}</p>
              <button
                className={css.secondaryButton}
                onClick={() => { void scopesQuery.refetch() }}
                type="button"
              >
                {t('retry')}
              </button>
            </div>
          ) : drawer && activeScope === null ? (
            <p className={css.errorText} role="alert">{t('targetScopeMissing')}</p>
          ) : activeScope === null ? (
            <div className={css.stateBox} data-testid="hua-assets-no-scope">
              <h2 className={css.stateTitle}>{t('noScopeTitle')}</h2>
              <p className={css.stateDescription}>{t('noScopeDescription')}</p>
              {createCanvas.isError && <p className={css.errorText} role="alert">{t('createCanvasError')}</p>}
              {actions.createCanvas && (
                <button
                  className={css.primaryButton}
                  disabled={createCanvas.isPending}
                  onClick={() => { createCanvas.mutate(t('firstCanvasTitle')) }}
                  type="button"
                >
                  {t('newCanvas')}
                </button>
              )}
            </div>
          ) : assetsQuery.isPending ? (
            <div className={css.stateBox} data-testid="hua-assets-loading" role="status">
              <p className={css.stateDescription}>{t('loadingAssets')}</p>
            </div>
          ) : assetsQuery.isError ? (
            <div className={css.errorBox} data-testid="hua-assets-error" role="alert">
              <p className={css.errorText}>{t('loadError')}</p>
              <button
                className={css.secondaryButton}
                onClick={retryScopeData}
                type="button"
              >
                {t('retry')}
              </button>
            </div>
          ) : (
            <>
              {usesReservedRefs && reservedRefsQuery.isError ? (
                <div className={css.inlineErrorBanner} data-testid="hua-assets-reserved-refs-error" role="alert">
                  <p className={css.errorText}>{t('reservedRefsError')}</p>
                  <button
                    className={css.secondaryButton}
                    onClick={retryScopeData}
                    type="button"
                  >
                    {t('retry')}
                  </button>
                </div>
              ) : null}

              {assets.length === 0 ? (
                <div className={css.stateBox} data-testid="hua-assets-empty">
                  <h2 className={css.stateTitle}>{t('emptyTitle')}</h2>
                  <p className={css.stateDescription}>{t(drawer ? 'drawerEmpty' : 'emptyDescription')}</p>
                  <button className={css.primaryButton} disabled={!canCreate} onClick={openCreate} type="button">
                    {t(drawer ? 'drawerNew' : 'newAsset')}
                  </button>
                  {drawer && <button type="button" className={css.secondaryButton}
                    onClick={() => { insert(t('extractRequest')) }}>{t('extract')}</button>}
                </div>
              ) : filteredAssets.length === 0 ? (
                <div className={css.stateBox} data-testid="hua-assets-empty-filtered">
                  <h2 className={css.stateTitle}>{t('emptyFilteredTitle')}</h2>
                  <p className={css.stateDescription}>{t('emptyFilteredDescription')}</p>
                  {hasFilters ? (
                    <button
                      className={css.secondaryButton}
                      onClick={() => {
                        setTypeFilter('all')
                        setSearch('')
                      }}
                      type="button"
                    >
                      {t('clearFilters')}
                    </button>
                  ) : null}
                </div>
              ) : drawer ? (
                <ul className={css.coverGrid} data-testid="hua-assets-list">
                  {filteredAssets.map(asset => <AssetCover key={asset.id} asset={asset} actions={actions} t={t}
                    open={setSelectedAssetId} reference={insert} />)}
                </ul>
              ) : (
                <ul className={css.grid} data-testid="hua-assets-list">
                  {filteredAssets.map(asset => {
                    const isSelected = selectedAsset?.id === asset.id
                    return (
                      <li
                        className={css.card}
                        data-selected={isSelected ? 'true' : 'false'}
                        data-testid={`hua-asset-card-${asset.refKey}`}
                        key={asset.id}
                      >
                        <div className={css.cardTop}>
                          <div className={css.badgeRow}>
                            <span className={css.typeBadge}>{t(assetTypeLocaleKey(asset.type))}</span>
                            {asset.origin.author === 'agent' ? (
                              <span className={css.originBadge}>{t('originAgent')}</span>
                            ) : null}
                          </div>
                          <code className={css.refBadge} title={`@${labels.get(asset.refKey)}`}>@{labels.get(asset.refKey)}</code>
                        </div>

                        {canOpenDetail ? (
                          <button
                            className={css.cardSelectBody}
                            onClick={() => { setSelectedAssetId(asset.id) }}
                            type="button"
                          >
                            <h2 className={css.cardName} title={asset.name}>
                              {asset.name}
                            </h2>
                            {asset.description ? (
                              <p className={css.cardDescription}>{asset.description}</p>
                            ) : (
                              <p className={css.cardDescriptionEmpty}>{t('noDescription')}</p>
                            )}
                          </button>
                        ) : (
                          <>
                            <h2 className={css.cardName} title={asset.name}>
                              {asset.name}
                            </h2>
                            {asset.description ? (
                              <p className={css.cardDescription}>{asset.description}</p>
                            ) : (
                              <p className={css.cardDescriptionEmpty}>{t('noDescription')}</p>
                            )}
                          </>
                        )}

                        <div className={css.cardFooter}>
                          {canOpenDetail ? (
                            <button
                              className={css.cardActionButton}
                              data-testid={`hua-asset-detail-btn-${asset.refKey}`}
                              onClick={() => { setSelectedAssetId(asset.id) }}
                              type="button"
                            >
                              {t('openDetail')}
                            </button>
                          ) : null}
                          {actions.copyAsset && selectedProject && defaultTarget ? (
                            <button
                              className={css.cardActionButton}
                              onClick={() => {
                                setCopied(null)
                                setPendingCopy({ asset, targetId: defaultTarget.value })
                              }}
                              type="button"
                            >
                              {t('copyToWorkspace')}
                            </button>
                          ) : null}
                          <button
                            className={css.cardActionButton}
                            onClick={() => { openEdit(asset) }}
                            type="button"
                          >
                            {t('edit')}
                          </button>
                          <button
                            className={css.dangerGhostButton}
                            onClick={() => { openDelete(asset) }}
                            type="button"
                          >
                            {t('delete')}
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </>
          )}
        </section>

        {selectedAsset && canOpenDetail ? (
          <AssetDetailPanel
            actions={actions}
            activeCanvasId={activeCanvasId}
            asset={selectedAsset}
            label={labels.get(selectedAsset.refKey) ?? selectedAsset.name}
            onClose={closeDetail}
            onEditAsset={openEdit}
            t={t}
            takenRefKeys={activeTakenRefKeys}
          />
        ) : null}
      </div>

      {formState?.open ? (
        <AssetFormModal
          asset={formState.asset}
          error={upsertMutation.error}
          existingAssets={formAssets}
          key={formState.asset?.id ?? `create:${formState.target.scope.kind}:${formState.target.scope.id}`}
          onClose={closeForm}
          onEditExisting={handleEditExisting}
          onRetryScopeData={retryFormScopeData}
          onSubmit={handleFormSubmit}
          scopeDataState={formScopeDataState}
          submitting={upsertMutation.isPending}
          t={t}
          targetStatus={formTargetStatus}
        />
      ) : null}

      {pendingCopy ? (
        <CopyAssetDialog
          asset={pendingCopy.asset}
          actions={actions}
          initialTargetId={pendingCopy.targetId}
          targets={targets}
          onClose={closeCopy}
          onCopied={finishCopy}
          t={t}
        />
      ) : null}

      {pendingDelete ? (
        <DeleteAssetDialog
          asset={pendingDelete}
          label={labels.get(pendingDelete.refKey) ?? pendingDelete.name}
          deleting={deleteMutation.isPending}
          error={deleteMutation.error}
          onClose={closeDelete}
          onConfirm={handleDeleteConfirm}
          t={t}
        />
      ) : null}
    </Container>
  )
}
