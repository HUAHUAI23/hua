/** Searchable, paginated method picker combobox adapted from mina `ScriptMethodPicker`. */
import { useEffect, useId, useMemo, useState } from 'react'
import type { DocumentScope } from '@hua/documents/types'
import type { MethodId, MethodSummary } from '@hua/playbooks/types'
import { buildMethodPickerItems } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import { useMethodsPagesQuery, type PlaybooksActions } from './queries.ts'
import styles from './playbooks.module.css'

/** Props for `MethodPicker`. */
export interface MethodPickerProps {
  readonly actions: PlaybooksActions
  readonly scope: DocumentScope | undefined
  readonly selectedId: MethodId | undefined
  readonly selectedOption?: MethodSummary | undefined
  readonly disabled?: boolean
  readonly id?: string
  readonly loadWhileClosed?: boolean
  readonly onSelect: (method: MethodSummary) => void
  readonly t: TranslateFn
}

/**
 * Combobox for picking a published writing method in the active scope.
 * Supports debounced client search, selected-item pinning, and paginated loading.
 * @param props - Picker state and actions.
 * @returns Method picker combobox.
 */
export function MethodPicker({
  actions,
  scope,
  selectedId,
  selectedOption,
  disabled = false,
  id,
  loadWhileClosed = false,
  onSelect,
  t,
}: MethodPickerProps) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim())
    }, 200)
    return () => {
      window.clearTimeout(timer)
    }
  }, [search])

  const methodsQuery = useMethodsPagesQuery(actions, scope, open || loadWhileClosed)
  const pageItems = useMemo(
    () => methodsQuery.data?.pages.flatMap(page => page.items) ?? [],
    [methodsQuery.data],
  )
  const items = useMemo(
    () => buildMethodPickerItems(pageItems, selectedOption, debouncedSearch),
    [debouncedSearch, pageItems, selectedOption],
  )

  const selectedMethod = useMemo(() => {
    if (!selectedId) return undefined
    return items.find(item => item.id === selectedId)
      ?? (selectedOption?.id === selectedId ? selectedOption : undefined)
  }, [items, selectedId, selectedOption])

  const displayName = selectedMethod?.name ?? t('methodPickerPlaceholder')

  const close = () => {
    setOpen(false)
    setSearch('')
    setDebouncedSearch('')
  }

  return (
    <div
      className={styles.pickerRoot}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation()
          close()
        }
      }}
    >
      <button
        aria-controls={listId}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={styles.pickerTrigger}
        data-testid="playbook-method-picker-trigger"
        disabled={disabled}
        id={id}
        onClick={() => {
          if (open) close()
          else setOpen(true)
        }}
        role="combobox"
        type="button"
      >
        <span className={styles.pickerTriggerText} title={displayName}>{displayName}</span>
        <span aria-hidden="true" className={styles.pickerChevron}>{open ? '▴' : '▾'}</span>
      </button>

      {open ? (
        <div className={styles.pickerPopover} data-testid="playbook-method-picker-popover">
          <input
            aria-label={t('methodPickerSearch')}
            autoFocus
            className={styles.pickerSearchInput}
            maxLength={200}
            onChange={event => { setSearch(event.target.value) }}
            placeholder={t('methodPickerSearch')}
            type="search"
            value={search}
          />
          <ul
            aria-label={t('fieldMethod')}
            className={styles.pickerList}
            id={listId}
            role="listbox"
          >
            {methodsQuery.isLoading ? (
              <li className={styles.pickerMessage} role="status">{t('methodsLoading')}</li>
            ) : null}
            {!methodsQuery.isLoading && !methodsQuery.isError && items.length === 0 ? (
              <li className={styles.pickerMessage} role="status">
                {debouncedSearch ? t('methodPickerNoMatches') : t('methodsEmptyTitle')}
              </li>
            ) : null}
            {items.map(method => {
              const isSelected = selectedId === method.id
              return (
                <li
                  key={method.id}
                  aria-selected={isSelected}
                  className={isSelected ? `${styles.pickerOption} ${styles.pickerOptionSelected}` : styles.pickerOption}
                  data-checked={isSelected ? 'true' : 'false'}
                  role="option"
                >
                  <button
                    className={styles.pickerOptionButton}
                    onClick={() => {
                      onSelect(method)
                      close()
                    }}
                    type="button"
                  >
                    <span className={styles.pickerOptionName}>{method.name}</span>
                    <span className={styles.pickerOptionMeta}>
                      {formatMessage(t('methodStageCount'), { count: method.stageCount })}
                      {isSelected ? ` · ${t('methodPickerSelected')}` : ''}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          {methodsQuery.isError ? (
            <div className={styles.pickerErrorRow} role="alert">
              <span>{t('methodPickerFailed')}</span>
              <button
                className={styles.inlineButton}
                onClick={() => { void methodsQuery.refetch() }}
                type="button"
              >
                {t('retry')}
              </button>
            </div>
          ) : null}
          {methodsQuery.hasNextPage ? (
            <div className={styles.pickerFooter}>
              <button
                className={styles.secondaryButton}
                disabled={methodsQuery.isFetchingNextPage}
                onClick={() => { void methodsQuery.fetchNextPage() }}
                type="button"
              >
                {methodsQuery.isFetchingNextPage ? t('loadingMore') : t('loadMore')}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
