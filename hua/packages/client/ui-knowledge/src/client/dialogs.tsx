/** 新建、粘贴、重命名、移动、恢复，以及处理冲突和未保存修改的弹窗。 */
import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import type { KnowledgeDeleted, KnowledgeEntry } from '@hua/knowledge/types'
import { Button, Dialog, Field, FormDialog, Notice, Select, TextArea, TextInput } from '@hua/ui-kit/client'
import type { DraftState } from './draft.ts'
import css from './knowledge.module.css'
import { baseName, extensionOf, folderOf, ROOT, titleOf, toEditor } from './text.ts'
import { errorCode, errorKey, type KnowledgeTranslate } from './types.ts'
import { useHandler } from './useHandler.ts'

/** 需要填写表单的操作。 */
export type FormRequest =
  | { readonly type: 'newFile' | 'newFolder' | 'pasteText'; readonly folder: string; readonly text?: string }
  | { readonly type: 'rename' | 'move'; readonly entry: KnowledgeEntry }

/** 表单填写结果。 */
export interface FormResult {
  readonly name: string
  readonly folder: string
  readonly text: string
}

interface FormProps {
  readonly request: FormRequest
  readonly folders: readonly string[]
  readonly t: KnowledgeTranslate
  readonly onClose: () => void
  readonly onSubmit: (result: FormResult) => Promise<void>
}

/** 显示资料名或文件夹名，资料不带扩展名。 */
export function displayName(entry: KnowledgeEntry): string {
  return entry.kind === 'file' ? titleOf(entry.path) : baseName(entry.path)
}

/** 新建与整理共用的表单。失败时保留已填写的内容。 */
export function EntryForm({ request, folders, t, onClose, onSubmit }: FormProps) {
  const entry = 'entry' in request ? request.entry : undefined
  const [name, setName] = useState(entry ? displayName(entry) : '')
  const [folder, setFolder] = useState(entry ? folderOf(entry.path) : 'folder' in request ? request.folder : ROOT)
  const [text, setText] = useState('text' in request ? request.text ?? '' : '')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ readonly field?: 'name' | 'text'; readonly message: string }>()
  const { type } = request
  const paste = type === 'pasteText'
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setName(event.currentTarget.value)
    setProblem(undefined)
  }, [])
  const changeText = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    setText(event.currentTarget.value)
    setProblem(undefined)
  }, [])
  const changeFolder = useCallback((value: string) => {
    setFolder(value)
    setProblem(undefined)
  }, [])
  const submit = useCallback(() => {
    if (type !== 'move' && !name.trim()) {
      setProblem({ field: 'name', message: t('nameRequired') })
      return
    }
    if (paste && !text.trim()) {
      setProblem({ field: 'text', message: t('textRequired') })
      return
    }
    setBusy(true)
    onSubmit({ name: name.trim(), folder, text }).catch((error: unknown) => {
      const named = type !== 'move' && ['knowledge/exists', 'knowledge/invalid-name'].includes(errorCode(error) ?? '')
      setProblem({ ...(named && { field: 'name' as const }), message: t(errorKey(error)) })
      setBusy(false)
    })
  }, [folder, name, onSubmit, paste, t, text, type])
  const targets = entry?.kind === 'folder' ? folders.filter(path => !(path + '/').startsWith(entry.path + '/')) : folders
  const unchanged = entry && (type === 'move' ? folder === folderOf(entry.path) : name.trim() === displayName(entry))
  return <FormDialog t={t} title={t(type)} busy={busy} dirty={!!text || (!entry && !!name)} onClose={onClose} onSubmit={submit}
    submitLabel={t(type === 'move' ? 'move' : entry ? 'save' : 'create')} submitDisabled={!!unchanged}
    error={problem && !problem.field ? problem.message : undefined}>
    {type !== 'move' && <Field label={t('name')} error={problem?.field === 'name' ? problem.message : undefined}>
      <TextInput data-modal-autofocus="" value={name} maxLength={120} disabled={busy} onChange={changeName} />
    </Field>}
    {type !== 'rename' && <Field label={t('folder')}>
      <Select value={folder} disabled={busy} onChange={changeFolder} options={targets.map(path => ({
        value: path, label: path === ROOT ? t('rootFolder') : path.slice(ROOT.length + 1),
      }))} />
    </Field>}
    {paste && <Field label={t('text')} error={problem?.field === 'text' ? problem.message : undefined}>
      <TextArea value={text} rows={12} disabled={busy} onChange={changeText} />
    </Field>}
  </FormDialog>
}

