/** Desktop settings and in-conversation setup. Only the OS and application permission controls grant access. */
import { useCallback, useState, useSyncExternalStore } from 'react'
import { Button, IconWindowOutlineMedium, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { desktopCopy as copy, desktopDisclosure } from '../desktop-locales.ts'
import { PermissionPanel, type PermissionPanelProps } from './PermissionPanel.tsx'
import css from './PermissionPanel.module.css'

type Localized = { resolveText: (text: { en: string; zh: string }) => string }

/** @returns The window glyph used by the computer-use action rows. */
export function DesktopIcon() { return <IconWindowOutlineMedium size={16} /> }

/**
 * @param props Profile switch and permission management actions.
 * @returns The current profile's computer controls.
 */
export function DesktopSettings(props: PermissionPanelProps & Localized & { setEnabled: (enabled: boolean) => Promise<boolean> }) {
  const { resolveText, setEnabled, t } = props
  const form = props.useCuaInputPreference(snapshot => snapshot)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const save = useCallback(async (enabled: boolean) => {
    setSaving(true)
    setFailed(false)
    try { setFailed(!await setEnabled(enabled)) }
    catch { setFailed(true) }
    finally { setSaving(false) }
  }, [setEnabled])
  const toggle = useCallback((next: boolean) => { void save(next) }, [save])
  const enabled = form.value?.enabled === true
  return <div className={css.panels}>
    <section className={css.panel}>
      <h3>{resolveText(copy.title)}</h3>
      <div className={css.card}>
        <div className={css.permission}>
          <div><strong>{resolveText(copy.enabled)}</strong><p>{resolveText(copy.purpose)}</p></div>
          <Switch label={resolveText(copy.enabled)} checked={enabled} disabled={saving || form.status !== 'ready' || !form.writable}
            onChange={toggle} />
        </div>
        {failed && <div className={css.notice} role="alert">{t('inputNotSaved')}</div>}
      </div>
    </section>
    {enabled && <PermissionPanel {...props} desktop />}
  </div>
}

/**
 * @param pending Conversation's active question.
 * @returns Desktop setup only, leaving application approvals and other questions to their owners.
 */
export function selectDesktopSetup(pending: ComposerChainProps['pendingInteraction']) {
  if (pending?.kind !== 'question' || pending.questions.length !== 1) return null
  const item = pending.questions[0]
  if (!item?.detail || item.intent || (item.id !== 'cua-choose-model' && item.id !== 'cua-system-setup')) return null
  return { pending, id: item.id, provider: item.detail }
}

/**
 * @param props Current pending interaction and navigation actions.
 * @returns A retry after system setup, or guidance to switch the conversation model.
 */
export function DesktopSetup({ matched, openSection, resolveText }: Localized & {
  matched: NonNullable<ReturnType<typeof selectDesktopSetup>>
  openSection: (section: string) => void
}) {
  const { pending, id, provider } = matched
  const model = id === 'cua-choose-model'
  const snapshot = useSyncExternalStore(pending.subscribe, pending.snapshot)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const disabled = saving || snapshot.closed || snapshot.channel === 'none'
  const answer = useCallback(async (label: string) => {
    setSaving(true)
    setFailed(false)
    try {
      await pending.answer({ answers: [{ id, selected: [label] }] })
      if (label === 'Open models') openSection('hua-models')
    } catch {
      setFailed(true)
      setSaving(false)
    }
  }, [id, openSection, pending])
  const later = useCallback(() => { void answer('Later') }, [answer])
  const open = useCallback(() => { openSection('computer-use') }, [openSection])
  const proceed = useCallback(() => { void answer(model ? 'Open models' : 'Retry') }, [answer, model])
  return <section className={css.guidance} aria-label={resolveText(copy.title)}>
    <p>{resolveText(model ? copy.model : copy.permissions)}</p>
    {!model && <p>{resolveText(desktopDisclosure(provider))}</p>}
    {failed && <p role="alert">{resolveText(copy.failed)}</p>}
    <div className={css.notice}>
      <Button variant="ghost" disabled={disabled} onClick={later}>{resolveText(copy.later)}</Button>
      {!model && <Button variant="outline" onClick={open}>{resolveText(copy.settings)}</Button>}
      <Button variant="primary" disabled={disabled} onClick={proceed}>
        {resolveText(model ? copy.choose : copy.retry)}
      </Button>
    </div>
  </section>
}
