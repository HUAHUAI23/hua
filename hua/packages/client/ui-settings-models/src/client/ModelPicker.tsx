/** Searchable multi-select for the models a connection may use. */

import { useCallback, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { VendorModelView } from '@hua/connections/types'
import { IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useField } from '@hua/ui-kit/client'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

const ALL_MODELS = 'all'
const MODEL_PREFIX = 'model:'
const CUSTOM_PREFIX = 'custom:'

/** Props for {@link ModelPicker}. */
export interface ModelPickerProps {
  /** Models to choose from, including the chosen ones. */
  readonly choices: readonly VendorModelView[]
  /** Chosen models. */
  readonly value: readonly string[]
  /** Whether an empty choice means every model; otherwise it is shown as not chosen yet. */
  readonly allowAll: boolean
  /** Whether a searched name that is not listed can be added. */
  readonly allowCustom: boolean
  readonly t: (key: ModelsSettingsLocaleKey) => string
  readonly onChange: (models: readonly string[]) => void
}

/**
 * Render the picker inside a `Field`. The list stays open while choosing; Escape closes only the list.
 * @param props - Choices, value, and change callback.
 * @returns The button and, while open, the searchable list.
 */
export function ModelPicker({ choices, value, allowAll, allowCustom, t, onChange }: ModelPickerProps) {
  const field = useField()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const query = search.trim()
  const needle = query.toLowerCase()
  const matches = choices.filter(model => model.name.toLowerCase().includes(needle) || model.id.toLowerCase().includes(needle))
  const isNew = query !== '' && query.length <= 200 && !/\s/u.test(query) && !choices.some(model => model.id === query)

  const close = useCallback((): void => {
    setOpen(false)
    setSearch('')
  }, [])

  const select = useCallback((row: string): void => {
    if (row === ALL_MODELS) {
      onChange([])
    } else if (row.startsWith(CUSTOM_PREFIX)) {
      onChange([...value, row.slice(CUSTOM_PREFIX.length)])
      setSearch('')
    } else {
      const id = row.slice(MODEL_PREFIX.length)
      onChange(value.includes(id) ? value.filter(item => item !== id) : [...value, id])
    }
  }, [onChange, value])

  const label = (text: string, chosen: boolean) => (
    <span title={text}>{text}{chosen ? <span className={styles.srOnly}> {t('modelsChosen')}</span> : null}</span>
  )
  const items: MenuEntry[] = [
    ...(allowAll && !needle ? [{ id: ALL_MODELS, label: label(t('modelsAll'), value.length === 0) }] : []),
    ...matches.map(model => ({ id: MODEL_PREFIX + model.id, label: label(model.name, value.includes(model.id)) })),
    ...(allowCustom && isNew ? [{ id: CUSTOM_PREFIX + query, label: t('modelsUseCustom').replace('{name}', () => query) }] : []),
  ]
  const names = value.map(id => choices.find(model => model.id === id)?.name ?? id)
  const summary = names.length > 0 ? names.join('、') : allowAll ? t('modelsAll') : t('modelsPlaceholder')

  const openWithArrow = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    setOpen(true)
  }

  return (
    <Menu
      anchor={(
        <button
          aria-describedby={field?.describedBy}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-invalid={field?.invalid || undefined}
          aria-labelledby={field ? `${field.labelId} ${field.controlId}` : undefined}
          className={styles.modelPicker}
          id={field?.controlId}
          onClick={() => { if (open) close(); else setOpen(true) }}
          onKeyDown={openWithArrow}
          type="button"
        >
          <span className={styles.modelPickerValue} data-empty={names.length === 0 && !allowAll ? '' : undefined}>{summary}</span>
          {names.length > 1 ? <span className={styles.modelPickerCount}>{names.length}</span> : null}
          <IconChevronDownOutlineRegular aria-hidden="true" size={16} />
        </button>
      )}
      className={styles.modelPickerRoot}
      items={items}
      maxVisibleRows={8}
      minWidthFromAnchor
      onClose={close}
      onSelect={select}
      open={open}
      portal
      search={{
        label: t(allowCustom ? 'modelsSearchOrType' : 'modelsSearch'),
        value: search,
        onChange: setSearch,
        emptyMessage: t(allowCustom && choices.length === 0 && !query ? 'modelsTypeFirst' : 'modelsNoMatch'),
      }}
      selectedIds={value.length === 0 && allowAll ? [ALL_MODELS] : value.map(id => MODEL_PREFIX + id)}
    />
  )
}
