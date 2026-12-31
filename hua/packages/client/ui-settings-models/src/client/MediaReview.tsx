/** 视频连接的备案配置。仅在用户主动检查时提交当前适配器的字段。 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { IconCheckOutlineRegular, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, RadioCards, Select } from '@hua/ui-kit/client'
import type { ConnectionSettingsView } from '@hua/connections/types'
import type { RelayInput, ReviewSettings } from '@hua/media-review/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import { ReviewStorage } from './ReviewStorage.tsx'
import { PluginField } from './PluginField.tsx'
import styles from './settings-models.module.css'

export interface ReviewActions {
  settings(id: string): Promise<ReviewSettings>
  configure(input: { id: string; adapterId: string; values?: Record<string, string>; createBucket?: boolean; shared?: boolean; relay?: RelayInput }): Promise<ReviewSettings>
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
  const formId = useId()
  const [view, setView] = useState<ReviewSettings>()
  const [selected, select] = useState<string>()
  const [expanded, expand] = useState(false)
  const selectAdapter = useCallback((next: string) => { select(next); expand(true) }, [])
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
  if (failed) return <div className={styles.capability} role="alert">
    <strong>{t('serviceReview')}</strong>
    <span>{t('reviewFailed')}</span>
    <Button onClick={reload}>{t('reviewAgain')}</Button>
  </div>
  const adapter = view?.adapters.find(item => item.id === (selected ?? view.adapterId)) ?? view?.adapters[0]
  if (!view || !adapter) return null
  const saved = view.adapterId === adapter.id
  const ready = saved && view.available && !view.failure && !busy
  let status = t('reviewPending')
  if (busy) status = t('reviewChecking')
  else if (saved && view.failure) status = t(reason(view.failure))
  else if (ready) status = t('reviewPurpose')
  return <div className={styles.registration}>
    <button type="button" className={styles.capability} aria-expanded={expanded} aria-controls={formId}
      onClick={() => { expand(!expanded) }}>
      <strong>{t('serviceReview')}<IconChevronDownOutlineRegular size={16} /></strong>{' '}
      <span>{status}</span>
      {ready && <span role="img" aria-label={t('reviewReady')}><IconCheckOutlineRegular size={16} /></span>}
    </button>
    {view.adapters.length > 1 && <div>
      <Select aria-label={t('reviewProvider')} disabled={busy}
        options={view.adapters.map(item => ({ value: item.id, label: view.adapters.some(other => other.id !== item.id && other.name === item.name)
          ? item.name + ' · ' + item.id : item.name }))}
        onChange={selectAdapter} value={adapter.id} />
    </div>}
    <ReviewForm key={JSON.stringify([adapter.id, view.canRecheck === false])} {...{ id, actions, t, view, adapter, setView, busy, setBusy, expanded, formId }} />
  </div>
}

function ReviewForm({ id, actions, t, view, adapter, setView, busy, setBusy, expanded, formId }: Props & {
  view: ReviewSettings
  adapter: ReviewSettings['adapters'][number]
  setView: (view: ReviewSettings) => void
  expanded: boolean
  formId: string
  busy: boolean
  setBusy: (busy: boolean) => void
}) {
  const saved = view.adapterId === adapter.id
  const storage = adapter.source === 'url' ? view.storage : undefined
  const [choice, choose] = useState<'shared' | 'dedicated'>()
  const shared = !!storage && (!adapter.dedicated || (choice ? choice === 'shared' : saved && !!view.shared))
  // 没有专属存储时，Host 还可能注册了共用的临时地址服务。未保存 S3 时让 Host 选择。
  const missingStorage = shared && !storage.saved
  const changedStorage = !!storage && shared !== !!view.shared
  const defaults: Record<string, string> = Object.fromEntries(adapter.settings.map(field => [
    field.key, field.type === 'secret' ? '' : (saved && view.values?.[field.key]) || field.default || '',
  ]))
  const [draft, update] = useState<Record<string, string>>(defaults)
  const [error, setError] = useState<ModelsSettingsLocaleKey>()
  const checking = useRef(false)
  const lang = actions.language()
  const fields = adapter.settings.filter(field => !shared || (!adapter.dedicated?.fields.includes(field.key)
    && !(field.type === 'select' && field.createBucket)))
  const recheck = saved && view.canRecheck && fields.every(field => draft[field.key] === defaults[field.key])
  const incomplete = !recheck && fields.some(field => !draft[field.key]?.trim())
  const check = useCallback(async (createBucket = false) => {
    if (checking.current || incomplete || (missingStorage && !!adapter.dedicated)) return
    checking.current = true
    setBusy(true)
    setError(undefined)
    try {
      const values = { ...defaults }
      for (const { key } of fields) values[key] = draft[key] ?? ''
      const next = await actions.configure({
        id, adapterId: adapter.id, ...(storage && !missingStorage && { shared }),
        ...(createBucket && { createBucket }), ...(!recheck && { values }),
      })
      setView(next)
      update(Object.fromEntries(adapter.settings.map(field => [field.key, next.values?.[field.key] ?? ''])))
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined
      setError(reason(code))
      if (recheck && !changedStorage) setView({ ...view, available: false, failure: code ?? 'transient' })
    } finally {
      checking.current = false
      setBusy(false)
    }
  }, [actions, adapter, changedStorage, defaults, draft, fields, id, incomplete, missingStorage, recheck, setBusy, setView, shared, storage, view])
  const create = useCallback(() => { void check(true) }, [check])
  const consent = adapter.settings.find(field => field.type === 'select' && field.createBucket)
  const submit = useCallback(() => { void check() }, [check])
  const change = useCallback((key: string, next: string) => {
    setError(undefined)
    update(prev => ({ ...prev, [key]: next }))
  }, [])
  const required = fields.filter(field => field.type === 'secret' || !field.default)
  const more = fields.filter(field => field.type !== 'secret' && field.default)
  const renderField = (field: typeof adapter.settings[number]) => <PluginField key={field.key} field={field}
    value={draft[field.key] ?? ''} busy={busy} change={change} lang={lang} t={t} saved={saved && !!view.canRecheck} />
  return <>
    <div hidden={!expanded} id={formId}>
      <div className={styles.connectionForm}>
        <p className={styles.connectionNote}>{adapter.instructions?.[lang]}
          <a className={styles.connectionLink} href={adapter.helpUrl} target="_blank" rel="noreferrer">{t('reviewGuide')}</a>
        </p>
        {required.map(renderField)}
        {more.length > 0 && <details>
          <summary>{t('reviewMore')}<IconChevronDownOutlineRegular size={16} /></summary>
          <div className={styles.reviewFields}>{more.map(renderField)}</div>
        </details>}
        {error && <p className={styles.rowDetail} role="alert" data-tone="error">{t(error)}</p>}
        {!shared && error === 'reviewBucketMissing' && consent?.type === 'select' && <div className={styles.rowActions}>
          <Button disabled={busy || incomplete} onClick={create}>{t('reviewCreateBucket')}</Button>
          <span>{consent.hint?.[lang]}</span>
        </div>}
        <div className={styles.rowActions}>
          <Button variant="primary" busy={busy} disabled={incomplete || (missingStorage && !!adapter.dedicated)} onClick={submit}>
            {t(busy ? 'reviewChecking' : recheck && !changedStorage ? 'reviewAgain' : 'reviewSave')}
          </Button>
          {incomplete && <span>{t('reviewRequired')}</span>}
        </div>
      </div>
    </div>
    {storage && <div className={styles.storage}>
      <span>{t('storageNote')}</span>
      {adapter.dedicated && <RadioCards aria-label={t('storageTitle')} layout="row" disabled={busy}
        value={shared ? 'shared' : 'dedicated'} onChange={choose} options={[
          { value: 'dedicated', label: adapter.dedicated.label?.[lang] ?? t('storageDedicated'), description: t('storageAuto') },
          { value: 'shared', label: t('storageOther'), description: t('storageExamples') },
        ]} />}
      {shared && <ReviewStorage storage={storage} adapterId={adapter.id} {...{ id, actions, t, setView, busy, setBusy }} />}
      {(missingStorage || changedStorage) && <span className={styles.connectionNote}>
        {t(missingStorage ? 'storageRequired' : 'storageConfirm')}
      </span>}
    </div>}
  </>
}
