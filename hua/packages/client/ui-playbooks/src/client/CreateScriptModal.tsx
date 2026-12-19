/** Script creation wizard modal binding title, method snapshot, DOC source version, and contiguous episodes. */
import { useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react'
import type { BasisRef, DocumentId, DocumentScope } from '@hua/documents/types'
import type { EpisodeSpec, MethodSummary, ScriptView } from '@hua/playbooks/types'
import {
  buildInitialEpisodes,
  isSourceDocumentEligible,
  mapPlaybookErrorKey,
  MAX_SCRIPT_TITLE_LENGTH,
  MAX_WIZARD_EPISODES,
  removeEpisodeAt,
  resizeEpisodeList,
  validateCreateScriptForm,
} from './domain.ts'
import { formatMessage, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import { MethodPicker } from './MethodPicker.tsx'
import {
  useCreateScriptMutation,
  useSourceDocumentsQuery,
  type PlaybooksActions,
} from './queries.ts'
import styles from './playbooks.module.css'

/** Props for `CreateScriptModal`. */
export interface CreateScriptModalProps {
  readonly actions: PlaybooksActions
  readonly scope: DocumentScope
  readonly initialTitle?: string
  readonly initialMethod?: MethodSummary | undefined
  readonly onClose: () => void
  readonly onCreated: (created: ScriptView) => void
  readonly t: TranslateFn
}

/**
 * Wizard dialog for creating a new playbook script with duplicate-submission protection.
 * @param props - Modal state and callbacks.
 * @returns Dialog element.
 */
export function CreateScriptModal({
  actions,
  scope,
  initialTitle = '',
  initialMethod,
  onClose,
  onCreated,
  t,
}: CreateScriptModalProps) {
  const defaultEpisodeTitle = useCallback(
    (episode: number) => formatMessage(t('episodeDefaultTitle'), { episode }),
    [t],
  )

  const [title, setTitle] = useState(initialTitle)
  const [selectedMethod, setSelectedMethod] = useState<MethodSummary | undefined>(initialMethod)
  const [selectedSourceId, setSelectedSourceId] = useState<DocumentId | ''>('')
  const [episodes, setEpisodes] = useState<readonly EpisodeSpec[]>(() => buildInitialEpisodes(1, defaultEpisodeTitle))
  const [validationErrorKey, setValidationErrorKey] = useState<PlaybooksLocaleKey | undefined>()
  const [submitErrorKey, setSubmitErrorKey] = useState<PlaybooksLocaleKey | undefined>()
  const submittingRef = useRef(false)

  const sourcesQuery = useSourceDocumentsQuery(actions, scope, true)
  const createMutation = useCreateScriptMutation(actions)

  const eligibleSources = useMemo(
    () => (sourcesQuery.data ?? []).filter(isSourceDocumentEligible),
    [sourcesQuery.data],
  )

  useEffect(() => {
    if (selectedSourceId && eligibleSources.some(doc => doc.id === selectedSourceId)) return
    const first = eligibleSources[0]
    if (first) setSelectedSourceId(first.id)
    else setSelectedSourceId('')
  }, [eligibleSources, selectedSourceId])

  const selectedSourceRef = useMemo<BasisRef | undefined>(() => {
    const match = eligibleSources.find(doc => doc.id === selectedSourceId)
    if (!match) return undefined
    return { documentId: match.id, version: match.currentVersion }
  }, [eligibleSources, selectedSourceId])

  const isBusy = createMutation.isPending

  const handleEpisodeCountChange = (raw: string) => {
    const parsed = Number.parseInt(raw, 10)
    if (Number.isNaN(parsed)) return
    setEpisodes(current => resizeEpisodeList(current, parsed, defaultEpisodeTitle))
    setValidationErrorKey(undefined)
  }

  const handleEpisodeTitleChange = (index: number, nextTitle: string) => {
    setEpisodes(current => current.map((item, idx) => (idx === index ? { ...item, title: nextTitle } : item)))
    setValidationErrorKey(undefined)
  }

  const handleAddEpisode = () => {
    setEpisodes(current => resizeEpisodeList(current, current.length + 1, defaultEpisodeTitle))
    setValidationErrorKey(undefined)
  }

  const handleRemoveEpisode = (index: number) => {
    setEpisodes(current => removeEpisodeAt(current, index))
    setValidationErrorKey(undefined)
  }

  const handleSelectMethod = useCallback((method: MethodSummary) => {
    setSelectedMethod(method)
    setValidationErrorKey(undefined)
  }, [])

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submittingRef.current || createMutation.isPending) return

    const validated = validateCreateScriptForm({
      title,
      methodId: selectedMethod?.id,
      source: selectedSourceRef,
      episodes,
    })
    if (!validated.ok) {
      setValidationErrorKey(validated.errorKey)
      return
    }

    submittingRef.current = true
    setValidationErrorKey(undefined)
    setSubmitErrorKey(undefined)
    try {
      const created = await createMutation.mutateAsync({
        scope,
        input: {
          title: validated.title,
          methodId: validated.methodId,
          source: validated.source,
          episodes: validated.episodes,
        },
      })
      onCreated(created)
    } catch (error) {
      setSubmitErrorKey(mapPlaybookErrorKey(error))
    } finally {
      submittingRef.current = false
    }
  }

  const activeErrorKey = validationErrorKey ?? submitErrorKey

  return (
    <div
      className={styles.modalBackdrop}
      data-testid="create-script-modal"
      onKeyDown={event => {
        if (event.key === 'Escape' && !isBusy) onClose()
      }}
    >
      <div
        aria-labelledby="create-script-modal-title"
        aria-modal="true"
        className={styles.modalPanel}
        role="dialog"
      >
        <header className={styles.modalHeader}>
          <div>
            <h2 className={styles.modalTitle} id="create-script-modal-title">{t('createModalTitle')}</h2>
            <p className={styles.modalSubtitle}>{t('createModalSubtitle')}</p>
          </div>
        </header>

        <form
          className={styles.modalForm}
          id="create-script-wizard-form"
          onSubmit={event => { void handleSubmit(event) }}
        >
          <div className={styles.fieldGroup}>
            <label className={styles.fieldLabel} htmlFor="playbook-create-title">{t('fieldTitle')}</label>
            <input
              autoFocus
              className={styles.textInput}
              disabled={isBusy}
              id="playbook-create-title"
              maxLength={MAX_SCRIPT_TITLE_LENGTH}
              onChange={event => {
                setTitle(event.target.value)
                setValidationErrorKey(undefined)
              }}
              placeholder={t('fieldTitlePlaceholder')}
              type="text"
              value={title}
            />
          </div>

          <div className={styles.fieldGroup}>
            <label className={styles.fieldLabel} htmlFor="playbook-create-method">{t('fieldMethod')}</label>
            <MethodPicker
              actions={actions}
              disabled={isBusy}
              id="playbook-create-method"
              loadWhileClosed
              onSelect={handleSelectMethod}
              scope={scope}
              selectedId={selectedMethod?.id}
              selectedOption={selectedMethod}
              t={t}
            />
          </div>

          <div className={styles.fieldGroup}>
            <label className={styles.fieldLabel} htmlFor="playbook-create-source">{t('fieldSource')}</label>
            {sourcesQuery.isLoading ? (
              <p className={styles.fieldHint} role="status">{t('sourceLoading')}</p>
            ) : sourcesQuery.isError ? (
              <div className={styles.inlineAlert} role="alert">
                <span>{t('sourceError')}</span>
                <button
                  className={styles.inlineButton}
                  onClick={() => { void sourcesQuery.refetch() }}
                  type="button"
                >
                  {t('retry')}
                </button>
              </div>
            ) : eligibleSources.length === 0 ? (
              <div className={styles.emptyInlineBox} data-testid="create-script-no-source">
                <p className={styles.emptyInlineTitle}>{t('sourceEmptyTitle')}</p>
                <p className={styles.emptyInlineDesc}>{t('sourceEmptyDescription')}</p>
                {actions.openDocuments ? (
                  <button
                    className={styles.secondaryButton}
                    onClick={() => {
                      onClose()
                      actions.openDocuments?.(scope)
                    }}
                    type="button"
                  >
                    {t('openDocuments')}
                  </button>
                ) : null}
              </div>
            ) : (
              <select
                className={styles.selectInput}
                disabled={isBusy}
                id="playbook-create-source"
                onChange={event => {
                  setSelectedSourceId(event.target.value as DocumentId)
                  setValidationErrorKey(undefined)
                }}
                value={selectedSourceId}
              >
                {eligibleSources.map(doc => {
                  const kindLabel = doc.kind === 'script' ? t('sourceKindScript') : t('sourceKindText')
                  return (
                    <option key={doc.id} value={doc.id}>
                      {formatMessage(t('sourceOptionFormat'), {
                        title: doc.title,
                        kind: kindLabel,
                        version: doc.currentVersion,
                      })}
                    </option>
                  )
                })}
              </select>
            )}
          </div>

          <div className={styles.fieldGroup}>
            <div className={styles.episodeHeaderRow}>
              <span className={styles.fieldLabel}>{t('fieldEpisodes')}</span>
              <label className={styles.episodeCountControl}>
                <span>{t('episodeCountLabel')}</span>
                <input
                  aria-label={t('episodeCountLabel')}
                  className={styles.episodeCountInput}
                  disabled={isBusy}
                  max={MAX_WIZARD_EPISODES}
                  min={1}
                  onChange={event => { handleEpisodeCountChange(event.target.value) }}
                  type="number"
                  value={episodes.length}
                />
              </label>
            </div>
            <div className={styles.episodeRows} data-testid="create-script-episodes">
              {episodes.map((ep, index) => (
                <div key={ep.episode} className={styles.episodeRow}>
                  <span className={styles.episodeBadge}>
                    {formatMessage(t('episodeNumberLabel'), { episode: ep.episode })}
                  </span>
                  <input
                    aria-label={formatMessage(t('episodeTitlePlaceholder'), { episode: ep.episode })}
                    className={styles.textInput}
                    disabled={isBusy}
                    maxLength={200}
                    onChange={event => { handleEpisodeTitleChange(index, event.target.value) }}
                    placeholder={formatMessage(t('episodeTitlePlaceholder'), { episode: ep.episode })}
                    type="text"
                    value={ep.title}
                  />
                  <button
                    aria-label={formatMessage(t('removeEpisode'), { episode: ep.episode })}
                    className={styles.iconButton}
                    disabled={isBusy || episodes.length <= 1}
                    onClick={() => { handleRemoveEpisode(index) }}
                    type="button"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <div>
              <button
                className={styles.secondaryButton}
                disabled={isBusy || episodes.length >= MAX_WIZARD_EPISODES}
                onClick={handleAddEpisode}
                type="button"
              >
                + {t('addEpisode')}
              </button>
            </div>
          </div>

          {activeErrorKey ? (
            <p className={styles.errorAlert} data-testid="create-script-error" role="alert">
              {t(activeErrorKey)}
            </p>
          ) : null}

          <footer className={styles.modalFooter}>
            <button
              className={styles.secondaryButton}
              disabled={isBusy}
              onClick={onClose}
              type="button"
            >
              {t('cancel')}
            </button>
            <button
              className={styles.primaryButton}
              data-testid="create-script-submit"
              disabled={isBusy}
              type="submit"
            >
              {isBusy ? t('creating') : t('createSubmit')}
            </button>
          </footer>
        </form>
      </div>
    </div>
  )
}
