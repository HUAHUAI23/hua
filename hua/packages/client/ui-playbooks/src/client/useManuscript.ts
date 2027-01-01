/** 当前步骤已采用的稿件：版本、未保存修改与写入。未保存的修改保存在本机。 */
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { DocumentContent, DocumentId, DocumentVersionMeta } from '@hua/documents/types'
import { sameBasis, type Checkpoint, type ScriptView } from '@hua/playbooks/types'
import { isDocumentVersionConflict, mapPlaybookErrorKey } from './domain.ts'
import type { PlaybooksLocaleKey } from './locales.ts'
import { useHandler } from './useHandler.ts'
import type { PlaceStore } from './place.ts'
import type { PlaybooksActions } from './queries.ts'

/** 从文档服务读取的当前稿。 */
export interface ManuscriptContent {
  readonly current: DocumentContent
  readonly history: readonly DocumentVersionMeta[]
}

/** 稿件状态与操作。 */
export interface ManuscriptState {
  readonly saved: Checkpoint | undefined
  readonly data: ManuscriptContent | undefined
  /** 当前依据既不匹配原采用稿，也不匹配本步可用输入。 */
  readonly needsSync: boolean
  /** 作品可提供一组与当前稿不同的完整依据。 */
  readonly canSync: boolean
  readonly loading: boolean
  readonly busy: boolean
  readonly editorLocked: boolean
  readonly failure: PlaybooksLocaleKey | undefined
  /** 编辑器中的正文，含未保存的修改。 */
  readonly text: string
  readonly dirty: boolean
  /** 稿件在别处改过，保存未覆盖它。 */
  readonly conflict: boolean
  readonly edit: (text: string) => void
  /** 接受选段后保存，作品有活动运行时只更新本机草稿。 */
  readonly applySuggestion: (text: string) => void
  /** 冲突后 force 以最新版本为基础保存自己的内容。 */
  readonly save: (force?: boolean) => Promise<boolean>
  readonly discard: () => void
  /** 仅按预览时的版本追加，不能覆盖本机未保存的稿件。 */
  readonly applyChange: (content: string, expected: number) => Promise<void>
  /** 核对后只更新依据，另存为待采用的新版本。 */
  readonly syncBasis: () => Promise<void>
  readonly restore: (version: number) => Promise<void>
  /** 采用未确认的当前稿，未保存的修改先保存。 */
  readonly amend: () => Promise<void>
  readonly retry: () => void
}

/**
 * @param options - Host 操作、本机记录、焦点视图和写入后的刷新。
 * @returns 焦点步骤的稿件。尚未采用过时 `saved` 为空。
 */
