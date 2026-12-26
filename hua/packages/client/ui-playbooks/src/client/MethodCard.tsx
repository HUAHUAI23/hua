/** 方法封面与菜单移植自 mina 的 PlaybookLibraryPage。 */
import { useCallback, useState } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { LibraryCard } from '@hua/ui-kit/client'
import type { MethodSummary } from '@hua/playbooks/types'
import { BUILTIN_METHOD_ID } from './builtinMethod.ts'
import { formatUpdatedAt } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

/** @param props - 新建卡留空，默认方法突出第一阶段。 */
export function StageCover({ draft, active }: { draft?: boolean; active?: boolean }) {
  return <svg aria-hidden="true" fill="none" viewBox="0 0 320 200">
    <rect x="80" y="40" width="160" height="120" rx="6" fill="var(--dsw-alias-bg-base)" stroke="var(--dsw-alias-border-l3)" />
    <path d="M80 60h160" stroke="var(--dsw-alias-border-l2)" />
    <path d="M92 50h26" stroke="var(--dsw-alias-border-l4)" strokeWidth="2" strokeLinecap="round" />
    {draft ? <path d="M152 110h16m-8-8v16" stroke="var(--dsw-alias-label-secondary)" strokeWidth="1.5" strokeLinecap="round" />
      : <>
        <path d="M96 78v60" stroke="var(--dsw-alias-border-l2)" />
        {[74, 58, 68, 50].map((width, stage) => {
          const y = 78 + stage * 20
          return <g key={width}>
            <circle cx="96" cy={y} r="3" fill={active && stage === 0 ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-caption)'} />
            <path d={`M108 ${y}h${width}`} stroke="var(--dsw-alias-border-l4)" strokeWidth="2" strokeLinecap="round" />
            {[0, 1, 2].map(index => <rect key={index} x={206 + index * 7} y={y - 2} width="4" height="4" rx="1"
              fill={index <= stage % 3 ? 'var(--dsw-alias-border-l4)' : 'var(--dsw-alias-border-l2)'} />)}
          </g>
        })}
      </>}
  </svg>
}

type Action = 'open' | 'copy' | 'rename' | 'delete' | 'export' | 'activate' | 'edit' | 'use'

/** @param props - 当前方法和可用的库操作。 */
export function MethodCard({ method, active, disabled, onAction, t }: {
  method: MethodSummary; active: boolean; disabled: boolean; t: TranslateFn
  onAction: (action: Action, method: MethodSummary) => void
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const builtin = method.id === BUILTIN_METHOD_ID
  const items: { id: Action; label: string }[] = [
    { id: 'use', label: t('useMethodToCreate') },
    { id: 'edit', label: t('editCopy') },
  ]
  if (!active || !builtin) items.push({ id: 'activate', label: t(active ? 'methodRestore' : 'methodSetDefault') })
  items.push({ id: 'copy', label: t('methodCopy') })
  if (!builtin) items.push({ id: 'rename', label: t('methodRename') })
  items.push({ id: 'export', label: t('methodExport') })
  if (!builtin && !active) items.push({ id: 'delete', label: t('methodDelete') })
  const openDetail = useCallback(() => { onAction('open', method) }, [onAction, method])
  const select = useCallback((id: string) => {
    close()
    const item = items.find(entry => entry.id === id)
    if (item) onAction(item.id, method)
  }, [close, items, method, onAction])
  return <LibraryCard
    name={method.name}
    description={method.description || t('methodNoDescription')}
    cover={<StageCover active={active} />}
    badge={active ? t('methodDefault') : undefined}
    meta={[formatMessage(t('methodStageCount'), { count: method.stageCount }),
      builtin ? t('methodBuiltin') : formatUpdatedAt(method.updatedAt, Date.now(), t('localeTag'))].join(' · ')}
    label={formatMessage(t('methodOpen'), { name: method.name })}
    disabled={disabled}
    onOpen={openDetail}
    actions={<div className={styles.methodMenu}><Menu open={open} portal autoFocus align="end" items={items} onClose={close}
      anchor={<button type="button" aria-haspopup="menu" aria-expanded={open} disabled={disabled}
        aria-label={formatMessage(t('methodActions'), { name: method.name })}
        onClick={() => { setOpen(value => !value) }}>•••</button>}
      onSelect={select} /></div>}
  />
}
