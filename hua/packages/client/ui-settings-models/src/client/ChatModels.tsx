/** Chat model selection and explicit network checks for an unsaved connection. */
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent } from 'react'
import { validChatId, type ChatProbeInput, type ChatProbeResult, type ConnectionSettingsView, type VendorOfferView } from '@hua/connections/types'
import { Button, Field, TextInput } from '@hua/ui-kit/client'
import { draftFormat, type ConnectionDraft } from './connection-dialog-domain.ts'
import { testMessage } from './connection-health-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

interface Props {
  draft: ConnectionDraft
  offer: VendorOfferView | undefined
  connection: ConnectionSettingsView | undefined
  error: ModelsSettingsLocaleKey | undefined
  change: (patch: Partial<ConnectionDraft>) => void
  probeChat: (input: ChatProbeInput) => Promise<ChatProbeResult>
  t: (key: ModelsSettingsLocaleKey) => string
}

function feedback(result: ChatProbeResult, t: Props['t'], model?: string): string {
  const { outcome, models } = result
  if (outcome === 'ok') return model ? t('modelWorks') : t('listedModels').replace('{count}', String(models?.length))
  if (outcome === 'model') return t('modelNotFound')
  if (outcome === 'empty') return t('listEmpty')
  if (!model && outcome === 'unsupported') return t('listUnsupported')
  const message = t(testMessage(outcome).messageKey)
  return model ? message : `${message} ${t('manualHint')}`
}

