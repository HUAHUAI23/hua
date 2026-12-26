/** Chat model prices: source, per-million-token rates, user overrides, and deep-link focus. */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type {
  ChatModelPriceEntry,
  LlmModelPriceInput,
  LlmModelPriceView,
} from '@hua/connections/types'
import {
  PRICE_CURRENCIES,
  PRICE_RATE_FIELDS,
  createPriceDraft,
  filterPriceEntries,
  splitModelKey,
  validatePriceDraft,
  type PriceDraft,
  type PriceRateField,
} from './model-price-domain.ts'
import type { PriceFocus } from './price-focus.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

/** Host price operations consumed by the price list. */
export interface ModelPriceActions {
  readonly listChatModelPrices: () => Promise<readonly ChatModelPriceEntry[]>
  readonly getModelPrice: (provider: string, model: string) => Promise<LlmModelPriceView>
  readonly saveModelPrice: (input: LlmModelPriceInput) => Promise<LlmModelPriceView>
  readonly removeModelPrice: (provider: string, model: string) => Promise<LlmModelPriceView>
}

type Translate = (key: ModelsSettingsLocaleKey) => string

interface Props {
  readonly actions: ModelPriceActions
  readonly focus: PriceFocus
  /** Changes whenever the connections that supply models change. */
  readonly revision: string
  /** Called with the number of models whose price the person has to enter. */
  readonly onMissingChange?: (count: number) => void
  readonly t: Translate
}

const RATE_LABELS: Readonly<Record<PriceRateField, ModelsSettingsLocaleKey>> = {
  input: 'priceInput',
  output: 'priceOutput',
  cacheRead: 'priceCacheRead',
  cacheWrite: 'priceCacheWrite',
}

