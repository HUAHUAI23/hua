/** 知识库页面：资料与模板两个标签。资料页左侧是目录和搜索，右侧直接编辑文件。 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { IconPlusOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ProjectId } from '@hua/ids'
import type { KnowledgeDeleted, KnowledgeEntry, KnowledgeMatches, KnowledgeScope, KnowledgeTree } from '@hua/knowledge/types'
import { Button, CloseButton, SegmentedControl, Select } from '@hua/ui-kit/client'
import { ConflictDialog, DeletedDialog, displayName, EntryForm, LeaveDialog, targetPath, type FormRequest, type FormResult } from './dialogs.tsx'
import { Templates } from './Templates.tsx'
import { Draft } from './draft.ts'
import { Editor } from './Editor.tsx'
import css from './knowledge.module.css'
import { buildTree, decodeText, folderOf, movedPath, ROOT, titleOf } from './text.ts'
import { EntryMenu, Matches, Tree, type EntryAction } from './Tree.tsx'
import { errorCode, errorKey, type KnowledgeActions, type KnowledgeTranslate } from './types.ts'
import { useHandler } from './useHandler.ts'

/** 页面由插件入口注入 Host 操作和翻译函数。 */
export interface KnowledgePageProps {
  readonly actions: KnowledgeActions
  readonly t: KnowledgeTranslate
}

/** 先处理未保存的修改，再执行会离开当前资料的操作。 */
type Guard = (go: () => void) => void

type Directory = Awaited<ReturnType<KnowledgeActions['workspaces']>>

/** 选择工作区和标签。切换前保存正在编辑的资料。 */
export function KnowledgePage({ actions, t }: KnowledgePageProps) {
  const [directory, setDirectory] = useState<Directory>()
  const [failed, setFailed] = useState(false)
  const [tab, setTab] = useState<'sources' | 'templates'>('sources')
  const [choice, setChoice] = useState<ProjectId>()
  const guard = useRef<Guard>(go => { go() })
  const generation = useRef(0)
  const load = useCallback(() => {
    const request = ++generation.current
    setFailed(false)
    void actions.workspaces().then(value => {
      if (request !== generation.current) return
      guard.current(() => {
        if (request === generation.current) setDirectory(value)
      })
    }, () => {
      if (request !== generation.current) return
      guard.current(() => {
        if (request === generation.current) setFailed(true)
      })
    })
  }, [actions])
  useEffect(() => {
    load()
    const stop = actions.onWorkspaceChange?.(load)
    return () => { generation.current++; stop?.() }
  }, [actions, load])
  const projects = (directory?.workspaces ?? []).filter(item => item.registered || item.projectId === directory?.currentProjectId)
  const selected = projects.find(item => item.projectId === (choice ?? directory?.currentProjectId))?.projectId ?? projects[0]?.projectId
  const label = (title: string) => title === 'default-workspace' ? t('defaultWorkspace') : title
  const options = projects.map(({ projectId, title }) => {
    const duplicate = projects.some(item => item.projectId !== projectId && label(item.title) === label(title))
    return { value: projectId, label: label(title) + (duplicate ? ' · ' + projectId.slice(-6) : '') }
  })
  const changeTab = useCallback((value: 'sources' | 'templates') => { guard.current(() => { setTab(value) }) }, [])
  const changeProject = useCallback((value: ProjectId) => { guard.current(() => { setChoice(value) }) }, [])
  return <main className={css.page} data-testid="hua-knowledge">
    <header className={css.heading} data-window-drag>
      <h1>{t('panel')}</h1>
      <SegmentedControl aria-label={t('tabs')} value={tab} onChange={changeTab}
        options={[{ value: 'sources', label: t('sources') }, { value: 'templates', label: t('templates') }]} />
      {tab === 'sources' && selected && <div className={css.workspace}>
        <Select aria-label={t('workspace')} value={selected} options={options} onChange={changeProject} />
      </div>}
    </header>
    {tab === 'templates' ? <Templates t={t} actions={actions} guard={guard} />
      : failed ? <div className={css.blank} role="alert"><p>{t('loadFailed')}</p><Button onClick={load}>{t('retry')}</Button></div>
        : !directory ? <div className={css.blank} role="status"><p>{t('loading')}</p></div>
          : !selected ? <div className={css.blank}><h2>{t('noWorkspace')}</h2><p>{t('noWorkspaceHint')}</p></div>
            : <Sources key={selected} projectId={selected} actions={actions} t={t} guard={guard} />}
  </main>
}

interface Feedback {
  readonly message: string
  readonly undo?: KnowledgeDeleted
}

