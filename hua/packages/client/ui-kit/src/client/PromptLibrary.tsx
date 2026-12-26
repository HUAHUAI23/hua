/** Shared library and module views for writing methods and canvas prompts. */
import { useCallback, type ReactNode } from 'react'
import { IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from './Button.tsx'
import type { KitTranslate } from './copy.ts'
import css from './prompt-library.module.css'

/** A library entry keeps its cover, title and metadata separate from secondary actions. */
export interface LibraryCardProps {
  readonly name: string
  readonly description: string
  readonly cover: ReactNode
  readonly badge?: string | undefined
  readonly meta?: ReactNode
  readonly actions?: ReactNode
  readonly label: string
  readonly disabled?: boolean
  readonly onOpen: () => void
}

/**
 * @param props - The entry, its open action and optional controls.
 * @returns A library card with one keyboard stop for opening.
 */
export function LibraryCard({ name, description, cover, badge, meta, actions, onOpen, label, disabled }: LibraryCardProps) {
  return <article className={css.card}>
    <button className={css.open} type="button" aria-label={label} disabled={disabled} onClick={onOpen}>
      <span className={css.cover}>{cover}{badge && <span className={css.badge}>{badge}</span>}</span>
      <strong title={name}>{name}</strong>
      <span className={css.description} title={description}>{description}</span>
      {meta && <span className={css.meta}>{meta}</span>}
    </button>
    {actions && <div className={css.actions}>{actions}</div>}
  </article>
}

/** Stable editor identity survives reordering and the first server-assigned key. */
export interface EditableModule {
  readonly id: string
  readonly name: string
  readonly content: string
  readonly isEnabled: boolean
}

/** An omitted editor renders the same list in read-only mode. */
export interface ModuleListProps<T extends EditableModule> {
  readonly modules: readonly T[]
  readonly t: KitTranslate
  readonly editor?: {
    readonly onChange: (modules: readonly T[]) => void
    readonly create: () => T
    readonly limit?: number
  }
}

/**
 * @param props - Ordered modules and optional editing actions. Extra fields stay on each item.
 * @returns Numbered inline editors or read-only module cards.
 */
export function PromptModuleList<T extends EditableModule>({ modules, t, editor }: ModuleListProps<T>) {
  const add = useCallback(() => { editor?.onChange([...modules, editor.create()]) }, [editor, modules])
  const patch = (id: string, changes: Partial<Omit<EditableModule, 'id'>>) =>
    editor?.onChange(modules.map(item => item.id === id ? { ...item, ...changes } : item))
  const move = (item: T, index: number, offset: number) => {
    const next = [...modules]
    next.splice(index, 1)
    next.splice(index + offset, 0, item)
    editor?.onChange(next)
  }
  return <div className={css.modules}>
    {!modules.length && <p className={css.meta}>{t('kitNoModules')}</p>}
    {modules.map((item, index) => <article key={item.id} className={css.module} data-disabled={!item.isEnabled}>
      <header>
        <span className={css.meta}>{String(index + 1).padStart(2, '0')}</span>
        {editor
          ? <input aria-label={t('kitModuleName')} value={item.name} onChange={e => patch(item.id, { name: e.target.value })} />
          : <strong>{item.name}</strong>}
        {!item.isEnabled && <span className={css.meta}>{t('kitModuleOff')}</span>}
        {editor && <>
          <button type="button" role="switch" aria-label={t('kitModuleEnabled')} aria-checked={item.isEnabled}
            onClick={() => patch(item.id, { isEnabled: !item.isEnabled })} />
          <button type="button" aria-label={t('kitMoveUp')} title={t('kitMoveUp')} disabled={!index}
            onClick={() =>{  move(item, index, -1); }}><IconChevronUpOutlineRegular size={16} /></button>
          <button type="button" aria-label={t('kitMoveDown')} title={t('kitMoveDown')} disabled={index === modules.length - 1}
            onClick={() =>{  move(item, index, 1); }}><IconChevronDownOutlineRegular size={16} /></button>
          <button type="button" aria-label={t('kitDeleteModule')} title={t('kitDeleteModule')}
            onClick={() =>{  editor.onChange(modules.filter(other => other.id !== item.id)); }}><IconTrashOutlineRegular size={16} /></button>
        </>}
      </header>
      {editor
        ? <textarea aria-label={t('kitModuleContent') + ' · ' + item.name} value={item.content}
            placeholder={t('kitModuleContent')} onChange={e => patch(item.id, { content: e.target.value })} />
        : <p>{item.content}</p>}
    </article>)}
    {editor && <Button variant="ghost" disabled={editor.limit !== undefined && modules.length >= editor.limit}
      onClick={add}><IconPlusOutlineRegular size={16} />{t('kitAddModule')}</Button>}
  </div>
}

/**
 * @param props - Tabs, editable module list and complete prompt text or loading feedback.
 * @returns A controlled switch between modules and the read-only preview.
 */
export function PromptPreview({ t, count, preview, onPreview, children, text }: {
  readonly t: KitTranslate
  readonly count: number
  readonly preview: boolean
  readonly onPreview: (preview: boolean) => void
  readonly children: ReactNode
  readonly text: ReactNode
}) {
  return <>
    <div className={css.tabs}>
      <button type="button" aria-pressed={!preview} onClick={() =>{  onPreview(false); }}>{t('kitModules')} · {count}</button>
      <button type="button" aria-pressed={preview} onClick={() =>{  onPreview(true); }}>{t('kitFullPreview')}</button>
    </div>
    {preview ? <pre className={css.preview}>{text}</pre> : children}
  </>
}
