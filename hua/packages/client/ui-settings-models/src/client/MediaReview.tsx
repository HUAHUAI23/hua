/** 视频连接的备案配置。仅在用户主动检查时提交当前适配器的字段。 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Button, Field, SecretInput, Select, TextInput } from '@hua/ui-kit/client'
import type { ConnectionSettingsView } from '@hua/connections/types'
import type { ReviewSettings } from '@hua/media-review/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

export interface ReviewActions {
  settings(id: string): Promise<ReviewSettings>
  configure(input: { id: string; adapterId: string; values?: Record<string, string>; createBucket?: boolean }): Promise<ReviewSettings>
  language(): 'zh' | 'en'
}

interface Props {
  id: string
  actions: ReviewActions
  t: (key: ModelsSettingsLocaleKey) => string
}

function reason(code: string | null | undefined): ModelsSettingsLocaleKey {
  switch (code?.replace(/^HUA_MEDIA_REVIEW_/, '').toLowerCase()) {
    case 'bucket_missing': return 'reviewBucketMissing'
    case 'permission_denied': return 'reviewPermission'
    case 'auth_failed': return 'reviewAuth'
    case 'source_unreachable': return 'reviewSource'
    case 'space_unavailable': return 'reviewSpace'
    case 'rejected': return 'reviewRejected'
    case 'upload_timeout': return 'reviewTimeout'
    default: return 'reviewFailed'
  }
}

/** @param props 当前视频连接和检查操作。@returns 无适配器时隐藏的备案行。 */
export function MediaReview({ connection, revision, actions, t }: Omit<Props, 'id'> & {
  connection: ConnectionSettingsView
  revision: number | undefined
}) {
  const id = connection.id
  const [view, setView] = useState<ReviewSettings>()
  const [selected, select] = useState<string>()
  const [failed, fail] = useState(false)
  const [attempt, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    void actions.settings(connection.id).then(next => {
      if (active) { fail(false); setView(next) }
    }, () => { if (active) fail(true) })
    return () => { active = false }
  }, [actions, connection, revision, attempt])
  const reload = useCallback(() => { fail(false); refresh(n => n + 1) }, [])
  if (failed) return <div className={styles.rowDetail} role="alert">{t('registrationTitle')} · {t('reviewFailed')}
    <Button onClick={reload}>{t('reviewAgain')}</Button></div>
  const adapter = view?.adapters.find(item => item.id === (selected ?? view.adapterId)) ?? view?.adapters[0]
  if (!view || !adapter) return null
  const status = view.failure ? t(reason(view.failure)) : view.available ? t('reviewReady') : t('reviewPending')
  return <details className={styles.rowDetail}>
    <summary>{t('registrationTitle')} · {busy ? t('reviewChecking') : status}</summary>
    <div className={styles.connectionForm}>
      {view.adapters.length > 1 && <Select aria-label={t('reviewProvider')} disabled={busy}
        options={view.adapters.map(item => ({ value: item.id, label: view.adapters.some(other => other.id !== item.id && other.name === item.name)
          ? item.name + ' · ' + item.id : item.name }))}
        onChange={select} value={adapter.id} />}
      <ReviewForm key={JSON.stringify([adapter.id, view.canRecheck === false])} {...{ id, actions, t, view, adapter, setView, busy, setBusy }} />
    </div>
  </details>
}

