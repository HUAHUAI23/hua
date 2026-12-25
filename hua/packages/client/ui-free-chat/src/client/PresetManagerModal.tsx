/** Dialogs for viewing built-in presets and creating, editing, or deleting custom presets. */

import { useCallback, useMemo, useState, type ChangeEvent } from 'react'
import type {
  PromptPreset,
  PromptPresetId,
  PromptPresetInput,
  PromptPresetPatch,
} from '@hua/prompt-presets/types'
import { Button, ConfirmDeleteDialog, Dialog, Field, FormDialog, TextArea, TextInput } from '@hua/ui-kit/client'
import { errorMessage, extractTemplateVariables, validatePresetForm } from './domain.ts'
import styles from './free-chat.module.css'
import type { FreeChatLocaleKey } from './locales.ts'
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

type PresetField = 'name' | 'category' | 'template'

interface PresetEditor {
  /** Preset being edited, or `null` for a new one. */
  readonly id: PromptPresetId | null
  /** Values the form opened with. */
  readonly initial: PromptPresetInput
}

/**
 * Dialog for managing custom prompt presets while keeping built-in presets read-only.
 * The preset form and the delete confirmation open above the list, which keeps its place.
 * @param props - Open state, preset catalog, CRUD handlers, and translator.
 * @returns The open dialogs, otherwise `null`.
 */
export function PresetManagerModal({ open, presets, onClose, onCreate, onUpdate, onDelete, t }: PresetManagerModalProps) {
  const [editor, setEditor] = useState<PresetEditor | null>(null)
  const [pendingDelete, setPendingDelete] = useState<PromptPreset | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()

  const createNew = useCallback((): void => { setEditor({ id: null, initial: { name: '', category: '', template: '' } }) }, [])
  const edit = useCallback((item: PromptPreset): void => { setEditor({ id: item.id, initial: item }) }, [])
  const duplicate = useCallback((item: PromptPreset): void => {
    setEditor({
      id: null,
      initial: { name: `${item.name}${t('managerDuplicateSuffix')}`, category: item.category, template: item.template },
    })
  }, [t])
  const askDelete = useCallback((item: PromptPreset): void => {
    setDeleteError(undefined)
    setPendingDelete(item)
  }, [])
  const closeEditor = useCallback((): void => { setEditor(null) }, [])
  const cancelDelete = useCallback((): void => { setPendingDelete(null) }, [])

  const save = useCallback(
    (id: PromptPresetId | null, input: PromptPresetInput) => id === null ? onCreate(input) : onUpdate(id, input),
    [onCreate, onUpdate],
  )

  const confirmDelete = useCallback((): void => {
    if (!pendingDelete) return
    setDeleting(true)
    setDeleteError(undefined)
    onDelete(pendingDelete.id).then(
      () => { setPendingDelete(null) },
      (err: unknown) => { setDeleteError(errorMessage(err, t('actionFailed'))) },
    ).finally(() => { setDeleting(false) })
  }, [onDelete, pendingDelete, t])

  if (!open) return null

  const builtins = presets.filter(item => item.builtin)
  const custom = presets.filter(item => !item.builtin)

  return (
    <>
      <Dialog
        footer={<Button data-modal-autofocus="" onClick={createNew} variant="primary">{t('managerNewButton')}</Button>}
        onClose={onClose}
        t={t}
        title={t('managerTitle')}
      >
        <section className={styles.sectionBlock} aria-label={t('managerCustomSection')}>
          <h3 className={styles.sectionTitle}>{t('managerCustomSection')}</h3>
          {custom.length === 0 ? (
            <div className={styles.stateBox}>
              <p className={styles.stateHint}>{t('managerCustomEmpty')}</p>
            </div>
          ) : custom.map(item => <PresetCard item={item} key={item.id} onDelete={askDelete} onEdit={edit} t={t} />)}
        </section>

        <section className={styles.sectionBlock} aria-label={t('managerBuiltinSection')}>
          <h3 className={styles.sectionTitle}>{t('managerBuiltinSection')}</h3>
          {builtins.map(item => <PresetCard item={item} key={item.id} onDuplicate={duplicate} t={t} />)}
        </section>
      </Dialog>

      {editor ? (
        <PresetForm
          editor={editor}
          onClose={closeEditor}
          onSave={save}
          t={t}
        />
      ) : null}

      {pendingDelete ? (
        <ConfirmDeleteDialog
          busy={deleting}
          confirmLabel={t('managerDeleteConfirm')}
          description={t('managerDeleteDescription', { name: pendingDelete.name })}
          error={deleteError}
          onClose={cancelDelete}
          onConfirm={confirmDelete}
          t={t}
          title={t('managerDeleteTitle')}
        />
      ) : null}
    </>
  )
}

