/** 保存共享对象存储只更新存储目标，备案绑定由所在服务单独确认。 */
import { useCallback, useRef, useState, type ChangeEvent } from 'react'
import type { RelayInput, RelaySettings, ReviewSettings } from '@hua/media-review/types'
import { Button, Field, SecretInput, Select, TextInput } from '@hua/ui-kit/client'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import type { ReviewActions } from './MediaReview.tsx'
import styles from './settings-models.module.css'

const failureKeys = {
  endpoint: 'storageEndpointError', credentials: 'storageKeysError', bucket: 'storageBucketError',
  permission: 'reviewPermission', read: 'storageReadError', delete: 'storageDeleteError',
  busy: 'storageBusy', save: 'storageSaveError',
} satisfies Record<NonNullable<ReviewSettings['storageFailure']>, ModelsSettingsLocaleKey>

interface StorageProps {
  storage: RelaySettings
  id: string
  adapterId: string
  actions: ReviewActions
  busy: boolean
  setBusy: (busy: boolean) => void
  setView: (next: ReviewSettings) => void
  t: (key: ModelsSettingsLocaleKey) => string
}

/** @param props 当前备案服务与所有服务共用的存储目标。@returns 不回填密钥的 S3 表单。 */
export function ReviewStorage({ storage, id, adapterId, actions, busy, setBusy, setView, t }: StorageProps) {
  const { saved, presets, warnings } = storage
  const [editing, edit] = useState(!saved)
  const [preset, setPreset] = useState('custom')
  const [draft, update] = useState<RelayInput>({
    endpoint: '', region: '', bucket: '', style: 'virtual', ...saved, accessKeyId: '', secretAccessKey: '',
  })
  const [error, fail] = useState<ModelsSettingsLocaleKey>()
  const checking = useRef(false)
  const change = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = event.target
    fail(undefined)
    update(prev => {
      const template = presets.find(item => item.id === preset)?.endpoint
      const auto = name === 'region' && template && prev.endpoint === template.replace('{region}', prev.region)
      return { ...prev, [name]: value, ...(auto && { endpoint: template.replace('{region}', value) }) }
    })
  }, [preset, presets])
  const choose = useCallback((key: string) => {
    const next = presets.find(item => item.id === key)
    if (!next) return
    fail(undefined)
    setPreset(key)
    update(prev => ({
      ...prev, region: next.region, style: next.style, endpoint: next.endpoint.replace('{region}', next.region),
    }))
  }, [presets])
  const selectStyle = useCallback((style: 'path' | 'virtual') => { update(prev => ({ ...prev, style })) }, [])
  const save = useCallback(() => {
    if (checking.current) return
    checking.current = true
    setBusy(true)
    fail(undefined)
    void actions.configure({ id, adapterId, relay: draft }).then(view => {
      if (view.storageFailure) { fail(failureKeys[view.storageFailure]); return }
      setView(view)
      update(prev => ({ ...prev, accessKeyId: '', secretAccessKey: '' }))
      edit(false)
    }, () => { fail('storageSaveError') }).finally(() => {
      checking.current = false
      setBusy(false)
    })
  }, [actions, adapterId, draft, id, setBusy, setView])
  const show = useCallback(() => { edit(true) }, [])
  const cancel = useCallback(() => {
    if (!saved) return
    update({ ...saved, accessKeyId: '', secretAccessKey: '' })
    setPreset('custom')
    fail(undefined)
    edit(false)
  }, [saved])
  const field = (name: keyof RelayInput, label: ModelsSettingsLocaleKey, secret = false) =>
    <Field label={t(label)}>{secret
      ? <SecretInput name={name} t={t} value={draft[name] ?? ''} disabled={busy} onChange={change} />
      : <TextInput name={name} autoComplete="off" value={draft[name] ?? ''} disabled={busy} onChange={change} />}
    </Field>
  return <div className={styles.reviewFields}>
    {saved && <div className={styles.rowActions}>
      <bdi>{saved.bucket} · {saved.endpoint}</bdi>
      {!editing && <Button disabled={busy} onClick={show}>{t('serviceChange')}</Button>}
    </div>}
    {warnings.map(warning => <span key={warning} role="alert">
      {t(warning === 'private_network' ? 'storagePrivate' : 'storageExpiration')}
    </span>)}
    {editing && <>
      <span className={styles.connectionNote}>{t('storageCost')}</span>
      <Field label={t('storagePreset')}>
        <Select disabled={busy} value={preset} onChange={choose} options={presets.map(item => ({
          value: item.id, label: item.id === 'custom' ? t('storageCustom') : item.id.toUpperCase(),
        }))} />
      </Field>
      {field('region', 'storageRegion')}
      {field('endpoint', 'storageEndpoint')}
      {field('bucket', 'storageBucket')}
      <Field label={t('storageStyle')}>
        <Select disabled={busy} value={draft.style ?? 'virtual'} onChange={selectStyle} options={[
          { value: 'virtual', label: t('storageVirtual') }, { value: 'path', label: t('storagePath') },
        ]} />
      </Field>
      {field('accessKeyId', 'storageId', true)}
      {field('secretAccessKey', 'storageSecret', true)}
      {error && <span role="alert" data-tone="error" className={styles.rowDetail}>{t(error)}</span>}
      <div className={styles.rowActions}>
        <Button onClick={save} busy={busy} disabled={[draft.endpoint, draft.bucket, draft.region, draft.accessKeyId, draft.secretAccessKey].some(value => !value.trim())}>{t('storageSave')}</Button>
        {saved && <Button onClick={cancel} disabled={busy}>{t('kitCancel')}</Button>}
      </div>
    </>}
  </div>
}
