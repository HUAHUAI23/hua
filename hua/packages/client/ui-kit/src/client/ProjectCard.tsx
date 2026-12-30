/** Shared gallery layout for canvases and writing projects. */
import { useCallback, useState, type ComponentProps, type ReactNode, type Ref } from 'react'
import { IconEllipsisOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from './Button.tsx'
import type { KitTranslate } from './copy.ts'
import css from './project-card.module.css'

/**
 * @param props - Visible result count, excluding creation and example cards.
 * @returns Recent updates caption and responsive list.
 */
export function ProjectGrid({ t, count, children, hint, testId }: {
  t: KitTranslate
  count: number
  hint?: string | undefined
  children: ReactNode
  testId?: string
}) {
  return <div className={css.section}>
    {count > 0 && <p>{t('kitRecent')} · {count}</p>}
    <ul className={css.grid} data-testid={testId}>{children}</ul>
    {hint && <p>{hint}</p>}
  </div>
}

/**
 * @param props - Project title, cover, secondary information and separate actions.
 * @returns One list entry with a full-card open button.
 */
export function ProjectCard({ name, cover, meta, actions, ref, ...button }: {
  name: string
  cover: ReactNode
  meta: ReactNode
  actions?: ReactNode
  ref?: Ref<HTMLLIElement>
} & Omit<ComponentProps<'button'>, 'ref' | 'name'>) {
  return <li className={css.card} ref={ref}>
    <button type="button" className={css.open} title={name} {...button}>
      <span className={css.cover}>{cover}</span>
      <strong>{name}</strong>
      <span className={css.meta}>{meta}</span>
    </button>
    {actions}
  </li>
}

/**
 * @param props - Accessible label, menu items and their owner.
 * @returns A keyboard accessible menu above the cover.
 */
export function ProjectMenu({ label, items, onSelect, disabled }: {
  label: string
  items: NonNullable<ComponentProps<typeof Menu>['items']>
  onSelect: (id: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const close = useCallback(() => { setOpen(false) }, [])
  const select = useCallback((id: string) => {
    close()
    onSelect(id)
  }, [close, onSelect])
  return <div className={css.more}>
    <Menu open={open} portal autoFocus align="end" items={items} onClose={close} onSelect={select}
      anchor={<Button aria-label={label} aria-haspopup="menu" aria-expanded={open}
        disabled={disabled} onClick={toggle}><IconEllipsisOutlineRegular size={18} /></Button>} />
  </div>
}

/**
 * @param props - Unix milliseconds and the interface locale.
 * @returns Local calendar day and time, using today and yesterday across date changes.
 */
export function ProjectTime({ updatedAt, t }: { updatedAt: number; t: KitTranslate }) {
  const date = new Date(updatedAt)
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const locale = t('kitLocale')
  const day = date.toDateString() === today.toDateString() ? t('kitToday')
    : date.toDateString() === yesterday.toDateString() ? t('kitYesterday')
    : date.toLocaleDateString(locale, {
      ...(date.getFullYear() !== today.getFullYear() && { year: 'numeric' }), month: 'short', day: 'numeric',
    })
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return <time dateTime={date.toISOString()}>{day} {time}</time>
}