function PresetCard({ item, onEdit, onDelete, onDuplicate, t }: {
  readonly item: PromptPreset
  readonly onEdit?: (item: PromptPreset) => void
  readonly onDelete?: (item: PromptPreset) => void
  readonly onDuplicate?: (item: PromptPreset) => void
  readonly t: FreeChatTranslator
}) {
  const edit = useCallback((): void => { onEdit?.(item) }, [item, onEdit])
  const remove = useCallback((): void => { onDelete?.(item) }, [item, onDelete])
  const duplicate = useCallback((): void => { onDuplicate?.(item) }, [item, onDuplicate])
  return (
    <article className={styles.presetCard}>
      <div className={styles.presetCardTop}>
        <div className={styles.presetCardMeta}>
          <span className={styles.presetCardName}>{item.name}</span>
          <span className={styles.badge}>{item.category}</span>
          {item.builtin ? <span className={styles.badge}>{t('presetBuiltinBadge')}</span> : null}
          {!item.builtin && item.variables.length > 0 ? (
            <span className={styles.badge}>{t('presetVariablesCount', { count: item.variables.length })}</span>
          ) : null}
        </div>
        <div className={styles.presetCardActions}>
          {onEdit ? <Button onClick={edit} variant="ghost">{t('managerEditAction')}</Button> : null}
          {onDelete ? <Button onClick={remove} variant="ghost">{t('managerDeleteAction')}</Button> : null}
          {onDuplicate ? <Button onClick={duplicate} variant="ghost">{t('managerDuplicateAction')}</Button> : null}
        </div>
      </div>
      <p className={styles.presetCardTemplate}>{item.template}</p>
    </article>
  )
}

function fieldOfError(key: FreeChatLocaleKey): PresetField {
  if (key === 'validationPresetName') return 'name'
  return key === 'validationPresetCategory' ? 'category' : 'template'
}

function PresetForm({ editor, onSave, onClose, t }: {
  readonly editor: PresetEditor
  readonly onSave: (id: PromptPresetId | null, input: PromptPresetInput) => Promise<PromptPreset>
  readonly onClose: () => void
  readonly t: FreeChatTranslator
}) {
  const { initial } = editor
  const [values, setValues] = useState({ name: initial.name, category: initial.category, template: initial.template })
  const [problem, setProblem] = useState<FreeChatLocaleKey | null>(null)
  const [saveError, setSaveError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const parsed = useMemo(() => extractTemplateVariables(values.template), [values.template])

  const change = useCallback((field: PresetField, value: string): void => {
    setValues(current => ({ ...current, [field]: value }))
    setProblem(current => current && fieldOfError(current) === field ? null : current)
  }, [])
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>): void => { change('name', event.target.value) }, [change])
  const changeCategory = useCallback((event: ChangeEvent<HTMLInputElement>): void => { change('category', event.target.value) }, [change])
  const changeTemplate = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => { change('template', event.target.value) }, [change])
  const errorOf = (field: PresetField): string | undefined =>
    problem && fieldOfError(problem) === field ? t(problem) : undefined

  const submit = useCallback((): void => {
    const input: PromptPresetInput = { name: values.name.trim(), category: values.category.trim(), template: values.template }
    const invalid = validatePresetForm(input)
    setProblem(invalid)
    if (invalid) return
    setSaving(true)
    setSaveError(undefined)
    onSave(editor.id, input).then(onClose, (err: unknown) => {
      setSaveError(errorMessage(err, t('actionFailed')))
      setSaving(false)
    })
  }, [editor.id, onClose, onSave, t, values])

  const variablesHint = parsed.ok && parsed.variables.length > 0
    ? `${t('managerVariablesDetected')}${parsed.variables.map(key => `{{${key}}}`).join(' ')}`
    : t('managerVariablesNone')

  return (
    <FormDialog
      busy={saving}
      dirty={values.name !== initial.name || values.category !== initial.category || values.template !== initial.template}
      error={saveError}
      onClose={onClose}
      onSubmit={submit}
      submitLabel={t('managerSave')}
      t={t}
      title={t(editor.id === null ? 'managerFormCreateTitle' : 'managerFormEditTitle')}
    >
      <Field error={errorOf('name')} label={t('managerNameLabel')}>
        <TextInput
          data-modal-autofocus=""
          disabled={saving}
          onChange={changeName}
          placeholder={t('managerNamePlaceholder')}
          value={values.name}
        />
      </Field>
      <Field error={errorOf('category')} label={t('managerCategoryLabel')}>
        <TextInput
          disabled={saving}
          onChange={changeCategory}
          placeholder={t('managerCategoryPlaceholder')}
          value={values.category}
        />
      </Field>
      <Field
        error={errorOf('template') ?? (parsed.ok ? undefined : t(parsed.errorKey))}
        hint={parsed.ok ? variablesHint : undefined}
        label={t('managerTemplateLabel')}
      >
        <TextArea
          disabled={saving}
          onChange={changeTemplate}
          placeholder={t('managerTemplatePlaceholder')}
          rows={8}
          value={values.template}
        />
      </Field>
    </FormDialog>
  )
}
