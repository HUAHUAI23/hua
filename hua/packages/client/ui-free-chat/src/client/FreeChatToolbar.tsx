/** Composer toolbar controls for binding a local knowledge base and prompt preset to the active session. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { FreeChatBinding, PresetSelection } from '@hua/free-chat/types'
import type { Collection, CollectionId, ImportRequest, ImportResult } from '@hua/knowledge/types'
import type {
  PromptPreset,
  PromptPresetId,
  PromptPresetInput,
  PromptPresetPatch,
} from '@hua/prompt-presets/types'
import { errorMessage } from './domain.ts'
import styles from './free-chat.module.css'
import { BookIcon, KnowledgePicker, KnowledgePopoverContent } from './KnowledgePicker.tsx'
import { PopoverPortal } from './PopoverPortal.tsx'
import { PresetManagerModal } from './PresetManagerModal.tsx'
import { PresetPicker, PresetPopoverContent, SparkleIcon } from './PresetPicker.tsx'
import type { FreeChatToolbarActions, FreeChatTranslator } from './types.ts'

/** Responsive display density for the free-chat composer toolbar. */
export type FreeChatToolbarDensity = 'full' | 'icon' | 'more'

/** Composer row inner width at or below which toolbar triggers collapse to icon-only. */
export const TOOLBAR_ICON_ROW_MAX_WIDTH = 460
/** Width reserved for two 28px icon-only triggers plus the 4px gap between them. */
export const TOOLBAR_ICON_MIN_WIDTH = 60
/** Conservative width for expanded triggers before first full measurement. */
export const TOOLBAR_FULL_FALLBACK_WIDTH = 168

/**
 * Determine toolbar density from the enclosing composer row width and remaining space.
 * @param rowInnerWidth - Inner width of the enclosing composer control row in px.
 * @param availableWidth - Remaining width available to the toolbar on one row in px.
 * @param fullWidth - Measured natural width of the expanded toolbar in px (0 if unknown).
 * @returns Density mode: full labels, icon-only triggers, or overflow "More" menu.
 */
export function resolveToolbarDensity(
  rowInnerWidth: number,
  availableWidth: number,
  fullWidth: number,
): FreeChatToolbarDensity {
  if (rowInnerWidth <= 0 || !Number.isFinite(rowInnerWidth)) return 'full'
  if (availableWidth < TOOLBAR_ICON_MIN_WIDTH) return 'more'
  const neededFull = fullWidth > 0 ? fullWidth : TOOLBAR_FULL_FALLBACK_WIDTH
  if (rowInnerWidth <= TOOLBAR_ICON_ROW_MAX_WIDTH || availableWidth < neededFull) return 'icon'
  return 'full'
}

function findComposerRow(toolbar: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = toolbar.parentElement
  while (node) {
    if (node.parentElement?.hasAttribute('data-composer-card')) return node
    node = node.parentElement
  }
  return toolbar.parentElement
}

function measureAvailableWidth(toolbar: HTMLElement, row: HTMLElement): { rowInner: number; available: number } {
  const rowStyle = getComputedStyle(row)
  const rowInner = row.getBoundingClientRect().width
    - (parseFloat(rowStyle.paddingLeft) || 0)
    - (parseFloat(rowStyle.paddingRight) || 0)
  if (rowInner <= 0) return { rowInner: 0, available: 0 }

  let used = 0
  const rowGap = parseFloat(rowStyle.columnGap) || 0
  const rowChildren = Array.from(row.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && !child.hidden,
  )
  let visibleRowCount = 0
  for (const child of rowChildren) {
    const width = child.getBoundingClientRect().width
    if (width <= 0) continue
    visibleRowCount += 1
    if (!child.contains(toolbar)) used += width
  }
  used += Math.max(0, visibleRowCount - 1) * rowGap

  const tools = toolbar.parentElement
  if (tools && tools !== row) {
    const toolsStyle = getComputedStyle(tools)
    const toolsGap = parseFloat(toolsStyle.columnGap) || 0
    const toolsChildren = Array.from(tools.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && !child.hidden,
    )
    let visibleToolsCount = 0
    for (const child of toolsChildren) {
      const width = child === toolbar ? TOOLBAR_ICON_MIN_WIDTH : child.getBoundingClientRect().width
      if (width <= 0) continue
      visibleToolsCount += 1
      if (child !== toolbar) used += width
    }
    used += Math.max(0, visibleToolsCount - 1) * toolsGap
  }

  return { rowInner, available: Math.max(0, rowInner - used) }
}

function MoreIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.2" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.8" cy="8" r="1.25" />
    </svg>
  )
}

/** Props for {@link FreeChatToolbar}. */
export interface FreeChatToolbarProps {
  readonly sessionId: SessionId
  readonly actions: FreeChatToolbarActions
  readonly t: FreeChatTranslator
}

const EMPTY_BINDING: FreeChatBinding = { collectionId: null, preset: null }

/**
 * Compact composer toolbar cluster providing knowledge base selection/import and prompt preset controls.
 * @param props - Active session id, Host service actions, and localized translator.
 * @returns Toolbar controls and portal overlays.
 */
export function FreeChatToolbar({ sessionId, actions, t }: FreeChatToolbarProps) {
  const [binding, setBinding] = useState<FreeChatBinding>(EMPTY_BINDING)
  const [collections, setCollections] = useState<readonly Collection[]>([])
  const [collectionsLoading, setCollectionsLoading] = useState(true)
  const [collectionsError, setCollectionsError] = useState<string | null>(null)

  const [presets, setPresets] = useState<readonly PromptPreset[]>([])
  const [presetsLoading, setPresetsLoading] = useState(true)
  const [presetsError, setPresetsError] = useState<string | null>(null)

  const [busy, setBusy] = useState(false)
  const [openMenu, setOpenMenu] = useState<'none' | 'knowledge' | 'preset' | 'more'>('none')
  const [managerOpen, setManagerOpen] = useState(false)
  const [density, setDensity] = useState<FreeChatToolbarDensity>('full')
  const toolbarRef = useRef<HTMLDivElement>(null)
  const moreAnchorRef = useRef<HTMLButtonElement>(null)
  const fullWidthRef = useRef(0)
  const densityRef = useRef<FreeChatToolbarDensity>('full')
  densityRef.current = density

  const loadCollections = useCallback(async () => {
    setCollectionsLoading(true)
    setCollectionsError(null)
    try {
      const list = await actions.listCollections()
      setCollections(list)
    } catch (err) {
      setCollectionsError(errorMessage(err, t('actionFailed')))
    } finally {
      setCollectionsLoading(false)
    }
  }, [actions, t])

  const loadPresets = useCallback(async () => {
    setPresetsLoading(true)
    setPresetsError(null)
    try {
      const list = await actions.listPresets()
      setPresets(list)
    } catch (err) {
      setPresetsError(errorMessage(err, t('actionFailed')))
    } finally {
      setPresetsLoading(false)
    }
  }, [actions, t])

  useEffect(() => {
    void loadCollections()
    void loadPresets()
  }, [loadCollections, loadPresets])

  useEffect(() => {
    let cancelled = false
    setBinding(EMPTY_BINDING)
    void actions.getBinding(sessionId).then(
      next => {
        if (!cancelled) setBinding(next)
      },
      () => {
        if (!cancelled) setBinding(EMPTY_BINDING)
      },
    )
    return () => {
      cancelled = true
    }
  }, [actions, sessionId])

  const handleSelectCollection = useCallback(async (collectionId: CollectionId | null) => {
    setBusy(true)
    try {
      const updated = await actions.setCollection(sessionId, collectionId)
      setBinding(updated)
    } finally {
      setBusy(false)
    }
  }, [actions, sessionId])

  const handleCreateCollection = useCallback(async (name: string): Promise<Collection> => {
    const created = await actions.createCollection(name)
    setCollections(prev => {
      if (prev.some(item => item.id === created.id)) return prev
      return [...prev, created].sort((a, b) => a.name.localeCompare(b.name))
    })
    return created
  }, [actions])

  const handleImportEntry = useCallback(async (request: ImportRequest): Promise<ImportResult> => {
    return actions.importEntry(request)
  }, [actions])

  const handleApplyPreset = useCallback(async (selection: PresetSelection | null) => {
    setBusy(true)
    try {
      const updated = await actions.setPreset(sessionId, selection)
      setBinding(updated)
    } finally {
      setBusy(false)
    }
  }, [actions, sessionId])

  const handleCreatePreset = useCallback(async (input: PromptPresetInput): Promise<PromptPreset> => {
    const created = await actions.createPreset(input)
    setPresets(prev => [...prev, created])
    return created
  }, [actions])

  const handleUpdatePreset = useCallback(async (
    id: PromptPresetId,
    patch: PromptPresetPatch,
  ): Promise<PromptPreset> => {
    const updated = await actions.updatePreset(id, patch)
    setPresets(prev => prev.map(item => (item.id === id ? updated : item)))
    return updated
  }, [actions])

  const handleDeletePreset = useCallback(async (id: PromptPresetId): Promise<void> => {
    await actions.deletePreset(id)
    setPresets(prev => prev.filter(item => item.id !== id))
    if (binding.preset?.id === id) {
      const updated = await actions.setPreset(sessionId, null)
      setBinding(updated)
    }
  }, [actions, binding.preset?.id, sessionId])

  const handleKnowledgeOpenChange = useCallback((next: boolean) => {
    setOpenMenu(next ? 'knowledge' : 'none')
  }, [])
  const handlePresetOpenChange = useCallback((next: boolean) => {
    setOpenMenu(next ? 'preset' : 'none')
  }, [])
  const handleRetryCollections = useCallback(() => {
    void loadCollections()
  }, [loadCollections])
  const handleRetryPresets = useCallback(() => {
    void loadPresets()
  }, [loadPresets])
  const handleOpenManager = useCallback(() => {
    setManagerOpen(true)
  }, [])
  const handleCloseManager = useCallback(() => {
    setManagerOpen(false)
  }, [])

  const activeCollectionName = collections.find(item => item.id === binding.collectionId)?.name ?? null
  const activePresetName = presets.find(item => item.id === binding.preset?.id)?.name ?? null

  useEffect(() => {
    fullWidthRef.current = 0
  }, [activeCollectionName, activePresetName])

  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar || typeof ResizeObserver === 'undefined') return
    const row = findComposerRow(toolbar)
    if (!row) return

    const measure = () => {
      if (densityRef.current === 'full' && toolbar.scrollWidth > 0) {
        fullWidthRef.current = toolbar.scrollWidth
      }
      const { rowInner, available } = measureAvailableWidth(toolbar, row)
      const next = resolveToolbarDensity(rowInner, available, fullWidthRef.current)
      setDensity(current => (current === next ? current : next))
    }

    let frame: number | undefined
    const schedule = () => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined
        measure()
      })
    }

    const observer = new ResizeObserver(schedule)
    observer.observe(row)
    if (toolbar.parentElement && toolbar.parentElement !== row) {
      observer.observe(toolbar.parentElement)
    }
    for (const child of Array.from(row.children)) observer.observe(child)
    measure()

    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [activeCollectionName, activePresetName])

  const handleCloseMenu = useCallback(() => {
    setOpenMenu('none')
  }, [])
  const handleBackToMore = useCallback(() => {
    setOpenMenu('more')
  }, [])
  const hasActiveBinding = activeCollectionName !== null || activePresetName !== null
  const moreAriaLabel = t('moreButtonAria')

  return (
    <div
      ref={toolbarRef}
      className={styles.toolbar}
      data-density={density}
      role="group"
      aria-label={t('toolbarLabel')}
    >
      {density === 'more' ? (
        <>
          <button
            ref={moreAnchorRef}
            type="button"
            className={`${styles.trigger} ${styles.triggerCompact} ${hasActiveBinding ? styles.triggerActive : ''}`}
            aria-label={moreAriaLabel}
            title={moreAriaLabel}
            aria-haspopup="dialog"
            aria-expanded={openMenu !== 'none'}
            onClick={() => { setOpenMenu(current => (current === 'none' ? 'more' : 'none')) }}
          >
            <span className={styles.triggerIcon}><MoreIcon /></span>
          </button>

          <PopoverPortal
            open={openMenu !== 'none'}
            anchorRef={moreAnchorRef}
            ariaLabel={
              openMenu === 'knowledge'
                ? t('knowledgePopoverTitle')
                : openMenu === 'preset'
                  ? t('presetPopoverTitle')
                  : t('morePopoverTitle')
            }
            onClose={handleCloseMenu}
          >
            {openMenu === 'more' ? (
              <>
                <div className={styles.popoverHeader}>
                  <h3 className={styles.popoverTitle}>{t('morePopoverTitle')}</h3>
                </div>
                <div className={styles.moreMenuList} role="menu" aria-label={t('morePopoverTitle')}>
                  <button
                    autoFocus
                    type="button"
                    role="menuitem"
                    className={styles.moreMenuItem}
                    onClick={() => { setOpenMenu('knowledge') }}
                  >
                    <span className={styles.triggerIcon}><BookIcon /></span>
                    <span className={styles.moreMenuItemMain}>
                      <span>{t('knowledgeButton')}</span>
                      {activeCollectionName ? (
                        <span className={styles.moreMenuItemValue}>{activeCollectionName}</span>
                      ) : null}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.moreMenuItem}
                    onClick={() => { setOpenMenu('preset') }}
                  >
                    <span className={styles.triggerIcon}><SparkleIcon /></span>
                    <span className={styles.moreMenuItemMain}>
                      <span>{t('presetButton')}</span>
                      {activePresetName ? (
                        <span className={styles.moreMenuItemValue}>{activePresetName}</span>
                      ) : null}
                    </span>
                  </button>
                </div>
              </>
            ) : openMenu === 'knowledge' ? (
              <>
                <div className={styles.moreSubHeader}>
                  <button autoFocus type="button" className={styles.moreBackButton} onClick={handleBackToMore}>
                    ← {t('moreBack')}
                  </button>
                </div>
                <KnowledgePopoverContent
                  collections={collections}
                  activeCollectionId={binding.collectionId}
                  loading={collectionsLoading}
                  error={collectionsError}
                  busy={busy}
                  onRetry={handleRetryCollections}
                  onSelect={handleSelectCollection}
                  onCreateCollection={handleCreateCollection}
                  onImportEntry={handleImportEntry}
                  onClose={handleCloseMenu}
                  t={t}
                />
              </>
            ) : (
              <>
                <div className={styles.moreSubHeader}>
                  <button autoFocus type="button" className={styles.moreBackButton} onClick={handleBackToMore}>
                    ← {t('moreBack')}
                  </button>
                </div>
                <PresetPopoverContent
                  presets={presets}
                  activePresetId={binding.preset?.id ?? null}
                  loading={presetsLoading}
                  error={presetsError}
                  busy={busy}
                  onRetry={handleRetryPresets}
                  onApplyPreset={handleApplyPreset}
                  onOpenManager={handleOpenManager}
                  onClose={handleCloseMenu}
                  t={t}
                />
              </>
            )}
          </PopoverPortal>
        </>
      ) : (
        <>
          <KnowledgePicker
            collections={collections}
            activeCollectionId={binding.collectionId}
            loading={collectionsLoading}
            error={collectionsError}
            busy={busy}
            compact={density === 'icon'}
            open={openMenu === 'knowledge'}
            onOpenChange={handleKnowledgeOpenChange}
            onRetry={handleRetryCollections}
            onSelect={handleSelectCollection}
            onCreateCollection={handleCreateCollection}
            onImportEntry={handleImportEntry}
            t={t}
          />

          <PresetPicker
            presets={presets}
            activePresetId={binding.preset?.id ?? null}
            loading={presetsLoading}
            error={presetsError}
            busy={busy}
            compact={density === 'icon'}
            open={openMenu === 'preset'}
            onOpenChange={handlePresetOpenChange}
            onRetry={handleRetryPresets}
            onApplyPreset={handleApplyPreset}
            onOpenManager={handleOpenManager}
            t={t}
          />
        </>
      )}

      <PresetManagerModal
        open={managerOpen}
        presets={presets}
        onClose={handleCloseManager}
        onCreate={handleCreatePreset}
        onUpdate={handleUpdatePreset}
        onDelete={handleDeletePreset}
        t={t}
      />
    </div>
  )
}
