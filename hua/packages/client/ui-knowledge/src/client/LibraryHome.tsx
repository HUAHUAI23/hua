/** 独立知识库的封面网格和跨库段落搜索。 */
import { type ComponentType, type ReactNode, useEffect, useState } from 'react'
import { IconDatabaseOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, EmptyState, KnowledgeCover, Notice } from '@hua/ui-kit/client'
import type { LibraryInput, KnowledgeLibrary, KnowledgeMatches } from '@hua/knowledge/types'
import type { ProjectId } from '@hua/ids'
import type { KnowledgePageProps } from './KnowledgePage.tsx'
import { NewLibrary } from './NewLibrary.tsx'
import { useHandler } from './useHandler.ts'
import { importSources, type Source } from './import.ts'
import css from './knowledge.module.css'
import { ROOT, titleOf } from './text.ts'

/** 可用工作区及其默认引用。 */
export interface Workspace {
  readonly id: ProjectId
  readonly label: string
  readonly libraries: ReadonlySet<string>
}

/** 搜索结果定位到资料，创建后显示导入反馈。 */
export interface Selection {
  readonly library: KnowledgeLibrary
  readonly path?: string | undefined
  readonly message?: string
}

interface Props extends Pick<KnowledgePageProps, 'actions' | 't'> {
  readonly creatingInitially: boolean
  readonly onCreated: () => void
  readonly Heading: ComponentType<{ readonly children: ReactNode }>
  readonly libraries: readonly KnowledgeLibrary[]
  readonly projects: readonly Workspace[]
  readonly open: (selection: Selection) => void
  readonly query: string
  readonly setQuery: (query: string) => void
}

/** @param props - 首页和对话选库共用的目录读取与翻译入口。 */
export function SourceCount({ list, library, t }: Pick<KnowledgePageProps, 't'> & {
  list: KnowledgePageProps['actions']['list']
  library: KnowledgeLibrary
}) {
  const [value, setValue] = useState<string>()
  useEffect(() => {
    let active = true
    void list({ libraryId: library.id }).then(tree => {
      const count = tree.entries.filter(item => item.kind === 'file').length
      if (active) setValue(t('count', { count: tree.truncated ? String(count) + '+' : count }))
    }, () => { if (active) setValue(t('loadFailed')) })
    return () => { active = false }
  }, [list, library.id, t])
  return <small>{value ?? t('loading')}</small>
}

function Results({ actions, libraries, query, t, open }: Props) {
  const [results, setResults] = useState<KnowledgeMatches>()
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setFailed(false)
    setResults(undefined)
    const timer = setTimeout(() => {
      void Promise.all(libraries.map(book => actions.search({ libraryId: book.id }, query, signal))).then(data => {
        if (!signal.aborted) setResults({ items: data.flatMap(result => result.items), truncated: data.some(result => result.truncated) })
      }, () => { if (!signal.aborted) setFailed(true) })
    }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [actions, libraries, query, attempt])
  const again = useHandler(() => { retry(attempt + 1) })
  if (failed) return <Notice tone="error" action={<Button onClick={again}>{t('retry')}</Button>}>{t('loadFailed')}</Notice>
  if (!results) return <p role="status">{t('loading')}</p>
  const books = new Map(libraries.map(book => [book.id, book]))
  return <>
    {results.truncated && <p>{t('searchCut')}</p>}
    {!results.items.length ? <EmptyState icon={<IconSearchOutlineRegular/>} title={t('searchEmpty')} description={t('trySearch')}/> : <>
      <p role="status">{t('hits', { count: results.items.length })}</p>
      <ul className={css.results}>{results.items.map(({ passage, path }) => {
        const library = books.get(passage.libraryId)
        if (!library) return null
        return <li key={JSON.stringify([library.id, path, passage.start])}>
          <button type="button" onClick={() => { open({ library, path }) }}>
            <KnowledgeCover cover={library.cover} width={44}/>
            <span>{passage.text}<small>{library.name} · {path.slice(ROOT.length + 1, path.lastIndexOf('/') + 1)}{titleOf(path)}</small></span>
          </button>
        </li>
      })}</ul>
    </>}
  </>
}

/** 不依赖当前会话或工作区，未引用的库也可以打开。 */
export function LibraryHome(props: Props) {
  const { Heading, actions, libraries, projects, open, query, setQuery, t } = props
  const [creating, setCreating] = useState(false)
  const show = useHandler(() => { setCreating(true) })
  const close = useHandler(() => { setCreating(false); props.onCreated() })
  const create = useHandler(async (input: LibraryInput, sources: readonly Source[]) => {
    const library = await actions.createLibrary(input)
    props.onCreated()
    setQuery('')
    if (!sources.length) open({ library })
    else {
      const { created, message } = await importSources(actions, library.id, ROOT, sources, t)
      open({ library, message, path: created.length === 1 ? created[0] : undefined })
    }
  })
  const term = query.trim()
  return <div className={css.home}>
    <Heading>
      <div><h1>{t('panel')}</h1><p>{t('intro')}</p></div>
      <Button variant="primary" onClick={show}>{t('newLibrary')}</Button>
    </Heading>
    <label className={css.search}>
      <IconSearchOutlineRegular size={18} aria-hidden="true"/>
      <input type="search" value={query} maxLength={1024} aria-label={t('searchAll')} placeholder={t('searchAll')}
        onChange={event => { setQuery(event.currentTarget.value) }}/>
    </label>
    {term ? <Results {...props} query={term}/> : libraries.length ? <div className={css.books}>
      {libraries.map(library => {
        const used = projects.filter(project => project.libraries.has(library.id)).map(project => project.label)
        return <button type="button" key={library.id} onClick={() => { open({ library }) }}>
          <KnowledgeCover cover={library.cover}/>
          <strong>{library.name}</strong>
          <SourceCount list={actions.list} library={library} t={t}/>
          <small>{used.length ? t('usage', { names: used.join(t('separator')) }) : t('unused')}</small>
        </button>
      })}
    </div> : <EmptyState icon={<IconDatabaseOutlineRegular/>} title={t('noBooks')} description={t('noBooksHint')}/>}
    {(creating || props.creatingInitially) && <NewLibrary t={t} onClose={close} create={create}/>}
  </div>
}