function Sources({ projectId, actions, t, guard: outer }: KnowledgePageProps & {
  readonly projectId: ProjectId
  readonly guard: { current: Guard }
}) {
  const scope = useMemo<KnowledgeScope>(() => ({ projectId }), [projectId])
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
  const [folder, setFolder] = useState(ROOT)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<KnowledgeMatches>()
  const [adding, setAdding] = useState(false)
  const [request, setRequest] = useState<FormRequest>()
  const [showDeleted, setShowDeleted] = useState(false)
  const [showConflict, setShowConflict] = useState(false)
  const [leave, setLeave] = useState<() => void>()
  const [feedback, setFeedback] = useState<Feedback>()
  const [importing, setImporting] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const turn = ++latest.current
    try {
      const next = await actions.list(scope)
      if (turn !== latest.current) return
      setTree(next)
      setError(undefined)
      setRevision(turn)
    } catch (reason) {
      if (turn === latest.current) setError(reason)
    }
  }, [actions, scope])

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
    outer.current = guard
    const release = actions.deferLeave(guard)
    return () => {
      release()
      outer.current = go => { go() }
    }
  }, [actions, guard, outer])

  const term = query.trim()
  useEffect(() => {
    if (!term) {
      setMatches(undefined)
      return
    }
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

  const upload = async (files: readonly File[]) => {
    setImporting(true)
    const created: string[] = []
    const failures: string[] = []
    for (const file of files) {
      try {
        const text = /\.(?:md|markdown|txt)$/iu.test(file.name) ? decodeText(new Uint8Array(await file.arrayBuffer())) : undefined
        if (text === undefined) failures.push(file.name)
        else created.push(await actions.create(scope, { kind: 'file', folder: target, name: file.name.replace(/\.markdown$/iu, '.md'), text, keepBoth: true }))
      } catch (_error) {
        // 逐个导入，失败的文件名在结束后一并提示。
        failures.push(file.name)
      }
    }
    setImporting(false)
    const names = failures.join('、')
    setFeedback({
      message: !failures.length ? t('imported', { count: created.length })
        : created.length ? t('importPartial', { count: created.length, names }) : t('importFailed', { names }),
    })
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
  const addFile = useCallback(() => { add('newFile') }, [add])
  const addImport = useCallback(() => { add('importFiles') }, [add])
  const addText = useCallback(() => { add('pasteText') }, [add])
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

  const empty = tree && !entries.length && !tree.truncated && state.path === undefined
  const deletedButton = <Button variant="ghost" onClick={openDeleted}>{t('deleted')}</Button>
  const current: KnowledgeEntry | undefined = state.path === undefined ? undefined : { path: state.path, kind: 'file' }
  return <>
    <input ref={picker} hidden multiple type="file" accept=".md,.markdown,.txt" data-testid="knowledge-import" onChange={event => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      if (files.length) void upload(files)
    }} />
    {!tree ? <div className={css.blank} role={error === undefined ? 'status' : 'alert'}>
      <p>{error === undefined ? t('loading') : t(errorKey(error))}</p>
      {error !== undefined && <Button onClick={refresh}>{t('retry')}</Button>}
    </div>
      : empty ? <div className={css.blank} data-testid="knowledge-empty">
        <h2>{t('emptyTitle')}</h2>
        <p>{t('emptyHint')}</p>
        <div className={css.choices}>
          <Button variant="primary" onClick={addFile}>{t('newFile')}</Button>
          <Button busy={importing} title={t('importHint')} onClick={addImport}>{t('importFiles')}</Button>
          <Button onClick={addText}>{t('pasteText')}</Button>
        </div>
        {deletedButton}
      </div>
        : <div className={css.columns}>
          <aside aria-label={t('tree')}>
            <div className={css.tools}>
              <input type="search" value={query} maxLength={200} aria-label={t('search')} placeholder={t('search')}
                onChange={event => { setQuery(event.currentTarget.value) }} />
              <Menu portal autoFocus align="end" open={adding} onClose={closeAdding} onSelect={add}
                anchor={<Button variant="primary" busy={importing} aria-haspopup="menu" aria-expanded={adding}
                  onClick={toggleAdding}><IconPlusOutlineRegular size={16} aria-hidden="true" />{t('add')}</Button>}
                items={(['newFile', 'newFolder', 'importFiles', 'pasteText'] as const).map(id => ({ id, label: t(id) }))} />
            </div>
            <div className={css.list}>
              {error !== undefined && <p className={css.note} role="alert">{t(errorKey(error))}</p>}
              {term ? !matches ? <p className={css.note} role="status">{t('loading')}</p>
                : matches.items.length ? <Matches items={matches.items} selected={state.path} onOpen={open} />
                  : <p className={css.note} role="status">{t('searchEmpty')}</p>
                : <Tree nodes={nodes} collapsed={collapsed} selected={state.path} onToggle={toggle} onOpen={open} onAction={act} t={t} />}
              {(term ? matches?.truncated : tree.truncated) && <p className={css.note}>{t(term ? 'searchCut' : 'treeCut')}</p>}
            </div>
            <footer>{deletedButton}</footer>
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
  </>
}