function DeletedRow({ item, busy, recover, t }: {
  readonly item: KnowledgeDeleted
  readonly busy: boolean
  readonly recover: (item: KnowledgeDeleted) => Promise<void>
  readonly t: KnowledgeTranslate
}) {
  const restore = useCallback(() => { void recover(item) }, [item, recover])
  const folder = folderOf(item.original).slice(ROOT.length + 1)
  const time = new Date(item.deletedAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
  return <li>
    <span className={css.deletedText}>
      <strong>{titleOf(item.original)}</strong>
      <span>{[folder, time].filter(Boolean).join(' · ')}</span>
    </span>
    <Button disabled={busy} aria-label={`${t('restore')} ${titleOf(item.original)}`} onClick={restore}>{t('restore')}</Button>
  </li>
}

interface DeletedProps {
  readonly load: () => Promise<readonly KnowledgeDeleted[]>
  readonly restore: (item: KnowledgeDeleted) => Promise<void>
  readonly t: KnowledgeTranslate
  readonly onClose: () => void
}

/** 列出 .trash 中可恢复的内容。 */
export function DeletedDialog({ load, restore, t, onClose }: DeletedProps) {
  const [items, setItems] = useState<readonly KnowledgeDeleted[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const reload = useCallback(async () => {
    try {
      setItems(await load())
    } catch (reason) {
      setError(reason)
    }
  }, [load])
  useEffect(() => { void reload() }, [reload])
  const recover = useCallback(async (item: KnowledgeDeleted) => {
    setBusy(true)
    setError(undefined)
    try {
      await restore(item)
    } catch (reason) {
      setError(reason)
    }
    await reload()
    setBusy(false)
  }, [reload, restore])
  return <Dialog size="md" t={t} title={t('deleted')} description={t('deletedHint')} onClose={onClose}>
    {error !== undefined && <Notice tone="error">{t(errorKey(error))}</Notice>}
    {items?.length === 0 && <p className={css.note}>{t('deletedEmpty')}</p>}
    {!items && error === undefined && <p className={css.note} role="status">{t('loading')}</p>}
    {!!items?.length && <ul className={css.deleted}>
      {items.map(item => <DeletedRow key={item.path} item={item} busy={busy} recover={recover} t={t} />)}
    </ul>}
  </Dialog>
}

interface ConflictProps {
  readonly state: DraftState
  readonly t: KnowledgeTranslate
  readonly onClose: () => void
  readonly onResolve: (choice: 'mine' | 'theirs' | 'both') => Promise<void>
}

/** 并排显示两份内容，关闭弹窗不作选择，编辑区继续保留本地修改。 */
export function ConflictDialog({ state, t, onClose, onResolve }: ConflictProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const current = state.conflict?.current
  const name = titleOf(state.path ?? '')
  const choose = useHandler((choice: 'mine' | 'theirs' | 'both') => {
    setBusy(true)
    setError(undefined)
    onResolve(choice).catch((reason: unknown) => { setError(reason) }).finally(() => { setBusy(false) })
  })
  const mine = useCallback(() => { choose('mine') }, [choose])
  const theirs = useCallback(() => { choose('theirs') }, [choose])
  const both = useCallback(() => { choose('both') }, [choose])
  return <Dialog size="lg" t={t} title={t('conflictTitle')} busy={busy} onClose={onClose} testId="knowledge-conflict"
    description={t(current ? 'conflictHint' : 'conflictDeletedHint', { name })} footer={<>
      <Button disabled={busy} onClick={theirs}>{t(current ? 'useTheirs' : 'dropMine')}</Button>
      {current && <Button disabled={busy} onClick={both}>{t('keepBoth')}</Button>}
      <Button variant="primary" busy={busy} onClick={mine}>{t(current ? 'useMine' : 'restoreMine')}</Button>
    </>}>
    {error !== undefined && <Notice tone="error">{t(errorKey(error))}</Notice>}
    <div className={css.compare}>
      <section aria-label={t('conflictMine')}><h3>{t('conflictMine')}</h3><pre tabIndex={0}>{state.value}</pre></section>
      <section aria-label={t('conflictTheirs')}><h3>{t('conflictTheirs')}</h3>
        {current ? <pre tabIndex={0}>{toEditor(current.text)}</pre> : <p className={css.note}>{t('conflictDeleted')}</p>}
      </section>
    </div>
  </Dialog>
}

/** 保存失败时，由用户决定放弃修改还是留在当前资料。 */
export function LeaveDialog({ path, t, onStay, onDrop }: {
  readonly path: string
  readonly t: KnowledgeTranslate
  readonly onStay: () => void
  readonly onDrop: () => void
}) {
  return <Dialog size="sm" t={t} title={t('leaveTitle')} description={t('leaveHint', { name: titleOf(path) })} onClose={onStay} footer={<>
    <Button variant="danger" onClick={onDrop}>{t('leaveDrop')}</Button>
    <Button variant="primary" data-modal-autofocus="" onClick={onStay}>{t('leaveStay')}</Button>
  </>} />
}

/** @param path - 移动或重命名前的资料。 @param result - 表单内容。 @param type - 操作。 @returns 新路径。 */
export function targetPath(entry: KnowledgeEntry, result: FormResult, type: 'rename' | 'move'): string {
  return type === 'move'
    ? `${result.folder}/${baseName(entry.path)}`
    : `${folderOf(entry.path)}/${result.name}${entry.kind === 'file' ? extensionOf(entry.path) : ''}`
}
