/** 知识库页面：左侧是目录和搜索，右侧直接编辑文件。 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  IconDatabaseOutlineRegular, IconChevronLeftOutlineRegular, IconPlusOutlineRegular, Menu,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { LibraryHome, type Selection, type Workspace } from './LibraryHome.tsx'
import { Workspaces } from './Workspaces.tsx'
import { dropped, importSources, type Source } from './import.ts'
import type { KnowledgeLocaleKey } from './locales.ts'
import type { CollectionId, KnowledgeDeleted, KnowledgeEntry, KnowledgeMatches, KnowledgeScope, KnowledgeTree } from '@hua/knowledge/types'
import { Button, CloseButton, EmptyState, KnowledgeCover, ToolbarButton } from '@hua/ui-kit/client'
import { ConflictDialog, DeletedDialog, displayName, EntryForm, LeaveDialog, targetPath, type FormRequest, type FormResult } from './dialogs.tsx'
import { Draft } from './draft.ts'
import { Editor } from './Editor.tsx'
import css from './knowledge.module.css'
import { buildTree, folderOf, movedPath, ROOT, titleOf } from './text.ts'
import { EntryMenu, Matches, Tree, type EntryAction } from './Tree.tsx'
import { errorCode, errorKey, type KnowledgeActions, type KnowledgeTranslate } from './types.ts'
import { useHandler } from './useHandler.ts'

/** 页面由插件入口注入 Host 操作和翻译函数。 */
export interface KnowledgePageProps {
  readonly actions: KnowledgeActions
  readonly startChat: (library: CollectionId) => Promise<KnowledgeLocaleKey | undefined>
  readonly takeTarget?: () => Selection | 'new' | undefined
  readonly t: KnowledgeTranslate
}

/** 先处理未保存的修改，再执行会离开当前资料的操作。 */
type Guard = (go: () => void) => void

function Heading({ children }: { readonly children: ReactNode }) {
  return <header className={css.heading} data-window-drag>{children}</header>
}

interface Shelf {
  readonly projects: readonly Workspace[]
  readonly libraries: Awaited<ReturnType<KnowledgeActions['libraries']>>
}

/** 工作区变化只刷新引用列表，编辑中的资料始终属于打开的库。 */
export function KnowledgePage({ actions, startChat, t, takeTarget }: KnowledgePageProps) {
  const [shelf, setShelf] = useState<Shelf>()
  const [failed, setFailed] = useState(false)
  const [creating, setCreating] = useState(false)
  const created = useHandler(() => { setCreating(false) })
  const [selection, select] = useState<Selection>()
  useEffect(() => {
    const next = takeTarget?.()
    if (next === 'new') setCreating(true)
    else if (next) select(next)
  }, [takeTarget])
  const [query, setQuery] = useState('')
  const generation = useRef(0)
  const load = useCallback(async () => {
    const request = ++generation.current
    try {
      const [libraries, directory] = await Promise.all([actions.libraries(), actions.workspaces()])
      const visible = (directory.workspaces ?? []).filter(item => item.registered || item.projectId === directory.currentProjectId)
      const title = (name: string) => name === 'default-workspace' ? t('defaultWorkspace') : name
      const projects = await Promise.all(visible.map(async ({ projectId: id, title: name }) => {
        const duplicate = visible.some(item => item.projectId !== id && title(item.title) === title(name))
        const refs = await actions.references(id)
        return { id, label: title(name) + (duplicate ? ' · ' + id.slice(-6) : ''),
          libraries: new Set(refs.filter(item => item.enabled).map(item => item.libraryId)) }
      }))
      if (request !== generation.current) return
      setFailed(false)
      setShelf({ libraries, projects })
    } catch (_error) {
      if (request === generation.current) setFailed(true)
    }
  }, [actions, t])
  const refresh = useCallback(() => { void load() }, [load])
  const back = useHandler(() => { select(undefined); refresh() })
  useEffect(() => {
    refresh()
    const stop = actions.onWorkspaceChange?.(refresh)
    window.addEventListener('focus', refresh)
    return () => { generation.current++; stop?.(); window.removeEventListener('focus', refresh) }
  }, [actions, refresh])
  return <main className={css.page} data-testid="hua-knowledge">
    {failed && <div className={css.feedback} role="alert">{t('loadFailed')}<Button onClick={refresh}>{t('retry')}</Button></div>}
    {selection ? <Sources startChat={startChat} key={selection.library.id} actions={actions} t={t} selection={selection} projects={shelf?.projects ?? []}
      reload={load} back={back}/> : shelf
      ? <LibraryHome Heading={Heading} actions={actions} t={t} {...shelf} query={query} setQuery={setQuery} open={select} creatingInitially={creating} onCreated={created}/>
      : !failed && <div className={css.blank} role="status"><p>{t('loading')}</p></div>}
  </main>
}