function ReviewForm({ id, actions, t, view, adapter, setView, busy, setBusy }: Props & {
  view: ReviewSettings
  adapter: ReviewSettings['adapters'][number]
  setView: (view: ReviewSettings) => void
  busy: boolean
  setBusy: (busy: boolean) => void
}) {
  const saved = view.adapterId === adapter.id
  const defaults: Record<string, string> = Object.fromEntries(adapter.settings.map(field => [
    field.key, field.type === 'secret' ? '' : (saved && view.values?.[field.key]) || field.default || '',
  ]))
  const [draft, update] = useState<Record<string, string>>(defaults)
  const [error, setError] = useState<ModelsSettingsLocaleKey>()
  const checking = useRef(false)
  const lang = actions.language()
  const recheck = saved && view.canRecheck && adapter.settings.every(field => draft[field.key] === defaults[field.key])
  const incomplete = !recheck && adapter.settings.some(field => !draft[field.key]?.trim())
  const check = useCallback(async (createBucket = false) => {
    if (checking.current || incomplete) return
    checking.current = true
    setBusy(true)
    setError(undefined)
    try {
      const next = await actions.configure({ id, adapterId: adapter.id, ...(createBucket && { createBucket }), ...(!recheck && { values: draft }) })
      setView(next)
      update(Object.fromEntries(adapter.settings.map(field => [field.key, next.values?.[field.key] ?? ''])))
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined
      setError(reason(code))
      if (recheck) setView({ ...view, available: false, failure: code ?? 'transient' })
    } finally {
      checking.current = false
      setBusy(false)
    }
  }, [actions, adapter, draft, id, incomplete, recheck, setBusy, setView, view])
  const create = useCallback(() => { void check(true) }, [check])
  const consent = adapter.settings.find(field => field.type === 'select' && field.createBucket)
  const submit = useCallback(() => { void check() }, [check])
  const change = useCallback((key: string, next: string) => {
    setError(undefined)
    update(prev => ({ ...prev, [key]: next }))
  }, [])
  const required = adapter.settings.filter(field => field.type === 'secret' || !field.default)
  const more = adapter.settings.filter(field => field.type !== 'secret' && field.default)
  const renderField = (field: typeof adapter.settings[number]) => <ReviewField key={field.key} field={field}
    value={draft[field.key] ?? ''} busy={busy} change={change} lang={lang} t={t} saved={saved && !!view.canRecheck} />
  return <>
    <p className={styles.connectionNote}>{adapter.instructions?.[lang]}
      <a className={styles.connectionLink} href={adapter.helpUrl} target="_blank" rel="noreferrer">{t('reviewGuide')}</a>
    </p>
    {required.map(renderField)}
    {more.length > 0 && <details>
      <summary>{t('reviewMore')}</summary>
      <div className={styles.reviewFields}>{more.map(renderField)}</div>
    </details>}
    {error && <p className={styles.rowDetail} role="alert" data-tone="error">{t(error)}</p>}
    {error === 'reviewBucketMissing' && consent?.type === 'select' && <div className={styles.rowActions}>
      <Button disabled={busy || incomplete} onClick={create}>{t('reviewCreateBucket')}</Button>
      <span>{consent.hint?.[lang]}</span>
    </div>}
    <div className={styles.rowActions}>
      <Button variant="primary" busy={busy} disabled={incomplete} onClick={submit}>
        {t(busy ? 'reviewChecking' : recheck ? 'reviewAgain' : 'reviewSave')}
      </Button>
      {incomplete && <span>{t('reviewRequired')}</span>}
    </div>
  </>
}

function ReviewField({ field, value, busy, change, lang, t, saved }: {
  field: ReviewSettings['adapters'][number]['settings'][number]
  value: string
  busy: boolean
  change: (key: string, next: string) => void
  lang: 'zh' | 'en'
  t: Props['t']
  saved: boolean
}) {
  const label = field.label[lang]
  const choose = useCallback((next: string) => { change(field.key, next) }, [change, field.key])
  const edit = useCallback((event: ChangeEvent<HTMLInputElement>) => { choose(event.target.value) }, [choose])
  return <Field label={label} hint={field.type === 'secret' ? undefined : field.hint?.[lang]}>
    {field.type === 'select' ? <Select aria-label={label} value={value} disabled={busy} onChange={choose}
      options={field.options.map(item => ({ label: item.label[lang], value: item.value }))} />
      : field.type === 'secret' ? <SecretInput t={t} value={value} disabled={busy} onChange={edit}
        placeholder={saved ? t('reviewSaved') : ''} />
        : <TextInput autoComplete="off" value={value} disabled={busy} onChange={edit} />}
  </Field>
}
