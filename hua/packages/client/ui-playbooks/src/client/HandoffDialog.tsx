/** 交接只在作品会话中预填制作要求，正文由助手工具从定稿版本读取。 */
import { useCallback, useMemo, useLayoutEffect, useRef, useState } from 'react'
import type { ScriptView } from '@hua/playbooks/types'
import { FormDialog, Notice } from '@hua/ui-kit/client'
import type { ConversationTarget } from './conversationDock.tsx'
import { episodeLabel, formatMessage, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import styles from './workspace.module.css'

interface Props {
  view: ScriptView
  actions: PlaybooksActions
  target: ConversationTarget | undefined
  t: TranslateFn
  onClose: () => void
  onReady: () => void
}

/** @param props - 当前作品的交付步骤与会话输入框。 */
export function HandoffDialog({ view, actions, target, t, onClose, onReady }: Props) {
  const [selected, select] = useState([view.focus.episode])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const drafts = useMemo(() => new Map(view.finalDrafts.map(draft => [draft.episode, draft])), [view.finalDrafts])
  const items = useMemo(() => view.focus.episode === null ? [{ episode: null, title: view.title }] : view.episodes, [view])
  const chosen = useMemo(() => items.filter(item => selected.includes(item.episode) && drafts.has(item.episode)), [items, selected, drafts])
  const submit = useCallback(async () => {
    if (busy || !chosen.length) return
    setBusy(true)
    setFailed(false)
    try {
      const lines = await Promise.all(chosen.map(async ({ episode }) => {
        const draft = drafts.get(episode)
        const { version, documentId } = await actions.handoff(view.id, episode)
        if (draft?.documentId !== documentId || draft.version !== version) return
        const title = episode === null ? view.title : formatMessage(t('episodeDefaultTitle'), { episode })
        return { title, version, draft }
      }))
      if (!active.current) return
      const verified = lines.filter((item): item is NonNullable<typeof item> => item !== undefined)
      const firstVerified = verified[0]
      if (verified.length !== lines.length || !firstVerified) {
        setFailed(true)
        return
      }
      const single = view.focus.episode === null
      const params = { title: view.title, version: firstVerified.version }
      const header = formatMessage(t(single ? 'handoffSingleWork' : 'handoffWork'), params)
      const labels = [formatMessage(t(single ? 'handoffSingleLabel' : 'handoffLabel'), params)]
      if (!single) {
        for (const { title, version } of verified) labels.push(formatMessage(t('handoffDraft'), { title, version }))
      }
      if (!target?.append(header, { scriptId: view.id, finalDrafts: verified.map(item => item.draft), labels })) setFailed(true)
      else onReady()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }, [actions, busy, chosen, drafts, onReady, t, target, view])
  const prepare = useCallback(() => { void submit() }, [submit])

  return <FormDialog title={t('barHandoff')} t={t} testId="handoff-dialog" onClose={onClose}
    busy={busy} submitLabel={t('handoffPrepare')} submitDisabled={!chosen.length || !target}
    error={failed ? t('handoffFailed') : undefined} onSubmit={prepare}>
    <Notice tone="info">{t(view.focus.episode === null ? 'handoffSingle' : 'handoffChoose')}</Notice>
    <ul className={styles.episodeList}>
      {items.map(item => {
        const { episode } = item
        const draft = drafts.get(episode)
        return <li key={episode ?? view.id} className={styles.episodeRow}>
          <label className={styles.episodeName}>
            {episode !== null && <input type="checkbox" disabled={!draft || busy}
              checked={!!draft && selected.includes(episode)} onChange={event => {
                select(event.target.checked ? [...selected, episode] : selected.filter(number => number !== episode))
              }} />}
            {item.episode === null ? item.title : episodeLabel(t, item)}
          </label>
          <span>{draft ? formatMessage(t('adoptedDraft'), { version: draft.version }) : t('handoffMissing')}</span>
        </li>
      })}
    </ul>
  </FormDialog>
}
