/** Portal modal for viewing built-in presets and creating, editing, or deleting custom presets. */

import { useEffect, useId, useMemo, useState, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import type {
  PromptPreset,
  PromptPresetId,
  PromptPresetInput,
  PromptPresetPatch,
} from '@hua/prompt-presets/types'
import { errorMessage, extractTemplateVariables, validatePresetForm } from './domain.ts'
import styles from './free-chat.module.css'
import type { FreeChatTranslator } from './types.ts'

/** Props for {@link PresetManagerModal}. */
export interface PresetManagerModalProps {
  readonly open: boolean
  readonly presets: readonly PromptPreset[]
  readonly onClose: () => void
  readonly onCreate: (input: PromptPresetInput) => Promise<PromptPreset>
  readonly onUpdate: (id: PromptPresetId, patch: PromptPresetPatch) => Promise<PromptPreset>
  readonly onDelete: (id: PromptPresetId) => Promise<void>
  readonly t: FreeChatTranslator
}

type EditorState =
  | { readonly kind: 'closed' }
  | { readonly kind: 'create'; readonly name: string; readonly category: string; readonly template: string }
  | {
    readonly kind: 'edit'
    readonly id: PromptPresetId
    readonly name: string
    readonly category: string
    readonly template: string
  }

/**
 * Modal dialog for managing custom prompt presets while keeping built-in presets read-only.
 * @param props - Open state, preset catalog, CRUD handlers, and translator.
 * @returns Portal modal when open, otherwise `null`.
 */
export function PresetManagerModal({
  open,
  presets,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
  t,
}: PresetManagerModalProps) {
  const idPrefix = useId()
  const [editor, setEditor] = useState<EditorState>({ kind: 'closed' })
  const [confirmDeleteId, setConfirmDeleteId] = useState<PromptPresetId | null>(null)
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open, onClose])

  const builtins = useMemo(() => presets.filter(item => item.builtin), [presets])
  const custom = useMemo(() => presets.filter(item => !item.builtin), [presets])

  const parsedVars = useMemo(() => {
    if (editor.kind === 'closed') return null
    return extractTemplateVariables(editor.template)
  }, [editor])

  if (!open || typeof document === 'undefined') return null

  const openCreateForm = (seed?: PromptPresetInput) => {
    setActionError(null)
    setConfirmDeleteId(null)
    setEditor({
      kind: 'create',
      name: seed?.name ?? '',
      category: seed?.category ?? '',
      template: seed?.template ?? '',
    })
  }

  const openEditForm = (item: PromptPreset) => {
    setActionError(null)
    setConfirmDeleteId(null)
    setEditor({
      kind: 'edit',
      id: item.id,
      name: item.name,
      category: item.category,
      template: item.template,
    })
  }

  const handleSave = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (editor.kind === 'closed') return
    const payload: PromptPresetInput = {
      name: editor.name.trim(),
      category: editor.category.trim(),
      template: editor.template,
    }
    const validationKey = validatePresetForm(payload)
    if (validationKey) {
      setActionError(t(validationKey))
      return
    }
    setSaving(true)
    setActionError(null)
    try {
      if (editor.kind === 'create') {
        await onCreate(payload)
      } else {
        await onUpdate(editor.id, payload)
      }
      setEditor({ kind: 'closed' })
    } catch (err) {
      setActionError(errorMessage(err, t('actionFailed')))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (id: PromptPresetId) => {
    setSaving(true)
    setActionError(null)
    try {
      await onDelete(id)
      setConfirmDeleteId(null)
      if (editor.kind === 'edit' && editor.id === id) {
        setEditor({ kind: 'closed' })
      }
    } catch (err) {
      setActionError(errorMessage(err, t('actionFailed')))
    } finally {
      setSaving(false)
    }
  }

  const nameId = `${idPrefix}-preset-name`
  const categoryId = `${idPrefix}-preset-category`
  const templateId = `${idPrefix}-preset-template`

  return createPortal(
    <div
      className={styles.backdrop}
      onPointerDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('managerTitle')}
        className={styles.modal}
      >
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>{t('managerTitle')}</h2>
          <div className={styles.presetCardActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => { openCreateForm() }}
              disabled={saving}
            >
              {t('managerNewButton')}
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={onClose}
              aria-label={t('managerClose')}
            >
              {t('managerClose')}
            </button>
          </div>
        </div>

        <div className={styles.modalBody}>
          {actionError ? (
            <div className={styles.errorBox} role="alert">{actionError}</div>
          ) : null}

          {editor.kind !== 'closed' ? (
            <form className={styles.formCard} onSubmit={event => { void handleSave(event) }}>
              <h3 className={styles.popoverTitle}>
                {editor.kind === 'create' ? t('managerFormCreateTitle') : t('managerFormEditTitle')}
              </h3>

              <div className={styles.formGrid}>
                <div className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor={nameId}>
                    {t('managerNameLabel')}
                  </label>
                  <input
                    id={nameId}
                    type="text"
                    className={styles.input}
                    value={editor.name}
                    onChange={event => { setEditor(prev => (prev.kind === 'closed' ? prev : { ...prev, name: event.target.value })) }}
                    placeholder={t('managerNamePlaceholder')}
                    disabled={saving}
                  />
                </div>

                <div className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor={categoryId}>
                    {t('managerCategoryLabel')}
                  </label>
                  <input
                    id={categoryId}
                    type="text"
                    className={styles.input}
                    value={editor.category}
                    onChange={event => { setEditor(prev => (prev.kind === 'closed' ? prev : { ...prev, category: event.target.value })) }}
                    placeholder={t('managerCategoryPlaceholder')}
                    disabled={saving}
                  />
                </div>
              </div>

              <div className={styles.field}>
                <label className={styles.fieldLabel} htmlFor={templateId}>
                  {t('managerTemplateLabel')}
                </label>
                <textarea
                  id={templateId}
                  className={styles.textarea}
                  value={editor.template}
                  onChange={event => { setEditor(prev => (prev.kind === 'closed' ? prev : { ...prev, template: event.target.value })) }}
                  placeholder={t('managerTemplatePlaceholder')}
                  disabled={saving}
                />
              </div>

              <div className={styles.variableChips}>
                {parsedVars && !parsedVars.ok ? (
                  <span className={styles.inlineError}>{t(parsedVars.errorKey)}</span>
                ) : parsedVars && parsedVars.variables.length > 0 ? (
                  <>
                    <span>{t('managerVariablesDetected')}</span>
                    {parsedVars.variables.map(key => (
                      <span key={key} className={styles.variableChip}>{`{{${key}}}`}</span>
                    ))}
                  </>
                ) : (
                  <span>{t('managerVariablesNone')}</span>
                )}
              </div>

              <div className={styles.formActions}>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => {
                    setEditor({ kind: 'closed' })
                    setActionError(null)
                  }}
                  disabled={saving}
                >
                  {t('managerCancel')}
                </button>
                <button type="submit" className={styles.primaryButton} disabled={saving}>
                  {saving ? t('managerSaving') : t('managerSave')}
                </button>
              </div>
            </form>
          ) : null}

          <section className={styles.sectionBlock} aria-label={t('managerCustomSection')}>
            <h3 className={styles.sectionTitle}>{t('managerCustomSection')}</h3>
            {custom.length === 0 ? (
              <div className={styles.stateBox}>
                <p className={styles.stateHint}>{t('managerCustomEmpty')}</p>
              </div>
            ) : (
              custom.map(item => (
                <article key={item.id} className={styles.presetCard}>
                  <div className={styles.presetCardTop}>
                    <div className={styles.presetCardMeta}>
                      <span className={styles.presetCardName}>{item.name}</span>
                      <span className={styles.badge}>{item.category}</span>
                      {item.variables.length > 0 ? (
                        <span className={styles.badge}>
                          {t('presetVariablesCount', { count: item.variables.length })}
                        </span>
                      ) : null}
                    </div>
                    <div className={styles.presetCardActions}>
                      {confirmDeleteId === item.id ? (
                        <>
                          <button
                            type="button"
                            className={styles.dangerButton}
                            disabled={saving}
                            onClick={() => { void handleDelete(item.id) }}
                          >
                            {t('managerDeleteConfirm')}
                          </button>
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={saving}
                            onClick={() => { setConfirmDeleteId(null) }}
                          >
                            {t('managerDeleteCancel')}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={saving}
                            onClick={() => { openEditForm(item) }}
                          >
                            {t('managerEditAction')}
                          </button>
                          <button
                            type="button"
                            className={styles.dangerButton}
                            disabled={saving}
                            onClick={() => { setConfirmDeleteId(item.id) }}
                          >
                            {t('managerDeleteAction')}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <p className={styles.presetCardTemplate}>{item.template}</p>
                </article>
              ))
            )}
          </section>

          <section className={styles.sectionBlock} aria-label={t('managerBuiltinSection')}>
            <h3 className={styles.sectionTitle}>{t('managerBuiltinSection')}</h3>
            {builtins.map(item => (
              <article key={item.id} className={styles.presetCard}>
                <div className={styles.presetCardTop}>
                  <div className={styles.presetCardMeta}>
                    <span className={styles.presetCardName}>{item.name}</span>
                    <span className={styles.badge}>{item.category}</span>
                    <span className={styles.badge}>{t('presetBuiltinBadge')}</span>
                  </div>
                  <div className={styles.presetCardActions}>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={saving}
                      onClick={() => {
                        openCreateForm({
                          name: `${item.name}${t('managerDuplicateSuffix')}`,
                          category: item.category,
                          template: item.template,
                        })
                      }}
                    >
                      {t('managerDuplicateAction')}
                    </button>
                  </div>
                </div>
                <p className={styles.presetCardTemplate}>{item.template}</p>
              </article>
            ))}
          </section>
        </div>
      </div>
    </div>,
    document.body,
  )
}
