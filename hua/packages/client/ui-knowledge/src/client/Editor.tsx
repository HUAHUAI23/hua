/** 右侧编辑区：标题、保存状态和正文。 */
import type { ReactNode } from 'react'
import { IconListPenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, EmptyState, Notice } from '@hua/ui-kit/client'
import type { Draft, DraftState } from './draft.ts'
import css from './knowledge.module.css'
import { folderOf, ROOT, titleOf } from './text.ts'
import { errorKey, type KnowledgeTranslate } from './types.ts'
import { useHandler } from './useHandler.ts'

interface EditorProps {
  readonly draft: Draft
  readonly state: DraftState
  readonly menu: ReactNode
  readonly t: KnowledgeTranslate
  readonly onConflict: () => void
}

const status = { saved: 'saved', dirty: 'unsaved', saving: 'saving', failed: 'unsaved' } as const

/** 正文按纯文本编辑，写回时保留文件原有的换行。 */
export function Editor({ draft, state, menu, t, onConflict }: EditorProps) {
  const { path, phase } = state
  const reopen = useHandler(() => { void draft.open(path) })
  const retry = useHandler(() => { void draft.flush() })
  if (path === undefined) {
    return <EmptyState icon={<IconListPenOutlineRegular />} title={t('pickTitle')} description={t('pickHint')} />
  }
  if (phase === 'loading') return <div className={css.blank} role="status"><p>{t('loading')}</p></div>
  if (phase === 'failed' || phase === 'missing') {
    return <div className={css.blank} role="alert">
      <h2>{t(phase === 'missing' ? 'missingTitle' : 'openFailed')}</h2>
      <p>{phase === 'missing' ? t('missingHint', { path }) : t(errorKey(state.error))}</p>
      <Button onClick={reopen}>{t('retry')}</Button>
    </div>
  }
  const name = titleOf(path)
  const folder = folderOf(path).slice(ROOT.length + 1)
  return <article className={css.editor}>
    <header>
      <div className={css.title}>
        <h2 title={path}>{name}</h2>
        {folder && <span>{folder}</span>}
      </div>
      <span role="status" className={css.status}>{t(status[state.save])}</span>
      {menu}
    </header>
    {state.conflict
      ? <Notice tone="error" action={<Button onClick={onConflict}>{t('conflictOpen')}</Button>}>{t('conflictBanner')}</Notice>
      : state.save === 'failed' && <Notice tone="error" action={<Button onClick={retry}>{t('retry')}</Button>}>
        {t('saveFailed')} {t(errorKey(state.error))}</Notice>}
    <textarea key={path} value={state.value} aria-label={t('content', { name })} placeholder={t('placeholder')} spellCheck={false}
      onChange={event => { draft.edit(event.currentTarget.value) }} onBlur={() => { void draft.flush() }} />
  </article>
}
