/** Knowledge base picker and quick text import popover for the free-chat composer toolbar. */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type SyntheticEvent } from 'react'
import type { Collection, CollectionId, ImportRequest, ImportResult } from '@hua/knowledge/types'
import {
  errorMessage,
  filterCollections,
  validateCollectionName,
  validateImportForm,
} from './domain.ts'
import styles from './free-chat.module.css'
import { PopoverPortal } from './PopoverPortal.tsx'
import type { FreeChatTranslator } from './types.ts'

/** Props for {@link KnowledgePicker}. */
export interface KnowledgePickerProps {
  readonly collections: readonly Collection[]
  readonly activeCollectionId: CollectionId | null
  readonly loading: boolean
  readonly error: string | null
  readonly busy: boolean
  readonly open: boolean
  readonly compact?: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onRetry: () => void
  readonly onSelect: (collectionId: CollectionId | null) => Promise<void>
  readonly onCreateCollection: (name: string) => Promise<Collection>
  readonly onImportEntry: (request: ImportRequest) => Promise<ImportResult>
  readonly t: FreeChatTranslator
}

/** Props for {@link KnowledgePopoverContent}. */
export interface KnowledgePopoverContentProps {
  readonly collections: readonly Collection[]
  readonly activeCollectionId: CollectionId | null
  readonly loading: boolean
  readonly error: string | null
  readonly busy: boolean
  readonly onRetry: () => void
  readonly onSelect: (collectionId: CollectionId | null) => Promise<void>
  readonly onCreateCollection: (name: string) => Promise<Collection>
  readonly onImportEntry: (request: ImportRequest) => Promise<ImportResult>
  readonly onClose?: () => void
  readonly t: FreeChatTranslator
}

export function BookIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 2.5h3.5a2 2 0 0 1 2 2v9a1.5 1.5 0 0 0-1.5-1.5H3V2.5Zm10 0H9.5a2 2 0 0 0-2 2v9A1.5 1.5 0 0 1 9 12h4V2.5Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ChevronIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4.5 6.5 8 10l3.5-3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Inner panel for selecting/binding a knowledge base, creating a collection, and importing text.
 * @param props - Collection list state, callbacks, and translator.
 * @returns Popover body element.
 */
