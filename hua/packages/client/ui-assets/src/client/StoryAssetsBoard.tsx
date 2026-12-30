import { assetNames } from '@hua/story-assets/types'
/** Main Story Assets board panel: category filter, search, list, create/edit, soft-delete, and asset detail panel. */
import { useCallback, useMemo, useState } from 'react'
import { QueryClientProvider, useMutation, useQuery, type QueryClient } from '@tanstack/react-query'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasAssetLinks } from '@hua/ui-layout/client'
import type { CanvasMeta } from '@hua/canvas/types'
import type { CanvasId } from '@hua/ids'
import type { AssetId, AssetInput, AssetScope, AssetType, AssetView } from '@hua/story-assets/types'
import {
  IconFolderOpenOutlineRegular, IconSearchOutlineRegular, IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, CloseButton, EmptyState } from '@hua/ui-kit/client'
import { AssetCover } from './AssetCover.tsx'
import { AssetDetailPanel } from './AssetDetailPanel.tsx'
import { AssetFormModal, type FormTargetStatus } from './AssetFormModal.tsx'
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
  readonly drawer?: { assetLinks?: CanvasAssetLinks | undefined; close: () => void; insert: (item: AssetView | string) => boolean }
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
  const selectedProject = drawer ? undefined : projects?.find(item => item.projectId === (selectedCanvasId ?? scopesQuery.data?.currentProjectId))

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
  const showGuide = !!drawer && (assets.length === 0 || (typeFilter !== 'all' && !counts[typeFilter]))
  const checksScript = showGuide && !!selectedCanvas && !!actions.hasScript
  const script = useQuery({
    queryKey: ['hua', 'story-assets', 'script', selectedCanvas?.id, selectedCanvas?.projectId],
    enabled: checksScript,
    queryFn: () => selectedCanvas && actions.hasScript ? actions.hasScript(selectedCanvas) : false,
    staleTime: 0,
  })
  const selectedAsset = useMemo(
    () => (selectedAssetId ? assets.find(item => item.id === selectedAssetId) ?? null : null),
    [assets, selectedAssetId],
  )
  const formAssets = formAssetsQuery.data ?? []
  const openCreate = useCallback((): void => {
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
  }, [activeScope, scopeDataState, upsertMutation, explicitScope, selectedCanvas])
  const extractAssets = useCallback(() => { insert(t('extractRequest')) }, [insert, t])
  const startCanvas = useCallback(() => { createCanvas.mutate(t('firstCanvasTitle')) }, [createCanvas, t])
  const clearFilters = useCallback(() => {
    setTypeFilter('all')
    setSearch('')
  }, [])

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

  const openDelete = useCallback((asset: AssetView): void => {
    deleteMutation.reset()
    setPendingDelete(asset)
  }, [deleteMutation])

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
  // 引导里只放一个主操作，另一条添加路径放在抽屉标题栏。
  const guideShown = showGuide && activeScope !== null && assetsQuery.isSuccess
  // 剧本检查返回前不显示这两个按钮，避免主次互换时点到另一个操作。
  const pathsReady = !checksScript || script.isFetchedAfterMount
  const [guideAction, headerAction] = script.data
    ? ['extract', 'manualCreate'] as const : ['manualCreate', 'extract'] as const
  const addButton = (action: 'extract' | 'manualCreate', variant: 'primary' | 'ghost') =>
    <Button key={action} variant={variant} disabled={action === 'manualCreate' && !canCreate}
      onClick={action === 'manualCreate' ? openCreate : extractAssets}>
      {t(action)}
    </Button>

  const Container = drawer ? 'div' : 'main'

  return (
    <Container className={css.board} data-testid="hua-assets-board">
      {drawer ? !selectedAsset && <header className={css.drawerHeader}>
        <h2>{t('drawerTitle')}</h2>
        {!guideShown && assets.length > 0 && <button type="button" className={css.primaryButton} disabled={!canCreate}
          onClick={openCreate}>{t('drawerNew')}</button>}
        <CloseButton label={t('drawerClose')} onClick={drawer.close} />
        {guideShown && pathsReady && <div className={css.drawerAlternative}>{addButton(headerAction, 'ghost')}</div>}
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
                }}
                value={selectedProject?.projectId ?? selectedCanvas?.id ?? ''}
              >
                {projects ? projects.map(item => <option key={item.projectId} value={item.projectId}>{item.title === 'default-workspace' ? t('defaultWorkspace') : item.title}</option>) : canvases.map(canvas => (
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

      {activeScope && (!drawer || (!selectedAsset && assets.length > 0)) ? <div className={css.toolbar}>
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
        <div aria-label={t('fieldType')} className={css.filterGroup} role="tablist">
          <button
            aria-selected={typeFilter === 'all'}
            className={css.filterTab}
            onClick={() => { setTypeFilter('all') }}
            role="tab"
            type="button"
          >
            <span>{t('filterAll')}</span>
            {!drawer && <span className={css.filterCount}>{assets.length}</span>}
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
              {!drawer && <span className={css.filterCount}>{counts[type]}</span>}
            </button>
          ))}
        </div>
      </div> : null}

      <div className={css.workspace} data-detail-open={selectedAsset ? 'true' : 'false'}>
        <section className={css.content} hidden={!!drawer && !!selectedAsset}>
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
            <EmptyState testId="hua-assets-no-scope" icon={<IconFolderOpenOutlineRegular />}
              title={t('noScopeTitle')} description={t('noScopeDescription')}
              action={actions.createCanvas && <>
                {createCanvas.isError && <p className={css.errorText} role="alert">{t('createCanvasError')}</p>}
                <Button variant="primary" busy={createCanvas.isPending}
                  onClick={startCanvas}>{t('newCanvas')}</Button>
              </>} />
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

              {showGuide ? (
                <EmptyState testId={assets.length ? 'hua-assets-empty-filtered' : 'hua-assets-empty'} icon={<IconUsersOutlineRegular />}
                  title={t(typeFilter === 'all' ? 'emptyTitle' : ({
                    character: 'emptyCharacter', scene: 'emptyScene', prop: 'emptyProp',
                  } as const)[typeFilter])}
                  description={t('drawerEmpty')}
                  action={<>
                    {pathsReady && addButton(guideAction, 'primary')}
                    {script.isError && <p role="alert">{t('scriptCheckFailed')} <button type="button" className={css.secondaryButton}
                      onClick={() => { void script.refetch() }}>{t('retry')}</button></p>}
                  </>} />
              ) : assets.length === 0 ? (
                <EmptyState testId="hua-assets-empty" icon={<IconUsersOutlineRegular />}
                  title={t('emptyTitle')} description={t('emptyDescription')}
                  action={<Button variant="primary" disabled={!canCreate} onClick={openCreate}>{t('newAsset')}</Button>} />
              ) : filteredAssets.length === 0 ? (
                <EmptyState testId="hua-assets-empty-filtered" icon={<IconSearchOutlineRegular />}
                  title={t('emptyFilteredTitle')} description={t('emptyFilteredDescription')}
                  action={hasFilters ? <Button onClick={clearFilters}>{t('clearFilters')}</Button> : undefined} />
              ) : drawer ? (
                <ul className={css.coverGrid} data-testid="hua-assets-list">
                  {filteredAssets.map(asset => <AssetCover key={asset.id} asset={asset} actions={actions} t={t}
                    links={selectedAsset ? undefined : drawer.assetLinks} canvasId={activeCanvasId} open={setSelectedAssetId} reference={insert} />)}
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
            key={selectedAsset.id}
            assets={assets}
            links={drawer?.assetLinks}
            closeDrawer={drawer?.close}
            onDeleteAsset={openDelete}
            onClose={closeDetail}
            onEditAsset={openEdit}
            t={t}
          />
        ) : null}
      </div>

      {formState?.open ? (
        <AssetFormModal
          asset={formState.asset}
          {...(drawer && typeFilter !== 'all' && { initialType: typeFilter })}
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
