/**
 * 新建作品弹窗：标题、故事或原文、写作方法和可选的集数。
 * 字段顺序和「粘贴即可开始」的流程参考 mina `ScriptListPage` 的新建弹窗。
 */
import { useCallback, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { brandString } from '@deepseek-ai/dsh-brand'
import { uuidv7 } from '@hua/ids'
import type { DocumentId, DocumentScope } from '@hua/documents/types'
import { BUILTIN_METHOD_ID, defaultMethod, type MethodSummary, type RequestId, type ScriptView } from '@hua/playbooks/types'
import { Button, Field, FormDialog, Notice, RadioCards, Select, TextArea, TextInput } from '@hua/ui-kit/client'
import {
  buildInitialEpisodes,
  detectEpisodeCount,
  isSourceDocumentEligible,
  mapPlaybookErrorKey,
  MAX_SCRIPT_TITLE_LENGTH,
  MAX_WIZARD_EPISODES,
  parseEpisodeInput,
} from './domain.ts'
import { formatMessage, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import { MethodPicker } from './MethodPicker.tsx'
import {
  playbooksKeys,
  useCreateScriptMutation,
  useMethodSnapshotQuery,
  useMethodsPagesQuery,
  useSourceDocumentsQuery,
  type PlaybooksActions,
} from './queries.ts'
import styles from './playbooks.module.css'

/** 弹窗中已填的内容。由工作台保存，关闭或创建失败后仍在。 */
export interface ScriptDraft {
  readonly title: string
  readonly sourceMode: 'paste' | 'document'
  readonly text: string
  readonly documentId?: DocumentId | undefined
  /** 用户选过的方法。缺省时使用最近发布的方法，没有则用内置方法。 */
  readonly method?: MethodSummary | undefined
  /** 用户改过的集数。缺省时由原文或方法决定。 */
  readonly episodes?: string | undefined
  readonly requestId?: RequestId | undefined
}

/**
 * @param title - 预填标题。
 * @param method - 从方法库带入的方法。
 * @returns 空白草稿。
 */
export function emptyScriptDraft(title = '', method?: MethodSummary): ScriptDraft {
  return { title, sourceMode: 'paste', text: '', method }
}

/** Props for `CreateScriptModal`. */
export interface CreateScriptModalProps {
  readonly actions: PlaybooksActions
  readonly scope: DocumentScope
  readonly draft: ScriptDraft
  readonly onDraftChange: (update: (draft: ScriptDraft) => ScriptDraft) => void
  readonly onClose: () => void
  readonly onCreated: (created: ScriptView) => void
  readonly t: TranslateFn
}

type FieldName = 'title' | 'source' | 'method' | 'episodes'

/**
 * @param props - Draft, scope and callbacks.
 * @returns Dialog that saves a pasted story as a document and creates the script.
 */
export function CreateScriptModal({ actions, scope, draft, onDraftChange, onClose, onCreated, t }: CreateScriptModalProps) {
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, PlaybooksLocaleKey>>>({})
  const [submitErrorKey, setSubmitErrorKey] = useState<PlaybooksLocaleKey>()
  const [busy, setBusy] = useState(false)
  const submittingRef = useRef(false)
  const queryClient = useQueryClient()
  const createMutation = useCreateScriptMutation(actions)

  const change = useCallback((patch: Partial<ScriptDraft>) => {
    setFieldErrors({})
    setSubmitErrorKey(undefined)
    onDraftChange(current => ({ ...current, ...patch, requestId: undefined }))
  }, [onDraftChange])

  const sourcesQuery = useSourceDocumentsQuery(actions, scope, true)
  const documents = (sourcesQuery.data ?? []).filter(isSourceDocumentEligible)
  const { sourceMode } = draft
  // 列表按更新时间排序，刷新后首项会变，因此只认草稿里记下的文档。
  const selectedDocument = documents.find(doc => doc.id === draft.documentId)
  const documentMissing = sourceMode === 'document' && sourcesQuery.data !== undefined && !selectedDocument
  const contentQuery = useQuery({
    queryKey: [...playbooksKeys.sources(scope), selectedDocument?.id, selectedDocument?.currentVersion],
    enabled: sourceMode === 'document' && selectedDocument !== undefined,
    queryFn: async () => selectedDocument
      ? (await actions.readDraft(selectedDocument.id, selectedDocument.currentVersion)).content
      : '',
  })

  const methodsQuery = useMethodsPagesQuery(actions, scope, true)
  const language = t('localeTag') === 'en' ? 'en' : 'zh-Hans'
  const definition = useMemo(() => defaultMethod(language), [language])
  const builtin: MethodSummary = { id: BUILTIN_METHOD_ID, scope, name: definition.name, stageCount: definition.stages.length, updatedAt: 0 }
  const method = draft.method ?? methodsQuery.data?.pages[0]?.defaultMethod ?? (methodsQuery.data ? builtin : undefined)
  const snapshotQuery = useMethodSnapshotQuery(actions, method?.id === BUILTIN_METHOD_ID ? undefined : method?.id)
  const selected = method?.id === BUILTIN_METHOD_ID ? definition : snapshotQuery.data
  const batchSize = selected?.stages.find(stage => stage.episodic)?.episodic?.batchSize
  const story = sourceMode === 'paste' ? draft.text : contentQuery.data ?? ''
  const episodes = batchSize === undefined ? undefined : draft.episodes ?? String(detectEpisodeCount(story) ?? batchSize)
  const methodFailed = snapshotQuery.isError && !snapshotQuery.data
  const loading = sourcesQuery.isLoading || methodsQuery.isLoading || snapshotQuery.isLoading || contentQuery.isLoading

  const create = async (title: string, chosen: MethodSummary, count: number) => {
    let methodId = chosen.id
    if (methodId === BUILTIN_METHOD_ID) {
      const summary = await actions.publishMethod(scope, { ...definition, purpose: 'builtin' })
      methodId = summary.id
      queryClient.setQueryData(playbooksKeys.method(methodId), summary)
      const { id, name, stageCount, updatedAt } = summary
      onDraftChange(current => ({ ...current, method: { id, scope: summary.scope, name, stageCount, updatedAt } }))
      void queryClient.invalidateQueries({ queryKey: playbooksKeys.methods(scope) })
    }
    const episodes = buildInitialEpisodes(count, episode => formatMessage(t('episodeDefaultTitle'), { episode }))
    if (sourceMode === 'paste') {
      const requestId = draft.requestId ?? brandString<RequestId>(uuidv7())
      onDraftChange(current => ({ ...current, requestId }))
      const created = await createMutation.mutateAsync({ scope, input: { title, methodId, episodes, requestId, text: draft.text } })
      void queryClient.invalidateQueries({ queryKey: playbooksKeys.sources(scope) })
      onCreated(created)
    } else if (selectedDocument) {
      void queryClient.invalidateQueries({ queryKey: playbooksKeys.sources(scope) })
      const source = { documentId: selectedDocument.id, version: selectedDocument.currentVersion }
      onCreated(await createMutation.mutateAsync({ scope, input: { title, methodId, episodes, source } }))
    }
  }

  const submit = () => {
    // 加载中默认值还没确定，回车提交也要等待。
    if (submittingRef.current || loading || methodFailed) return
    const title = draft.title.trim()
    // PLY 要求目录非空，不分集的方法只保留一条记录。
    const count = episodes === undefined ? 1 : parseEpisodeInput(episodes)
    const errors: Partial<Record<FieldName, PlaybooksLocaleKey>> = {
      ...(!title && { title: 'validationTitleRequired' }),
      ...(sourceMode === 'paste' && !draft.text.trim() && { source: 'validationStoryRequired' }),
      ...(sourceMode === 'document' && !selectedDocument && { source: 'validationSourceRequired' }),
      ...(!method && { method: 'validationMethodRequired' }),
      ...(count === undefined && { episodes: 'validationEpisodesRange' }),
    }
    setFieldErrors(errors)
    setSubmitErrorKey(undefined)
    if (Object.keys(errors).length || !method || count === undefined) return
    submittingRef.current = true
    setBusy(true)
    void create(title, method, count)
      .catch((error: unknown) => { setSubmitErrorKey(mapPlaybookErrorKey(error)) })
      .finally(() => {
        submittingRef.current = false
        setBusy(false)
      })
  }

  // 提交用到本次渲染的全部默认值，经 ref 提供稳定的回调。
  const latestSubmit = useRef(submit)
  latestSubmit.current = submit
  const handleSubmit = useCallback(() => { latestSubmit.current() }, [])
  const { refetch } = sourcesQuery
  const retrySources = useCallback(() => { void refetch() }, [refetch])
  const changeTitle = useCallback((event: ChangeEvent<HTMLInputElement>) => { change({ title: event.target.value }) }, [change])
  const changeText = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => { change({ text: event.target.value }) }, [change])
  const defaultDocumentId = draft.documentId ?? documents[0]?.id
  const changeMode = useCallback((mode: ScriptDraft['sourceMode']) => {
    change(mode === 'document' ? { sourceMode: mode, documentId: defaultDocumentId } : { sourceMode: mode })
  }, [change, defaultDocumentId])
  const changeDocument = useCallback((documentId: DocumentId) => { change({ documentId }) }, [change])
  const changeMethod = useCallback((chosen: MethodSummary) => { change({ method: chosen }) }, [change])
  const changeEpisodes = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => { change({ episodes: event.target.value }) },
    [change],
  )

  const errorText = (name: FieldName) => {
    const key = fieldErrors[name]
    return key && t(key)
  }

  return (
    <FormDialog
      busy={busy}
      error={submitErrorKey && t(submitErrorKey)}
      onClose={onClose}
      onSubmit={handleSubmit}
      submitDisabled={loading || methodFailed}
      submitLabel={t('createSubmit')}
      t={t}
      testId="create-script-modal"
      title={t('createModalTitle')}
    >
      <Field error={errorText('title')} label={t('fieldTitle')}>
        <TextInput
          data-modal-autofocus=""
          data-testid="create-script-title"
          disabled={busy}
          maxLength={MAX_SCRIPT_TITLE_LENGTH}
          onChange={changeTitle}
          placeholder={t('fieldTitlePlaceholder')}
          value={draft.title}
        />
      </Field>

      {documents.length > 0 || sourceMode === 'document' ? (
        <RadioCards
          aria-label={t('sourceModeLabel')}
          disabled={busy}
          layout="row"
          onChange={changeMode}
          options={[{ value: 'paste', label: t('sourcePaste') }, { value: 'document', label: t('sourceExisting') }]}
          value={sourceMode}
        />
      ) : null}
      {sourcesQuery.isError ? (
        <Notice action={<Button onClick={retrySources}>{t('retry')}</Button>} tone="error">{t('sourceError')}</Notice>
      ) : null}
      {sourceMode === 'paste' ? (
        <Field
          error={errorText('source')}
          hint={draft.text ? formatMessage(t('storyCount'), { count: draft.text.length }) : undefined}
          label={t('fieldSource')}
        >
          <TextArea
            data-testid="create-script-story"
            disabled={busy}
            onChange={changeText}
            placeholder={t('fieldSourcePlaceholder')}
            rows={6}
            value={draft.text}
          />
        </Field>
      ) : (
        <Field error={documentMissing ? t('sourceMissing') : errorText('source')} label={t('fieldDocument')}>
          <Select
            disabled={busy}
            onChange={changeDocument}
            options={documents.map(doc => ({ value: doc.id, label: doc.title }))}
            placeholder={t('validationSourceRequired')}
            testId="create-script-document"
            value={selectedDocument?.id ?? ('' as DocumentId)}
          />
        </Field>
      )}
      <Field error={methodFailed ? t('methodDetailError') : errorText('method')} label={t('fieldMethod')}>
        <MethodPicker
          actions={actions}
          builtin={methodsQuery.data ? builtin : undefined}
          disabled={busy}
          loadWhileClosed
          onSelect={changeMethod}
          scope={scope}
          selectedId={method?.id}
          selectedOption={method?.id === BUILTIN_METHOD_ID ? undefined : method}
          t={t}
        />
      </Field>

      {episodes !== undefined && (
        <Field error={errorText('episodes')} label={t('fieldEpisodes')}>
          <TextInput
            className={styles.episodeCountInput}
            data-testid="create-script-episode-count"
            disabled={busy}
            max={MAX_WIZARD_EPISODES}
            min={1}
            onChange={changeEpisodes}
            type="number"
            value={episodes}
          />
        </Field>
      )}
    </FormDialog>
  )
}