/** Render catalog choices alongside fetched and manually added models. */
export function ChatModels({ draft, offer, connection, error, change, probeChat, t }: Props) {
  const { addition, models, includeCatalog, chatModelNames } = draft
  const [query, setQuery] = useState('')
  const [fetched, setFetched] = useState<readonly string[]>([])
  const [busy, setBusy] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [invalid, setInvalid] = useState<ModelsSettingsLocaleKey>()
  // Keep explicit choices separate from defaults so a second list can replace the first.
  const manual = useRef(new Map<string, boolean>(models.map(id => [id, true])))
  const active = useRef(false)
  const revision = useRef(0)
  const format = draftFormat(offer, draft)
  const address = draft.channel === 'relay' ? draft.baseUrl.trim() : offer?.baseUrl
  useEffect(() => {
    setFetched([])
    setNotice(undefined)
    return () => { revision.current++ }
  }, [address, draft.secret, format, draft.channel])
  const catalog = useMemo(() => new Map(offer?.models.map(item => [item.id, item.name])), [offer])
  const extras = models.filter(id => !catalog.has(id))
  const checked = (id: string) => (includeCatalog && catalog.has(id)) || models.includes(id)
  const choices = [...new Set([...extras, ...fetched, ...catalog.keys()])]
  const label = (id: string) => catalog.get(id) ?? (Object.hasOwn(chatModelNames, id) ? chatModelNames[id] : id)
  const filter = query.trim().toLowerCase()
  const visible = choices.filter(id => [id, label(id)].some(value => value?.toLowerCase().includes(filter)))

  function toggle(id: string) {
    manual.current.set(id, !checked(id))
    if (catalog.has(id) && includeCatalog) {
      change({ includeCatalog: false, models: [...extras, ...[...catalog.keys()].filter(item => item !== id)] })
    } else if (checked(id)) {
      change({
        models: models.filter(item => item !== id),
        visionModels: draft.visionModels.filter(item => item !== id),
        chatModelNames: Object.fromEntries(Object.entries(chatModelNames).filter(([key]) => key !== id)),
      })
    } else change({ models: [...models, id] })
  }

  const add = useCallback(() => {
    if (!addition) return
    const id = addition.id.trim()
    const name = addition.name.trim()
    if (!validChatId(id)) { setInvalid('invalidModel'); return }
    if (catalog.has(id) || models.includes(id)) { setInvalid('duplicateModel'); return }
    manual.current.set(id, true)
    change({
      addition: undefined, models: [...models, id],
      ...(name && { chatModelNames: { ...chatModelNames, [id]: name } }),
      ...(addition.vision && { visionModels: [...draft.visionModels, id] }),
    })
    setQuery('')
    setInvalid(undefined)
  }, [addition, catalog, change, chatModelNames, draft.visionModels, models])

  const runProbe = useCallback(async (model?: string) => {
    if (active.current) return
    const secret = draft.secret.trim()
    if (!secret && !connection?.credentialConfigured) { setNotice(t('errorSecretRequired')); return }
    if (!address && !connection) { setNotice(t('errorBaseUrlRequired')); return }
    const sequence = revision.current
    active.current = true
    setBusy(model ?? '')
    setNotice(undefined)
    let result: ChatProbeResult
    try {
      result = await probeChat({
        format, ...(connection && { id: connection.id }), ...(address && { baseUrl: address }),
        ...(secret && { secret }), ...(model && { model }),
      })
    } catch {
      result = { outcome: 'unreachable' }
    } finally {
      active.current = false
      setBusy(undefined)
    }
    if (sequence !== revision.current) return
    if (!model && result.outcome === 'ok' && result.models?.length) {
      if (draft.channel === 'relay') {
        const selected = new Set(result.models)
        for (const [id, enabled] of manual.current) {
          if (enabled) selected.add(id)
          else selected.delete(id)
        }
        change({ includeCatalog: false, models: [...selected] })
      }
      setFetched(result.models)
      setQuery('')
    }
    setNotice([model, feedback(result, t, model)].filter(Boolean).join(' · '))
  }, [address, change, connection, draft.channel, draft.secret, format, probeChat, t])

  const probe = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    void runProbe(event.currentTarget.dataset.model)
  }, [runProbe])
  const start = useCallback(() => {
    setInvalid(undefined)
    change({ addition: { id: query.trim(), name: '', vision: false } })
  }, [change, query])
  const cancel = useCallback(() => { change({ addition: undefined }) }, [change])
  const search = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value) }, [])
  const editId = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setInvalid(undefined)
    if (addition) change({ addition: { ...addition, id: event.target.value } })
  }, [addition, change])
  const editName = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    if (addition) change({ addition: { ...addition, name: event.target.value } })
  }, [addition, change])

  return <div className={styles.connectionFixed} role="group" aria-label={t('chatModels')}>
    <div className={styles.chatActions}>
      <span>{t('chatModels')}</span>
      <Button busy={busy === ''} disabled={busy !== undefined} onClick={probe}>{t('listChatModels')}</Button>
      <Button disabled={!!addition} onClick={start}>{t('addChatModel')}</Button>
    </div>
    {addition && <div className={styles.connectionFixed}>
      <div className={styles.chatNames}>
        <Field label={t('modelIdLabel')} error={invalid && t(invalid)}>
          <TextInput autoFocus autoComplete="off" maxLength={200} spellCheck={false} value={addition.id}
            onChange={editId} />
        </Field>
        <Field label={t('displayLabel')}>
          <TextInput autoComplete="off" maxLength={200} value={addition.name}
            onChange={editName} />
        </Field>
      </div>
      <div className={styles.chatActions}>
        <label className={styles.checkboxRow}>
          <input type="checkbox" checked={addition.vision}
            onChange={event => { change({ addition: { ...addition, vision: event.target.checked } }) }} />
          {t('fieldVision')}
        </label>
        <Button variant="ghost" onClick={cancel}>{t('kitCancel')}</Button>
        <Button onClick={add}>{t('confirmModel')}</Button>
      </div>
    </div>}
    {error && <span role="alert">{t(error)}</span>}
    {notice && <span role="status" className={styles.visionModel}>{notice}</span>}
    {choices.length > 0 && <>
      {choices.length > 5 || query ? <TextInput type="search" aria-label={t('modelFilter')} placeholder={t('modelFilter')}
        value={query} onChange={search} /> : null}
      {catalog.size > 0 && <label className={styles.checkboxRow}>
        <input type="checkbox" checked={includeCatalog}
          onChange={event => {
            for (const id of catalog.keys()) manual.current.set(id, event.target.checked)
            change({ includeCatalog: event.target.checked, models: extras })
          }} />
        {t('allCatalog')}
      </label>}
      <p className={styles.connectionNote}>{t('modelFee')}</p>
      <div className={[styles.chatChoices, 'scrollable'].join(' ')}>
        {visible.map(id => <div className={styles.chatActions} key={id}>
          <label className={styles.checkboxRow}>
            <input type="checkbox" checked={checked(id)} onChange={() => { toggle(id) }} />
            <span className={styles.visionModel}>{label(id)}{label(id) !== id && <small className={styles.connectionNote}>{id}</small>}</span>
          </label>
          <Button variant="ghost" busy={busy === id} disabled={busy !== undefined}
            aria-label={`${t('modelTest')} ${id}`} data-model={id} onClick={probe}>{t('modelTest')}</Button>
        </div>)}
      </div>
    </>}
  </div>
}
