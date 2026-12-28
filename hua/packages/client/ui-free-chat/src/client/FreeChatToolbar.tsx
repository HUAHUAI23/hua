/** Composer toolbar controls for binding a prompt preset to the active session. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { FreeChatBinding, PresetSelection } from '@hua/free-chat/types'
import type {
  PromptPreset,
  PromptPresetId,
  PromptPresetInput,
  PromptPresetPatch,
} from '@hua/prompt-presets/types'
import { errorMessage } from './domain.ts'
import styles from './free-chat.module.css'
import { PresetManagerModal } from './PresetManagerModal.tsx'
import { PresetPicker } from './PresetPicker.tsx'
import type { FreeChatToolbarActions, FreeChatTranslator } from './types.ts'

/** Responsive display density for the free-chat composer toolbar. */
export type FreeChatToolbarDensity = 'full' | 'icon'

/** Composer row inner width at or below which toolbar triggers collapse to icon-only. */
export const TOOLBAR_ICON_ROW_MAX_WIDTH = 460
/** Conservative width for expanded triggers before first full measurement. */
export const TOOLBAR_FULL_FALLBACK_WIDTH = 168

/**
 * Determine toolbar density from the enclosing composer row width and remaining space.
 * @param rowInnerWidth - Inner width of the enclosing composer control row in px.
 * @param availableWidth - Remaining width available to the toolbar on one row in px.
 * @param fullWidth - Measured natural width of the expanded toolbar in px (0 if unknown).
 * @returns Full label or icon only.
 */
export function resolveToolbarDensity(
  rowInnerWidth: number,
  availableWidth: number,
  fullWidth: number,
): FreeChatToolbarDensity {
  if (rowInnerWidth <= 0 || !Number.isFinite(rowInnerWidth)) return 'full'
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
    if (width <= 0 && child !== toolbar) continue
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
      const width = child.getBoundingClientRect().width
      if (width <= 0 && child !== toolbar) continue
      visibleToolsCount += 1
      if (child !== toolbar) used += width
    }
    used += Math.max(0, visibleToolsCount - 1) * toolsGap
  }

  return { rowInner, available: Math.max(0, rowInner - used) }
}

/** Props for {@link FreeChatToolbar}. */
export interface FreeChatToolbarProps {
  readonly sessionId: SessionId
  readonly actions: FreeChatToolbarActions
  readonly t: FreeChatTranslator
}

const EMPTY_BINDING: FreeChatBinding = { collectionId: null, preset: null }

/**
 * Prompt preset control for the active session.
 * @param props - Active session id, Host service actions, and localized translator.
 * @returns Toolbar controls and portal overlays.
 */
export function FreeChatToolbar({ sessionId, actions, t }: FreeChatToolbarProps) {
  const [binding, setBinding] = useState<FreeChatBinding>(EMPTY_BINDING)
  const [presets, setPresets] = useState<readonly PromptPreset[]>([])
  const [presetsLoading, setPresetsLoading] = useState(true)
  const [presetsError, setPresetsError] = useState<string | null>(null)

  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [managerOpen, setManagerOpen] = useState(false)
  const [density, setDensity] = useState<FreeChatToolbarDensity>('full')
  const toolbarRef = useRef<HTMLDivElement>(null)
  const fullWidthRef = useRef(0)
  const densityRef = useRef<FreeChatToolbarDensity>('full')
  densityRef.current = density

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
    void loadPresets()
  }, [loadPresets])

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

  const handleRetryPresets = useCallback(() => {
    void loadPresets()
  }, [loadPresets])
  const handleOpenManager = useCallback(() => {
    setManagerOpen(true)
  }, [])
  const handleCloseManager = useCallback(() => {
    setManagerOpen(false)
  }, [])

  const activePresetName = presets.find(item => item.id === binding.preset?.id)?.name ?? null

  useEffect(() => {
    fullWidthRef.current = 0
  }, [activePresetName])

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
  }, [activePresetName])

  return (
    <div
      ref={toolbarRef}
      className={styles.toolbar}
      data-density={density}
      role="group"
      aria-label={t('toolbarLabel')}
    >
      <PresetPicker
        presets={presets}
        activePresetId={binding.preset?.id ?? null}
        loading={presetsLoading}
        error={presetsError}
        busy={busy}
        compact={density === 'icon'}
        open={open}
        onOpenChange={setOpen}
        onRetry={handleRetryPresets}
        onApplyPreset={handleApplyPreset}
        onOpenManager={handleOpenManager}
        t={t}
      />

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