export function useManuscript({ actions, place, view, reload, paused }: {
  readonly actions: PlaybooksActions
  readonly place: PlaceStore
  readonly view: ScriptView | undefined
  readonly reload: () => void
  readonly paused: boolean
}): ManuscriptState {
  const saved = view?.checkpoints.at(-1)
  const id = saved?.documentId
  const [, setEdits] = useState(0)
  const [operation, setOperation] = useState<'save' | 'exclusive' | 'retry'>()
  const busy = operation !== undefined
  const [conflict, setConflict] = useState<DocumentId>()
  const [failure, setFailure] = useState<{ readonly id: DocumentId, readonly key: PlaybooksLocaleKey }>()
  const unsaved = id === undefined ? undefined : place.read().drafts[id]
  const query = useQuery({
    queryKey: ['hua', 'playbooks', 'draft', id, view?.revision, view?.changes],
    enabled: Boolean(saved),
    // 助手可直接更新 DOC 而不改作品修订号。本机编辑与写入期间保留所见版本。
    refetchInterval: unsaved || busy || paused ? false : 10_000,
    // 同一份稿件刷新时保留正文，编辑器不重建。
    placeholderData: (previous: ManuscriptContent | undefined) => previous?.current.documentId === id ? previous : undefined,
    queryFn: async (): Promise<ManuscriptContent> => {
      if (!saved) throw new Error('Missing checkpoint')
      const [current, history] = await Promise.all([actions.readDraft(saved.documentId), actions.draftHistory(saved.documentId)])
      return { current, history }
    },
  })
  const data = query.data
  const refs = view?.references
  const matches = !!data && !!refs && sameBasis(data.current.basisRefs, refs)
  const needsSync = !!data && !!saved && !matches && !sameBasis(data.current.basisRefs, saved.inputs)
  const canSync = !!data && !!refs && !matches && !view.activeRun
  const text = unsaved ? unsaved.content : data?.current.content ?? ''
  const dirty = unsaved !== undefined && unsaved.content !== data?.current.content

  function remember(content: string | undefined, base = 0) {
    if (!id) return
    const { [id]: _, ...others } = place.read().drafts
    place.write({ drafts: content === undefined ? others : { ...others, [id]: { base, content } } })
    setEdits(count => count + 1)
  }

  // 等查询读到写入的版本再移除本机副本，避免刷新期间编辑器收到旧正文。
  useEffect(() => {
    if (!id || !unsaved || dirty || busy || data?.current.version !== unsaved.base) return
    const drafts = place.read().drafts
    if (drafts[id] !== unsaved) return
    const { [id]: _, ...others } = drafts
    place.write({ drafts: others })
    setEdits(count => count + 1)
  }, [id, unsaved, dirty, busy, data, place])

  // 活动运行的报价绑定了直接和间接依据的文档版本。其他步骤仍可编辑本机草稿。
  const writesPaused = paused || busy || !!view?.activeRun
  async function submit(write: () => Promise<void>, mode: 'save' | 'exclusive' = 'exclusive'): Promise<boolean> {
    if (!id || writesPaused) return false
    setOperation(mode)
    setFailure(undefined)
    try {
      await write()
      return true
    } catch (cause) {
      if (isDocumentVersionConflict(cause)) setConflict(id)
      else setFailure({ id, key: mapPlaybookErrorKey(cause) })
      return false
    } finally {
      reload()
      await query.refetch()
      setOperation(undefined)
    }
  }

  async function store(expected: number, content = text): Promise<number> {
    if (!id) throw new Error('Missing checkpoint')
    const { version } = await actions.saveSource(id, content, expected)
    const latest = place.read().drafts[id]
    if (latest && latest.base === (unsaved?.base ?? expected)) remember(latest.content, version)
    setConflict(undefined)
    return version
  }

  const save = useHandler(async (force = false) => {
    if (!data || !unsaved || !dirty) return true
    return submit(async () => { await store(force ? data.current.version : unsaved.base) }, 'save')
  })
  const blocked = writesPaused || query.isFetching || !data || query.isError
    || (id !== undefined && (conflict === id || failure?.id === id))
  useEffect(() => {
    if (blocked || !dirty) return
    // 本机草稿随输入更新。等短暂停顿结束后再向 DOC 追加不可变版本。
    const timer = setTimeout(() => { void save() }, 4000)
    return () => { clearTimeout(timer) }
  }, [blocked, dirty, id, text, save])

  return {
    saved,
    data,
    needsSync,
    canSync,
    loading: query.isLoading,
    busy: busy || (query.isFetching && ((!data && !query.errorUpdatedAt) || query.isPlaceholderData)),
    editorLocked: paused || operation === 'exclusive',
    failure: failure && failure.id === id ? failure.key : query.isError ? 'draftError' : undefined,
    text,
    dirty,
    conflict: conflict !== undefined && conflict === id,
    edit: content => {
      if (!data) return
      setFailure(undefined)
      if (operation !== 'save' && content === data.current.content) remember(undefined)
      else remember(content, unsaved ? unsaved.base : data.current.version)
    },
    applySuggestion: content => {
      if (!data || paused || busy || !id || conflict === id) return
      const base = unsaved?.base ?? data.current.version
      setFailure(undefined)
      remember(content, base)
      void submit(async () => { await store(base, content) }, 'save')
    },
    save,
    discard: () => {
      remember(undefined)
      setConflict(undefined)
    },
    applyChange: async (content, expected) => {
      if (!id || dirty || expected !== data?.current.version || content === data.current.content) return
      await submit(async () => { await actions.saveSource(id, content, expected) })
    },
    syncBasis: async () => {
      if (!id || !view || !data || !refs || !canSync || dirty || conflict === id) return
      const { current } = data
      await submit(async () => {
        const latest = await actions.readScript(view.id, view.focus)
        if (latest.activeRun || latest.revision !== view.revision || !latest.references || !sameBasis(refs, latest.references)) {
          setFailure({ id, key: 'errorStaleInput' })
          return
        }
        await actions.saveSource(id, current.content, current.version, refs.map(({ documentId, version }) => ({ documentId, version })))
      })
    },
    restore: async version => {
      if (!id || !data) return
      await submit(async () => { await actions.restoreDraft(id, version, data.current.version) })
    },
    amend: async () => {
      if (!id || !data || !view || needsSync) return
      await submit(async () => {
        const version = unsaved && dirty ? await store(unsaved.base) : data.current.version
        await actions.amend({ ...view.focus, scriptId: view.id, expectedRevision: view.revision }, { documentId: id, version })
      })
    },
    retry: () => {
      if (dirty && failure?.id === id && data && !busy && !paused && !query.isError) {
        // 运行期间的重试解除失败暂停，结束后再由自动保存写入。
        if (view?.activeRun) setFailure(undefined)
        else void save()
        return
      }
      if (busy) return
      setFailure(undefined)
      setOperation('retry')
      reload()
      void query.refetch().finally(() => { setOperation(undefined) })
    },
  }
}