interface Feedback {
  readonly message: string
  readonly undo?: KnowledgeDeleted
}

function Sources({ selection, projects, actions, startChat, t, back, reload }: KnowledgePageProps & {
  readonly selection: Selection
  readonly projects: readonly Workspace[]
  readonly back: () => void
  readonly reload: () => Promise<void>
}) {
  const { library, path: initial } = selection
  const libraryId = library.id
  const scope = useMemo<KnowledgeScope>(() => ({ libraryId }), [libraryId])
  const [pinned, setPinned] = useState<ReadonlySet<string>>(new Set())
  const [pinBusy, setPinBusy] = useState(false)
  const [draft] = useState(() => new Draft({
    read: path => actions.read(scope, path),
    write: (path, text, version) => actions.write(scope, path, text, version),
    createCopy: (path, text) => actions.create(scope, { kind: 'file', folder: folderOf(path), name: path.slice(folderOf(path).length + 1), text, keepBoth: true }),
    isMissing: error => errorCode(error) === 'knowledge/missing',
  }))
  const state = useSyncExternalStore(draft.subscribe, draft.getSnapshot)
  const [tree, setTree] = useState<KnowledgeTree>()
  const [error, setError] = useState<unknown>()
  const [revision, setRevision] = useState(0)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [folder, setFolder] = useState(initial ? folderOf(initial) : ROOT)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<KnowledgeMatches>()
  const [adding, setAdding] = useState(false)
  const [request, setRequest] = useState<FormRequest>()
  const [showDeleted, setShowDeleted] = useState(false)
  const [showConflict, setShowConflict] = useState(false)
  const [leave, setLeave] = useState<() => void>()
  const [feedback, setFeedback] = useState<Feedback | undefined>(selection.message ? { message: selection.message } : undefined)
  const [importing, setImporting] = useState(false)
  const book = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const turn = ++latest.current
    try {
      const [next, paths] = await Promise.all([actions.list(scope), actions.pinned(libraryId)])
      if (turn !== latest.current) return
      setPinned(new Set(paths))
      setTree(next)
      setError(undefined)
      setRevision(turn)
    } catch (reason) {
      if (turn === latest.current) setError(reason)
    }
  }, [actions, libraryId, scope])

  const pin = useHandler(async (path: string, enabled: boolean) => {
    setPinBusy(true)
    try {
      await actions.setAlways(libraryId, path, enabled)
      await load()
    } catch (reason) {
      setFeedback({ message: t(errorKey(reason)) })
    } finally {
      setPinBusy(false)
    }
  })

  const togglePin = useHandler((path: string, enabled: boolean) => { void pin(path, enabled) })
  useEffect(() => { if (initial) void draft.open(initial) }, [draft, initial])

  const refresh = useCallback(() => {
    void load()
    void draft.refresh()
  }, [draft, load])

  useEffect(() => {
    void load()
    return actions.watch(scope, refresh)
  }, [actions, load, refresh, scope])

  useEffect(() => {
    const save = () => { void draft.flush() }
    window.addEventListener('focus', refresh)
    window.addEventListener('blur', save)
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('blur', save)
      window.removeEventListener('pagehide', save)
      draft.dispose()
    }
  }, [draft, refresh])

  const guard = useCallback<Guard>(go => {
    void draft.flush().then(saved => {
      if (saved) go()
      else if (draft.getSnapshot().conflict) setShowConflict(true)
      else setLeave(() => go)
    })
  }, [draft])
  useEffect(() => {
    return actions.deferLeave(guard)
  }, [actions, guard])

  const term = query.trim()
  useEffect(() => {
    setMatches(undefined)
    if (!term) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      actions.search(scope, term, controller.signal).then(result => {
        if (!controller.signal.aborted) setMatches(result)
      }, (reason: unknown) => {
        if (!controller.signal.aborted) setFeedback({ message: t(errorKey(reason)) })
      })
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [actions, revision, scope, t, term])

  const entries = tree?.entries ?? []
  const folders = [ROOT, ...entries.filter(entry => entry.kind === 'folder').map(entry => entry.path).toSorted()]
  const nodes = useMemo(() => buildTree(tree?.entries ?? []), [tree])
  // 文件夹在别处被删除后，新建回到最外层。
  const target = folders.includes(folder) ? folder : ROOT

  const open = useCallback((path: string) => {
    if (draft.getSnapshot().path === path && draft.getSnapshot().phase === 'ready') return
    guard(() => {
      setFolder(folderOf(path))
      void draft.open(path)
    })
  }, [draft, guard])

  const toggle = useCallback((path: string) => {
    setFolder(path)
    setCollapsed(previous => {
      const next = new Set(previous)
      if (!next.delete(path)) next.add(path)
      return next
    })
  }, [])

  const affects = (path: string) => {
    const current = draft.getSnapshot().path
    return current !== undefined && (current === path || current.startsWith(path + '/'))
  }

  const remove = async (entry: KnowledgeEntry) => {
    try {
      const undo = await actions.remove(scope, entry.path)
      if (affects(entry.path)) await draft.open()
      setFeedback({ message: t('removed', { name: displayName(entry) }), undo })
    } catch (reason) {
      setFeedback({ message: t(errorKey(reason)) })
    }
    await load()
  }

  const act = useHandler((action: EntryAction, entry: KnowledgeEntry) => {
    if (action === 'newFile' || action === 'newFolder') setRequest({ type: action, folder: entry.path })
    else {
      const go = () => {
        if (action === 'remove') void remove(entry)
        else setRequest({ type: action, entry })
      }
      if (affects(entry.path)) guard(go)
      else go()
    }
  })

  const submit = useCallback(async (result: FormResult) => {
    if (!request) return
    if (request.type === 'rename' || request.type === 'move') {
      const { path } = request.entry
      const moved = targetPath(request.entry, result, request.type)
      await actions.move(scope, path, moved)
      const current = draft.getSnapshot().path
      if (current !== undefined && movedPath(current, path, moved) !== current) draft.rename(movedPath(current, path, moved))
      setCollapsed(previous => new Set([...previous].map(item => movedPath(item, path, moved))))
      setFolder(previous => movedPath(previous, path, moved))
    } else {
      const kind = request.type === 'newFolder' ? 'folder' : 'file'
      const created = await actions.create(scope, { kind, folder: result.folder, name: result.name, text: result.text })
      setCollapsed(previous => new Set([...previous].filter(item => !(created + '/').startsWith(item + '/'))))
      if (kind === 'file') open(created)
      else setFolder(created)
    }
    setRequest(undefined)
    setQuery('')
    await load()
  }, [actions, draft, load, open, request, scope])

  const upload = async (files: readonly Source[]) => {
    if (importing || !files.length) return
    setImporting(true)
    const { created, message } = await importSources(actions, libraryId, target, files, t)
    setImporting(false)
    setFeedback({ message })
    setQuery('')
    await load()
    if (created.length === 1 && created[0]) open(created[0])
  }

  const recover = useCallback(async (item: KnowledgeDeleted) => {
    const path = await actions.restore(scope, item.path)
    setFeedback({ message: t('restored', { name: titleOf(path) }) })
    await load()
  }, [actions, load, scope, t])
  const undo = useHandler(() => {
    if (feedback?.undo) recover(feedback.undo).catch((reason: unknown) => { setFeedback({ message: t(errorKey(reason)) }) })
  })

  const resolve = useCallback(async (choice: 'mine' | 'theirs' | 'both') => {
    const { path = '' } = draft.getSnapshot()
    const name = t('copyName', { name: titleOf(path) }) + path.slice(folderOf(path).length + 1 + titleOf(path).length)
    const copy = await draft.resolve(choice, `${folderOf(path)}/${name}`)
    if (copy) setFeedback({ message: t('copied', { name: titleOf(copy) }) })
    setShowConflict(false)
    await load()
  }, [draft, load, t])

  const add = useHandler((id: string) => {
    setAdding(false)
    if (id === 'importFiles') picker.current?.click()
    else if (id === 'newFile' || id === 'newFolder' || id === 'pasteText') setRequest({ type: id, folder: target })
  })
  const toggleAdding = useCallback(() => { setAdding(value => !value) }, [])
  const closeAdding = useCallback(() => { setAdding(false) }, [])
  const openDeleted = useCallback(() => { setShowDeleted(true) }, [])
  const dismiss = useCallback(() => { setFeedback(undefined) }, [])
  const loadDeleted = useCallback(() => actions.listDeleted(scope), [actions, scope])
  const close = useCallback(() => { setRequest(undefined) }, [])
  const closeDeleted = useCallback(() => { setShowDeleted(false) }, [])
  const closeConflict = useCallback(() => { setShowConflict(false) }, [])
  const openConflict = useCallback(() => { setShowConflict(true) }, [])
  const stay = useCallback(() => { setLeave(undefined) }, [])
  const drop = useHandler(() => {
    void draft.open()
    setLeave(undefined)
    leave?.()
  })

  const paste = useHandler((event: ClipboardEvent) => {
    // 在空白处点击后粘贴事件会发到 body，输入框和其他面板仍由各自的编辑器处理。
    const element = event.target
    if (event.defaultPrevented || request || showDeleted || showConflict || leave || !event.clipboardData) return
    if (!(element instanceof HTMLElement) || element.isContentEditable || element.closest('input, textarea, [role="dialog"]')) return
    if (element !== document.body && !book.current?.contains(element)) return
    const text = event.clipboardData.getData('text/plain')
    if (!text.trim()) return
    event.preventDefault()
    setRequest({ type: 'pasteText', folder: target, text })
  })
  useEffect(() => {
    document.addEventListener('paste', paste)
    return () => { document.removeEventListener('paste', paste) }
  }, [paste])

  const [starting, setStarting] = useState(false)
  const begin = useHandler(() => {
    if (starting) return
    guard(() => {
      setStarting(true)
      void startChat(libraryId).then(problem => {
        if (problem) setFeedback({ message: t(problem) })
      }, () => { setFeedback({ message: t('chatFailed') }) }).finally(() => { setStarting(false) })
    })
  })
  const goBack = useHandler(() => { guard(back) })
  const empty = tree && !entries.length && !tree.truncated && state.path === undefined
  const deletedButton = <Button variant="ghost" onClick={openDeleted}>{t('deleted')}</Button>
  const current: KnowledgeEntry | undefined = state.path === undefined ? undefined : { path: state.path, kind: 'file' }
  const addMenu = <Menu portal autoFocus align="end" open={adding} onClose={closeAdding} onSelect={add}
    anchor={<Button variant="primary" busy={importing} aria-haspopup="menu" aria-expanded={adding}
      onClick={toggleAdding}><IconPlusOutlineRegular size={16} aria-hidden="true" />{t('add')}</Button>}
    items={(['newFile', 'newFolder', 'importFiles', 'pasteText'] as const).map(id => ({ id, label: t(id) }))} />
  return <div ref={book} className={css.book} onDragOver={event => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault()
  }} onDrop={event => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    if (event.target instanceof Node && event.currentTarget.contains(event.target)) void upload(dropped(event.dataTransfer))
  }}>
    <Heading>
      <ToolbarButton label={t('back')} className={css.back} onClick={goBack}><IconChevronLeftOutlineRegular size={18}/></ToolbarButton>
      <KnowledgeCover cover={library.cover} width={66}/>
      <div className={css.details}>
        <h1>{library.name}</h1>
        {tree && <small>{t('count', { count: String(tree.entries.filter(item => item.kind === 'file').length) + (tree.truncated ? '+' : '') })}</small>}
        <Workspaces projects={projects} libraryId={libraryId} reload={reload} t={t} actions={actions}/>
      </div>
      <Button busy={starting} onClick={begin}>{t('startChat')}</Button>
      {addMenu}
    </Heading>
    <input ref={picker} hidden multiple type="file" accept=".md,.markdown,.txt" data-testid="knowledge-import" onChange={event => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      if (files.length) void upload(files)
    }} />
    {!tree ? <div className={css.blank} role={error === undefined ? 'status' : 'alert'}>
      <p>{error === undefined ? t('loading') : t(errorKey(error))}</p>
      {error !== undefined && <Button onClick={refresh}>{t('retry')}</Button>}
    </div>
      : empty ? <div className={css.emptyPage} data-testid="knowledge-empty">
        <EmptyState icon={<IconDatabaseOutlineRegular />} title={t('emptyTitle')} description={t('emptyHint')} />
        <footer>{deletedButton}</footer>
      </div>
        : <div className={css.columns}>
          <aside aria-label={t('tree')}>
            <div className={css.tools}>
              <input type="search" value={query} maxLength={200} aria-label={t('search')} placeholder={t('search')}
                onChange={event => { setQuery(event.currentTarget.value) }} />
              <span>{t('always')}</span>
            </div>
            <div className={css.list}>
              {error !== undefined && <p className={css.note} role="alert">{t(errorKey(error))}</p>}
              {term ? !matches ? <p className={css.note} role="status">{t('loading')}</p>
                : matches.items.length ? <Matches t={t} pinned={pinned} onPin={togglePin} pinBusy={pinBusy} items={matches.items} selected={state.path} onOpen={open} />
                  : <p className={css.note} role="status">{t('searchEmpty')}</p>
                : <Tree libraryId={libraryId} opening={actions.opening} revision={revision}
                  pinned={pinned} onPin={togglePin} pinBusy={pinBusy} nodes={nodes} collapsed={collapsed} selected={state.path} onToggle={toggle} onOpen={open} onAction={act} t={t} />}
              {(term ? matches?.truncated : tree.truncated) && <p className={css.note}>{t(term ? 'searchCut' : 'treeCut')}</p>}
            </div>
            <footer>
              <button type="button" className={css.drop} disabled={importing} onClick={() => { add('pasteText') }}>{t('drop')}</button>
              <p className={css.note}>{t('alwaysHint')}</p>
              {deletedButton}
            </footer>
          </aside>
          <Editor draft={draft} state={state} t={t} onConflict={openConflict}
            menu={current && <EntryMenu entry={current} t={t} onAction={act} />} />
        </div>}
    {feedback && <div className={css.feedback} role="status">
      <span>{feedback.message}</span>
      {feedback.undo && <Button variant="ghost" onClick={undo}>{t('undo')}</Button>}
      <CloseButton label={t('dismiss')} onClick={dismiss} />
    </div>}
    {request && <EntryForm key={request.type} request={request} folders={folders} t={t} onClose={close} onSubmit={submit} />}
    {showDeleted && <DeletedDialog load={loadDeleted} restore={recover} t={t} onClose={closeDeleted} />}
    {showConflict && state.conflict && <ConflictDialog state={state} t={t} onClose={closeConflict} onResolve={resolve} />}
    {leave && state.path !== undefined && <LeaveDialog path={state.path} t={t} onStay={stay} onDrop={drop} />}
  </div>
}
