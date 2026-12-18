/** Composer toolbar controls for binding a local knowledge base and prompt preset to the active session. */

import { useCallback, useEffect, useState } from 'react'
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
import { KnowledgePicker } from './KnowledgePicker.tsx'
import { PresetManagerModal } from './PresetManagerModal.tsx'
import { PresetPicker } from './PresetPicker.tsx'
import type { FreeChatToolbarActions, FreeChatTranslator } from './types.ts'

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
  const [openMenu, setOpenMenu] = useState<'none' | 'knowledge' | 'preset'>('none')
  const [managerOpen, setManagerOpen] = useState(false)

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

  return (
    <div className={styles.toolbar} role="group" aria-label={t('toolbarLabel')}>
      <KnowledgePicker
        collections={collections}
        activeCollectionId={binding.collectionId}
        loading={collectionsLoading}
        error={collectionsError}
        busy={busy}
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
        open={openMenu === 'preset'}
        onOpenChange={handlePresetOpenChange}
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
