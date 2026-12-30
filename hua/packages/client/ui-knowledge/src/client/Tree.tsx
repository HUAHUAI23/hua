/** 左侧目录与搜索结果。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconEllipsisOutlineRegular, Menu, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CollectionId, KnowledgeEntry, KnowledgeMatch } from '@hua/knowledge/types'
import css from './knowledge.module.css'
import { baseName, folderOf, ROOT, titleOf, type KnowledgeNode } from './text.ts'
import type { KnowledgeActions, KnowledgeTranslate } from './types.ts'
import { useHandler } from './useHandler.ts'

/** 目录项菜单中的操作。 */
export type EntryAction = 'newFile' | 'newFolder' | 'rename' | 'move' | 'remove'

interface EntryMenuProps {
  readonly entry: KnowledgeEntry
  readonly t: KnowledgeTranslate
  readonly onAction: (action: EntryAction, entry: KnowledgeEntry) => void
}

/** 资料和文件夹共用的「更多」菜单。 */
export function EntryMenu({ entry, t, onAction }: EntryMenuProps) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const actions: readonly EntryAction[] = entry.kind === 'folder' ? ['newFile', 'newFolder', 'rename', 'move', 'remove'] : ['rename', 'move', 'remove']
  const select = useHandler((id: string) => {
    close()
    const action = actions.find(item => item === id)
    if (action) onAction(action, entry)
  })
  const name = entry.kind === 'file' ? titleOf(entry.path) : baseName(entry.path)
  return <Menu portal autoFocus align="end" open={open} onClose={close} onSelect={select}
    anchor={<button type="button" className={css.more} aria-haspopup="menu" aria-expanded={open} title={t('more', { name })}
      aria-label={t('more', { name })} onClick={() => { setOpen(value => !value) }}><IconEllipsisOutlineRegular size={16} aria-hidden="true" /></button>}
    items={actions.map(id => ({ id, label: t(id), danger: id === 'remove' }))} />
}

interface PinProps {
  readonly pinned: ReadonlySet<string>
  readonly pinBusy: boolean
  readonly onPin: (path: string, enabled: boolean) => void
  readonly t: KnowledgeTranslate
}

function Pin({ path, pinned, pinBusy, onPin, t }: PinProps & { path: string }) {
  const toggle = useHandler((enabled: boolean) => { onPin(path, enabled) })
  return <Switch label={t('pin', { name: titleOf(path) })} checked={pinned.has(path)} disabled={pinBusy} onChange={toggle}/>
}

interface TreeProps extends Omit<EntryMenuProps, 'entry'>, PinProps {
  readonly libraryId: CollectionId
  readonly opening: KnowledgeActions['opening']
  readonly revision: number
  readonly nodes: readonly KnowledgeNode[]
  readonly collapsed: ReadonlySet<string>
  readonly selected: string | undefined
  readonly onToggle: (path: string) => void
  readonly onOpen: (path: string) => void
}

const sentences = new Intl.Segmenter('zh', { granularity: 'sentence' })

function firstSentence(text: string) {
  const line = text.split(/[\r\n]+/u).map(part => part.trim()).find(part => part && !/^#{1,6}(?:\s|$)/u.test(part))
  return line ? sentences.segment(line).containing(0)?.segment.trim() : undefined
}

function FileButton({ path, selected, onOpen, opening, libraryId, revision }: Pick<TreeProps,
  'selected' | 'onOpen' | 'opening' | 'libraryId' | 'revision'> & { path: string }) {
  const button = useRef<HTMLButtonElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [summary, setSummary] = useState<string>()
  useEffect(() => {
    if (!button.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => { setVisible(entries.at(-1)?.isIntersecting === true) })
    observer.observe(button.current)
    return () => { observer.disconnect() }
  }, [])
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    const { signal } = controller
    void opening(libraryId, path, signal).then(text => {
      if (!signal.aborted) setSummary(firstSentence(text))
    }, () => {
      // 摘要不可用时保留资料入口，打开资料时由编辑器报告读取错误。
      if (!signal.aborted) setSummary(undefined)
    })
    return () => { controller.abort() }
  }, [libraryId, opening, path, revision, visible])
  const name = titleOf(path)
  return <button ref={button} type="button" className={css.match} aria-current={path === selected || undefined}
    aria-label={name} title={baseName(path)} data-file="" onClick={() => { onOpen(path) }}>
    <span>{name}</span>
    {summary && <small>{summary}</small>}
  </button>
}

/** 文件夹可逐级收起，资料点一次即打开。 */
export function Tree(props: TreeProps) {
  const { nodes, collapsed, selected, onToggle, t, onAction } = props
  return <ul>
    {nodes.map(node => {
      const { path, kind, children } = node
      const closed = collapsed.has(path)
      return <li key={path}>
        <div className={css.row} data-selected={path === selected || undefined}>
          {kind === 'folder'
            ? <button type="button" className={css.entry} aria-expanded={!closed} title={baseName(path)} onClick={() => { onToggle(path) }}>
              {closed ? <IconChevronRightOutlineRegular size={14} aria-hidden="true" /> : <IconChevronDownOutlineRegular size={14} aria-hidden="true" />}
              <span>{baseName(path)}</span></button>
            : <FileButton path={path} {...props} />}
          {kind === 'file' && <Pin path={path} {...props}/>}
          <EntryMenu entry={node} t={t} onAction={onAction} />
        </div>
        {kind === 'folder' && !closed && (children.length ? <Tree {...props} nodes={children} /> : <p className={css.hollow}>{t('emptyFolder')}</p>)}
      </li>
    })}
  </ul>
}

/** 搜索命中的资料，正文命中时显示所在的一行。 */
export function Matches({ items, selected, onOpen, ...pin }: PinProps & {
  readonly items: readonly KnowledgeMatch[]
  readonly selected: string | undefined
  readonly onOpen: (path: string) => void
}) {
  return <ul>
    {items.map(({ path, snippet }) => <li key={path} className={css.row} data-selected={path === selected || undefined}>
      <button type="button" className={css.match} aria-current={path === selected || undefined} title={path} onClick={() => { onOpen(path) }}>
        <span>{titleOf(path)}</span>
        {folderOf(path) !== ROOT && <small>{folderOf(path).slice(ROOT.length + 1)}</small>}
        {snippet && <small>{snippet}</small>}
      </button>
      <Pin path={path} {...pin}/>
    </li>)}
  </ul>
}
