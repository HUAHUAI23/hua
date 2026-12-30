/** 方法库在确认导入前只读取文件，作品始终绑定创建时选中的方法。 */
import { type ComponentProps, type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { IconSearchOutlineRegular, IconSkillOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, Dialog, EmptyState, LibraryCard } from '@hua/ui-kit/client'
import type { DocumentScope } from '@hua/documents/types'
import { BUILTIN_METHOD_ID, builtinSnapshot, defaultMethod, exportMethod, type MethodDefinition, type MethodId, type MethodSnapshot, type MethodSummary, type StepRef } from '@hua/playbooks/types'
import { filterMethods, mapPlaybookErrorKey } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import { playbooksKeys, useMethodSnapshotQuery, useMethodsPagesQuery, type PlaybooksActions } from './queries.ts'
import { MethodCard, StageCover } from './MethodCard.tsx'
import { MethodEditor } from './MethodEditor.tsx'
import { useHandler } from './useHandler.ts'
import { methodSummary } from './MethodOutline.tsx'
import { MethodPreview } from './MethodPreview.tsx'
import styles from './playbooks.module.css'

/** 调用方可以从作品直接定位到指定方法。 */
export interface MethodLibraryViewProps {
  readonly actions: PlaybooksActions
  readonly scope: DocumentScope
  readonly scopeError: ReactNode
  readonly searchQuery: string
  readonly selectedMethodId: MethodId | undefined
  readonly onSelectMethod: (methodId: MethodId | undefined) => void
  readonly onUseMethod: (method: MethodSummary) => void
  readonly t: TranslateFn
}

type Pending =
  | { kind: 'rename' | 'delete'; method: MethodSummary }
  | { kind: 'import'; method: MethodDefinition; mina: boolean }

function download(method: MethodDefinition) {
  const url = URL.createObjectURL(new Blob([exportMethod(method)], { type: 'application/json' }))
  try {
    const anchor = document.createElement('a')
    anchor.download = `${method.name.replaceAll(/[^\p{L}\p{N}._-]+/gu, '-') || 'script-playbook'}.json`
    anchor.href = url
    anchor.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** @param props - 当前项目或画布的查询、导航和新作入口。 */
export function MethodLibraryView({
  actions, scope, scopeError, searchQuery, selectedMethodId, onSelectMethod, onUseMethod, t,
}: MethodLibraryViewProps) {
  const client = useQueryClient()
  const file = useRef<HTMLInputElement>(null)
  const [position, setPosition] = useState<StepRef>()
  const [editing, setEditing] = useState<MethodSnapshot | 'new'>()
  const [pending, setPending] = useState<Pending>()
  const [name, setName] = useState('')
  const methods = useMethodsPagesQuery(actions, scope)
  const language = t('localeTag') === 'en' ? 'en' : 'zh-Hans'
  const builtin = useMemo(() => builtinSnapshot(scope, language), [scope, language])
  const active = methods.data?.pages[0]?.defaultMethod?.id ?? BUILTIN_METHOD_ID
  const detail = useMethodSnapshotQuery(actions, selectedMethodId === BUILTIN_METHOD_ID ? undefined : selectedMethodId)
  const selected = selectedMethodId === BUILTIN_METHOD_ID ? builtin : detail.data
  const card = { ...builtin, description: builtin.stages.map(stage => stage.title).join(' → ') }
  const entries = [card, ...(methods.data?.pages.flatMap(page => page.items) ?? [])]
  const visible = filterMethods(entries, searchQuery)

  const inspect = useMutation({
    mutationFn: async (picked: File) => {
      const json = await picked.text()
      const method = await actions.previewMethodImport(scope, json)
      const input: unknown = JSON.parse(json)
      const mina = !!input && typeof input === 'object' && 'format' in input && input.format === 'mina.script-playbook.v4'
      return { method, mina }
    },
    onSuccess: result => { setPending({ kind: 'import', ...result }) },
  })

  const save = useMutation({
    mutationFn: async (operation: () => Promise<MethodSnapshot | void>) => operation(),
    onSuccess: async result => {
      setPending(undefined)
      if (result) client.setQueryData(playbooksKeys.method(result.id), result)
      await client.invalidateQueries({ queryKey: playbooksKeys.methods(scope) })
    },
  })
  const read = useMutation({
    mutationFn: async ({ method, edit }: { method: MethodSummary; edit: boolean }) => {
      const snapshot = method.id === BUILTIN_METHOD_ID ? builtin : await actions.readMethod(method.id)
      if (edit) return snapshot
      download(snapshot)
      return undefined
    },
    onSuccess: snapshot => { if (snapshot) editCopy(snapshot) },
  })

  function editCopy(snapshot: MethodSnapshot) {
    onSelectMethod(undefined)
    setEditing({ ...snapshot, name: formatMessage(t(snapshot.id === BUILTIN_METHOD_ID ? 'methodPersonalName' : 'methodCopyName'), { name: snapshot.name }) })
  }

  const act = useCallback<ComponentProps<typeof MethodCard>['onAction']>((action, method) => {
    save.reset()
    inspect.reset()
    read.reset()
    switch (action) {
      case 'open': setPosition(undefined); onSelectMethod(method.id); break
      case 'use': onUseMethod(method); break
      case 'edit':
      case 'export': setPosition(undefined); read.mutate({ method, edit: action === 'edit' }); break
      case 'copy': {
        const copy = formatMessage(t('methodCopyName'), { name: method.name })
        save.mutate(() => method.id === BUILTIN_METHOD_ID ? actions.publishMethod(scope, { ...defaultMethod(language), name: copy })
          : actions.copyMethod(scope, method.id, copy))
        break
      }
      case 'rename':
      case 'delete':
        setName(method.name)
        setPending({ kind: action, method })
        break
      case 'activate':
        save.mutate(() => actions.setDefaultMethod(scope, method.id === active || method.id === BUILTIN_METHOD_ID ? null : method.id))
        break
    }
  }, [save, inspect, read, onSelectMethod, onUseMethod, t, actions, scope, language, active])

  const confirm = useCallback(() => {
    if (!pending || save.isPending) return
    switch (pending.kind) {
      case 'rename':
        if (name.trim()) save.mutate(() => actions.renameMethod(scope, pending.method.id, name.trim()))
        break
      case 'delete': save.mutate(() => actions.deleteMethod(scope, pending.method.id)); break
      case 'import': save.mutate(() => actions.publishMethod(scope, pending.method)); break
    }
  }, [pending, save, scope, actions, name])

  const create = useCallback(() => { setEditing('new') }, [])
  const close = useCallback(() => { save.reset(); setPending(undefined) }, [save])
  const closeDetail = useCallback(() => { onSelectMethod(undefined) }, [onSelectMethod])
  const copySelected = useHandler(() => { if (selected) editCopy(selected) })
  const createFromSelected = useHandler(() => {
    if (selected) { onSelectMethod(undefined); onUseMethod(selected) }
  })
  const closeEditor = useCallback(() => { setEditing(undefined) }, [])
  const published = useCallback((result: MethodSnapshot) => {
    setEditing(undefined)
    setPosition(undefined)
    onSelectMethod(result.id)
  }, [onSelectMethod])
  const refreshError = scopeError ?? (methods.isError && <div role="alert" className={styles.stateBox}>
    <p>{t('methodsError')}</p>
    <p>{t(mapPlaybookErrorKey(methods.error))}</p>
    <button type="button" className={styles.secondaryButton} onClick={() => { void methods.refetch() }}>{t('retry')}</button>
  </div>)
  if (editing) return <MethodEditor position={editing === 'new' ? undefined : position} actions={actions} scope={scope} snapshot={editing === 'new' ? undefined : editing}
    t={t} onClose={closeEditor} refreshError={refreshError}
    onPublished={published} />
  if (refreshError) return refreshError
  if (methods.isLoading) return <div data-testid="methods-loading" className={styles.stateBox} role="status">{t('methodsLoading')}</div>

  const busy = save.isPending || inspect.isPending || read.isPending
  const error = save.error ?? read.error
  const failure = error && <p role="alert" className={styles.errorAlert}>{t(mapPlaybookErrorKey(error))}</p>
  const submitLabel = t(pending?.kind === 'import' ? 'methodConfirm' : pending?.kind === 'delete' ? 'methodDelete' : 'methodRename')
  return <section data-testid="method-library-view" aria-busy={busy}>
    <div className={styles.methodToolbar}>
      <h2 className={styles.sectionTitle}>{t('methodsSectionTitle')}</h2>
      <span className={styles.countChip}>{visible.length}{methods.hasNextPage && '+'}</span>
      <div className={styles.methodActions}>
        <input type="file" hidden ref={file} accept="application/json,.json" aria-label={t('methodImport')}
          onChange={event => {
            const input = event.target.files?.[0]
            event.target.value = ''
            if (input) { save.reset(); read.reset(); inspect.mutate(input) }
          }} />
        <button type="button" disabled={busy} className={styles.secondaryButton}
          onClick={() => { file.current?.click() }}>{t(inspect.isPending ? 'methodChecking' : 'methodImport')}</button>
        <button type="button" disabled={busy} className={styles.primaryButton} onClick={create}>+ {t('newMethod')}</button>
      </div>
    </div>
    {inspect.isError && <p className={styles.errorAlert} role="alert">{t('methodInvalidFile')}</p>}
    {!pending && failure}
    {visible.length ? <div className={styles.methodGrid}>
      {visible.map(method => <MethodCard key={method.id} method={method} active={method.id === active} disabled={busy} t={t} onAction={act} />)}
      <LibraryCard name={t('newMethod')} description={t('methodBlank')} cover={<StageCover draft />}
        label={t('newMethod')} disabled={busy} onOpen={create} />
    </div> : searchQuery.trim()
      ? <EmptyState icon={<IconSearchOutlineRegular />} title={t('methodPickerNoMatches')} description={t('methodsSearchHint')} testId="methods-search-empty" />
      : <EmptyState icon={<IconSkillOutlineRegular />} title={t('methodsEmpty')} description={t('methodsEmptyHint')} testId="methods-empty" />}
    {methods.hasNextPage && <div className={styles.loadMoreRow}><button type="button" className={styles.secondaryButton}
      disabled={methods.isFetchingNextPage} onClick={() => { void methods.fetchNextPage() }}>
      {t(methods.isFetchingNextPage ? 'loadingMore' : 'loadMore')}
    </button></div>}
    {pending && <Dialog title={pending.kind === 'import' ? pending.method.name : submitLabel}
      description={pending.kind === 'import' ? methodSummary(pending.method, t) : undefined}
      size={pending.kind === 'import' ? 'lg' : pending.kind === 'delete' ? 'sm' : 'md'} busy={save.isPending} onClose={close} t={t} onSubmit={confirm}
      footer={<>
        <Button disabled={busy} onClick={close}>{t('cancel')}</Button>
        <Button type="submit" variant={pending.kind === 'delete' ? 'danger' : 'primary'}
          disabled={busy || (pending.kind === 'rename' && (!name.trim() || name.trim() === pending.method.name))}>{submitLabel}</Button>
      </>}>
      {pending.kind === 'rename' && <label className={styles.methodPreview}>{t('methodName')}
        <input data-modal-autofocus value={name} required onChange={event => { setName(event.target.value) }} /></label>}
      {pending.kind === 'delete' && <p>{formatMessage(t('methodDeleteHint'), { name: pending.method.name })}</p>}
      {pending.kind === 'import' && <>
        {pending.mina && <p>{t('methodMinaNote')}</p>}
        <MethodPreview method={pending.method} t={t} />
      </>}
      {failure}
    </Dialog>}
    {selectedMethodId && <Dialog t={t} title={selected?.name ?? t('methodDetailTitle')}
      description={selected && methodSummary(selected, t)} size="lg" testId="method-snapshot-detail"
      onClose={closeDetail}
      footer={selected && <>
        <Button onClick={copySelected}>{t('editCopy')}</Button>
        <Button variant="primary" data-testid="method-use-to-create" onClick={createFromSelected}>{t('useMethodToCreate')}</Button>
      </>}>
      {selected ? <MethodPreview key={selected.id} method={selected} t={t} onSelect={setPosition} /> : detail.isError ? <div role="alert">
        <p>{t('methodDetailError')}</p>
        <button type="button" className={styles.secondaryButton} onClick={() => { void detail.refetch() }}>{t('retry')}</button>
      </div> : <p role="status">{t('methodDetailLoading')}</p>}
    </Dialog>}
  </section>
}