/** Render every chat model with its price source and an inline editor. */
export function ModelPricesSection({ actions, focus, revision, onMissingChange, t }: Props) {
  const [entries, setEntries] = useState<readonly ChatModelPriceEntry[]>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<string>()
  const requested = useSyncExternalStore(focus.subscribe, focus.getSnapshot)

  useEffect(() => {
    let closed = false
    setFailed(false)
    void actions.listChatModelPrices().then(
      next => { if (!closed) setEntries(next) },
      () => { if (!closed) setFailed(true) },
    )
    return () => { closed = true }
  }, [actions, attempt, revision])

  const missing = entries?.filter(entry => entry.effective === undefined).length
  useEffect(() => {
    if (missing !== undefined) onMissingChange?.(missing)
  }, [missing, onMissingChange])

  // A linked model may be missing from every provider catalog, so its row is added on demand.
  useEffect(() => {
    if (requested === undefined || !entries) return
    let closed = false
    const open = (): void => {
      setSearch('')
      setEditing(requested)
      focus.consume()
    }
    if (entries.some(entry => entry.modelKey === requested)) {
      open()
      return
    }
    const target = splitModelKey(requested, entries.map(entry => entry.provider))
    if (!target) {
      focus.consume()
      return
    }
    void actions.getModelPrice(target.provider, target.model).then(
      view => {
        if (closed) return
        setEntries([{ ...view, providerName: view.provider }, ...entries])
        open()
      },
      () => { if (!closed) setFailed(true) },
    )
    return () => { closed = true }
  }, [actions, entries, focus, requested])

  const update = useCallback((view: LlmModelPriceView) => {
    setEntries(previous => previous?.map(entry =>
      entry.modelKey === view.modelKey ? { ...view, providerName: entry.providerName } : entry))
  }, [])
  const close = useCallback(() => { setEditing(undefined) }, [])

  const visible = entries ? filterPriceEntries(entries, search) : []

  return (
    <div className={styles.section}>
      <p className={styles.sectionSubtitle}>{t('priceSectionSubtitle')}</p>

      {failed ? (
        <div className={styles.inlineBanner} role="alert">
          <span>{t('priceLoadError')}</span>
          <button type="button" className={styles.smallButton} onClick={() => { setAttempt(value => value + 1) }}>
            {t('retry')}
          </button>
        </div>
      ) : null}

      {!entries ? (
        failed ? null : <p className={styles.sectionSubtitle} role="status">{t('priceLoading')}</p>
      ) : entries.length === 0 ? (
        <div className={styles.stateBox}>
          <p className={styles.stateDescription}>{t('priceEmpty')}</p>
        </div>
      ) : (
        <>
          <input
            type="search"
            className={styles.searchInput}
            value={search}
            aria-label={t('priceSearch')}
            placeholder={t('priceSearch')}
            onChange={event => { setSearch(event.target.value) }}
          />
          {visible.length === 0 ? <p className={styles.sectionSubtitle} role="status">{t('priceNoMatch')}</p> : null}
          <ul className={styles.priceList}>
            {visible.map(entry => (
              <PriceRow
                key={entry.modelKey}
                entry={entry}
                editing={editing === entry.modelKey}
                actions={actions}
                t={t}
                onEdit={setEditing}
                onClose={close}
                onChanged={update}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

interface RowProps {
  readonly entry: ChatModelPriceEntry
  readonly editing: boolean
  readonly actions: ModelPriceActions
  readonly t: Translate
  readonly onEdit: (modelKey: string) => void
  readonly onClose: () => void
  readonly onChanged: (view: LlmModelPriceView) => void
}

function PriceRow({ entry, editing, actions, t, onEdit, onClose, onChanged }: RowProps) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState(false)
  const price = entry.effective
  const source = price === undefined ? 'unknown' : price.source

  const run = useCallback(async (operation: () => Promise<LlmModelPriceView>, announce: boolean): Promise<void> => {
    setBusy(true)
    setFailed(false)
    setSaved(false)
    try {
      onChanged(await operation())
      setSaved(announce)
      onClose()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }, [onChanged, onClose])
  const save = useCallback((input: LlmModelPriceInput) => {
    void run(() => actions.saveModelPrice(input), true)
  }, [actions, run])

  return (
    <li className={styles.priceRow} data-model-key={entry.modelKey} data-price-source={source}>
      <div className={styles.cardHeader}>
        <div className={styles.cardIdentity}>
          <h3 className={styles.cardTitle}>{entry.model}</h3>
          <span className={styles.badge}>{entry.providerName}</span>
          <span className={source === 'unknown' ? styles.priceUnknownBadge : styles.enabledBadge}>
            {t(source === 'unknown' ? 'priceSourceUnknown' : source === 'user' ? 'priceSourceUser' : 'priceSourceBuiltin')}
          </span>
        </div>
        {editing ? null : (
          <div className={styles.cardActions}>
            <button type="button" className={styles.smallButton} disabled={busy}
              onClick={() => { setSaved(false); onEdit(entry.modelKey) }}>
              {t(price === undefined ? 'priceAdd' : 'priceEdit')}
            </button>
            {entry.user ? (
              <button type="button" className={styles.smallButton} disabled={busy}
                onClick={() => { void run(() => actions.removeModelPrice(entry.provider, entry.model), false) }}>
                {t(entry.builtin ? 'priceRestore' : 'priceClear')}
              </button>
            ) : null}
          </div>
        )}
      </div>

      {price === undefined ? (
        <p className={styles.sectionSubtitle}>{t('priceUnknownNote')}</p>
      ) : (
        <dl className={styles.priceRates}>
          {PRICE_RATE_FIELDS.map(field => (
            <div key={field} className={styles.metaItem}>
              <dt className={styles.metaLabel}>{t(RATE_LABELS[field])}</dt>
              <dd className={styles.metaValue}>{price[field]} {price.currency}</dd>
            </div>
          ))}
        </dl>
      )}

      {editing ? (
        <PriceEditor entry={entry} busy={busy} t={t} onCancel={onClose} onSave={save} />
      ) : null}
      {failed ? <p className={styles.priceError} role="alert">{t('priceSaveError')}</p> : null}
      {saved ? <p className={styles.sectionSubtitle} role="status">{t('priceSaved')}</p> : null}
    </li>
  )
}

function PriceEditor({ entry, busy, t, onSave, onCancel }: {
  readonly entry: ChatModelPriceEntry
  readonly busy: boolean
  readonly t: Translate
  readonly onSave: (input: LlmModelPriceInput) => void
  readonly onCancel: () => void
}) {
  const [draft, setDraft] = useState<PriceDraft>(() => createPriceDraft(entry))
  const [invalid, setInvalid] = useState<readonly PriceRateField[]>([])
  const form = useRef<HTMLFormElement>(null)

  useEffect(() => {
    form.current?.scrollIntoView({ block: 'nearest' })
    form.current?.querySelector('input')?.focus({ preventScroll: true })
  }, [])

  return (
    <form
      ref={form}
      className={styles.priceForm}
      aria-label={`${t('priceFormLabel')} ${entry.model}`}
      noValidate
      onSubmit={event => {
        event.preventDefault()
        const result = validatePriceDraft(entry, draft)
        if (result.ok) {
          setInvalid([])
          onSave(result.value)
        } else {
          setInvalid(result.invalid)
        }
      }}
    >
      <div className={styles.priceFields}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('priceCurrency')}</span>
          <select className={styles.selectInput} value={draft.currency} disabled={busy}
            onChange={event => {
              const currency = PRICE_CURRENCIES.find(item => item === event.target.value)
              if (currency) setDraft(previous => ({ ...previous, currency }))
            }}>
            {PRICE_CURRENCIES.map(currency => <option key={currency} value={currency}>{currency}</option>)}
          </select>
        </label>
        {PRICE_RATE_FIELDS.map(field => (
          <label key={field} className={styles.field}>
            <span className={styles.fieldLabel}>{t(RATE_LABELS[field])}</span>
            <input className={styles.textInput} inputMode="decimal" value={draft[field]} disabled={busy}
              aria-invalid={invalid.includes(field)}
              onChange={event => {
                const value = event.target.value
                setDraft(previous => ({ ...previous, [field]: value }))
              }} />
          </label>
        ))}
      </div>
      <p className={styles.fieldHint}>{t('priceHint')}</p>
      {invalid.length ? <p className={styles.priceError} role="alert">{t('priceInvalid')}</p> : null}
      <div className={styles.cardActions}>
        <button type="submit" className={styles.primaryButton} disabled={busy}>
          {t(busy ? 'priceSaving' : 'priceSave')}
        </button>
        <button type="button" className={styles.secondaryButton} disabled={busy} onClick={onCancel}>
          {t('priceCancel')}
        </button>
      </div>
    </form>
  )
}