export function KnowledgePopoverContent({
  collections,
  activeCollectionId,
  loading,
  error,
  busy,
  onRetry,
  onSelect,
  onCreateCollection,
  onImportEntry,
  onClose,
  t,
}: KnowledgePopoverContentProps) {
  const idPrefix = useId()
  const [mode, setMode] = useState<'select' | 'import'>('select')
  const [search, setSearch] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [targetCollectionId, setTargetCollectionId] = useState<CollectionId | ''>(
    activeCollectionId ?? collections[0]?.id ?? '',
  )
  const [importKind, setImportKind] = useState<'text' | 'file'>('text')
  const [importName, setImportName] = useState('')
  const [importBody, setImportBody] = useState('')
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    if (activeCollectionId) {
      setTargetCollectionId(activeCollectionId)
    }
  }, [activeCollectionId])

  useEffect(() => {
    if (!targetCollectionId && collections[0]) {
      setTargetCollectionId(collections[0].id)
    }
  }, [collections, targetCollectionId])

  const filtered = useMemo(() => filterCollections(collections, search), [collections, search])

  const handleSelect = async (collectionId: CollectionId | null) => {
    setActionError(null)
    setNotice(null)
    try {
      await onSelect(collectionId)
      onClose?.()
    } catch (err) {
      setActionError(errorMessage(err, t('actionFailed')))
    }
  }

  const handleCreate = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const validationKey = validateCollectionName(newName)
    if (validationKey) {
      setActionError(t(validationKey))
      return
    }
    setCreating(true)
    setActionError(null)
    setNotice(null)
    try {
      const created = await onCreateCollection(newName.trim())
      setNewName('')
      setShowCreate(false)
      setTargetCollectionId(created.id)
    } catch (err) {
      setActionError(errorMessage(err, t('actionFailed')))
    } finally {
      setCreating(false)
    }
  }

  const handleImport = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!targetCollectionId) {
      setActionError(t('knowledgeImportNeedCollection'))
      return
    }
    const validationKey = validateImportForm({
      kind: importKind,
      name: importName,
      text: importBody,
    })
    if (validationKey) {
      setActionError(t(validationKey))
      return
    }
    setImporting(true)
    setActionError(null)
    setNotice(null)
    try {
      const result = await onImportEntry({
        collectionId: targetCollectionId,
        kind: importKind,
        name: importName.trim(),
        text: importBody,
      })
      const statusKey = result.status === 'created'
        ? 'knowledgeImportCreated'
        : result.status === 'updated'
          ? 'knowledgeImportUpdated'
          : 'knowledgeImportUnchanged'
      setNotice(t(statusKey))
      setImportName('')
      setImportBody('')
    } catch (err) {
      setActionError(errorMessage(err, t('actionFailed')))
    } finally {
      setImporting(false)
    }
  }

  if (mode === 'import') {
    const colSelectId = `${idPrefix}-col`
    const nameInputId = `${idPrefix}-name`
    const bodyInputId = `${idPrefix}-body`
    return (
      <>
        <div className={styles.popoverHeader}>
          <h3 className={styles.popoverTitle}>{t('knowledgeImportTitle')}</h3>
          <button
            type="button"
            className={styles.headerAction}
            onClick={() => {
              setMode('select')
              setActionError(null)
              setNotice(null)
            }}
          >
            {t('knowledgeImportBack')}
          </button>
        </div>

        <form className={styles.formBody} onSubmit={event => { void handleImport(event) }}>
          {collections.length === 0 ? (
            <p className={styles.inlineError} role="alert">
              {t('knowledgeImportNeedCollection')}
            </p>
          ) : (
            <div className={styles.field}>
              <label className={styles.fieldLabel} htmlFor={colSelectId}>
                {t('knowledgeImportCollectionLabel')}
              </label>
              <select
                id={colSelectId}
                className={styles.select}
                value={targetCollectionId}
                onChange={event => { setTargetCollectionId(event.target.value as CollectionId) }}
                disabled={importing}
              >
                {collections.map(col => (
                  <option key={col.id} value={col.id}>
                    {col.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className={styles.segmented} role="group" aria-label={t('knowledgeImportTitle')}>
            <button
              type="button"
              className={`${styles.segmentButton} ${importKind === 'text' ? styles.segmentButtonActive : ''}`}
              aria-pressed={importKind === 'text'}
              onClick={() => { setImportKind('text') }}
              disabled={importing}
            >
              {t('knowledgeImportKindText')}
            </button>
            <button
              type="button"
              className={`${styles.segmentButton} ${importKind === 'file' ? styles.segmentButtonActive : ''}`}
              aria-pressed={importKind === 'file'}
              onClick={() => { setImportKind('file') }}
              disabled={importing}
            >
              {t('knowledgeImportKindFile')}
            </button>
          </div>

          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor={nameInputId}>
              {t('knowledgeImportNameLabel')}
            </label>
            <input
              id={nameInputId}
              type="text"
              className={styles.input}
              value={importName}
              onChange={event => { setImportName(event.target.value) }}
              placeholder={t('knowledgeImportNamePlaceholder')}
              disabled={importing}
            />
          </div>

          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor={bodyInputId}>
              {t('knowledgeImportBodyLabel')}
            </label>
            <textarea
              id={bodyInputId}
              className={styles.textarea}
              value={importBody}
              onChange={event => { setImportBody(event.target.value) }}
              placeholder={t('knowledgeImportBodyPlaceholder')}
              disabled={importing}
            />
          </div>

          {actionError ? (
            <p className={styles.inlineError} role="alert">{actionError}</p>
          ) : null}
          {notice ? (
            <div className={styles.inlineBanner} role="status">{notice}</div>
          ) : null}

          <div className={styles.formActions}>
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={importing || collections.length === 0}
            >
              {importing ? t('knowledgeImporting') : t('knowledgeImportSubmit')}
            </button>
          </div>
        </form>
      </>
    )
  }

  return (
    <>
      <div className={styles.popoverHeader}>
        <h3 className={styles.popoverTitle}>{t('knowledgePopoverTitle')}</h3>
        <button
          type="button"
          className={styles.headerAction}
          onClick={() => {
            setMode('import')
            setActionError(null)
            setNotice(null)
          }}
          disabled={loading}
        >
          {t('knowledgeImportToggle')}
        </button>
      </div>

      {loading ? (
        <div className={styles.stateBox} role="status">
          <p className={styles.stateTitle}>{t('knowledgeLoading')}</p>
        </div>
      ) : error ? (
        <div className={styles.errorBox} role="alert">
          <div>
            <strong>{t('knowledgeErrorTitle')}</strong>
            <div>{error}</div>
          </div>
          <div>
            <button type="button" className={styles.secondaryButton} onClick={onRetry}>
              {t('retry')}
            </button>
          </div>
        </div>
      ) : (
        <>
          {collections.length > 0 ? (
            <div className={styles.searchRow}>
              <input
                type="search"
                className={styles.input}
                aria-label={t('knowledgeSearchPlaceholder')}
                placeholder={t('knowledgeSearchPlaceholder')}
                value={search}
                onChange={event => { setSearch(event.target.value) }}
              />
            </div>
          ) : null}

          {actionError ? (
            <div className={styles.errorBox} role="alert">{actionError}</div>
          ) : null}

          <div className={styles.list} role="listbox" aria-label={t('knowledgePopoverTitle')}>
            <button
              type="button"
              role="option"
              aria-selected={activeCollectionId === null}
              className={`${styles.option} ${activeCollectionId === null ? styles.optionSelected : ''}`}
              disabled={busy}
              onClick={() => { void handleSelect(null) }}
            >
              <span className={styles.optionCheck}>
                {activeCollectionId === null ? <CheckIcon /> : null}
              </span>
              <span className={styles.optionMain}>
                <span className={styles.optionTitle}>{t('knowledgeNoneOption')}</span>
                <span className={styles.optionMeta}>{t('knowledgeNoneDescription')}</span>
              </span>
            </button>

            {collections.length === 0 ? (
              <div className={styles.stateBox}>
                <p className={styles.stateTitle}>{t('knowledgeEmptyTitle')}</p>
                <p className={styles.stateHint}>{t('knowledgeEmptyHint')}</p>
              </div>
            ) : filtered.length === 0 ? (
              <div className={styles.stateBox}>
                <p className={styles.stateHint}>{t('knowledgeSearchEmpty')}</p>
              </div>
            ) : (
              filtered.map(col => {
                const selected = col.id === activeCollectionId
                return (
                  <button
                    key={col.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`${styles.option} ${selected ? styles.optionSelected : ''}`}
                    disabled={busy}
                    onClick={() => { void handleSelect(col.id) }}
                  >
                    <span className={styles.optionCheck}>
                      {selected ? <CheckIcon /> : null}
                    </span>
                    <span className={styles.optionMain}>
                      <span className={styles.optionTitle}>{col.name}</span>
                    </span>
                  </button>
                )
              })
            )}
          </div>
        </>
      )}

      <div className={styles.footer}>
        {showCreate ? (
          <form className={styles.createRow} onSubmit={event => { void handleCreate(event) }}>
            <input
              type="text"
              className={styles.input}
              aria-label={t('knowledgeCreatePlaceholder')}
              placeholder={t('knowledgeCreatePlaceholder')}
              value={newName}
              onChange={event => { setNewName(event.target.value) }}
              disabled={creating}
            />
            <button type="submit" className={styles.primaryButton} disabled={creating}>
              {creating ? t('knowledgeCreating') : t('knowledgeCreateSubmit')}
            </button>
          </form>
        ) : (
          <button
            type="button"
            className={styles.footerLinkButton}
            onClick={() => {
              setShowCreate(true)
              setActionError(null)
            }}
          >
            + {t('knowledgeCreateToggle')}
          </button>
        )}
      </div>
    </>
  )
}

/**
 * Toolbar button and portal-mounted popover for selecting or importing local knowledge.
 * @param props - Picker state, callbacks, and translator.
 * @returns Trigger button with optional portal popover.
 */
export function KnowledgePicker(props: KnowledgePickerProps) {
  const { onOpenChange } = props
  const anchorRef = useRef<HTMLButtonElement>(null)
  const active = props.collections.find(item => item.id === props.activeCollectionId) ?? null
  const ariaLabel = active
    ? props.t('knowledgeActiveAria', { name: active.name })
    : props.t('knowledgeButtonAria')
  const handleClose = useCallback(() => { onOpenChange(false) }, [onOpenChange])

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`${styles.trigger} ${active ? styles.triggerActive : ''} ${props.compact ? styles.triggerCompact : ''}`}
        aria-label={ariaLabel}
        title={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={props.open}
        onClick={() => { onOpenChange(!props.open) }}
      >
        <span className={styles.triggerIcon}><BookIcon /></span>
        <span className={styles.triggerLabel}>{active ? active.name : props.t('knowledgeButton')}</span>
        <span className={styles.triggerChevron}><ChevronIcon /></span>
      </button>

      <PopoverPortal
        open={props.open}
        anchorRef={anchorRef}
        ariaLabel={props.t('knowledgePopoverTitle')}
        onClose={handleClose}
      >
        <KnowledgePopoverContent
          collections={props.collections}
          activeCollectionId={props.activeCollectionId}
          loading={props.loading}
          error={props.error}
          busy={props.busy}
          onRetry={props.onRetry}
          onSelect={props.onSelect}
          onCreateCollection={props.onCreateCollection}
          onImportEntry={props.onImportEntry}
          onClose={handleClose}
          t={props.t}
        />
      </PopoverPortal>
    </>
  )
}
