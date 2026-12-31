/** 分流编辑只提交一项，保存后从 Host 重新读取整组比例。 */
import { useState } from 'react'
import type { ConnectionSettingsView, ConnectionVendorView } from '@hua/connections/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import { pluginUnavailable } from './connection-list-domain.ts'
import styles from './settings-models.module.css'

type Member = ConnectionSettingsView
type Edit = { id: string; value: string }

/** 删除服务后剩余权重可能不足 100。显示和编辑预览都按 Host 的最大余数法补齐。 */
function percentages(items: readonly Member[], model: string, edit?: Edit) {
  const rest = items.filter(item => item.id !== edit?.id)
  const weight = (item: Member) => item.modelShares?.[model] ?? 0
  const total = rest.reduce((sum, item) => sum + weight(item), 0)
  const remaining = edit ? 100 - Number(edit.value) : 100
  const result = new Map<string, number>()
  if (edit) result.set(edit.id, Number(edit.value))
  let extra = remaining
  const fractions = rest.map((item, index) => {
    const numerator = remaining * (total ? weight(item) : Number(index === 0))
    const share = Math.floor(numerator / (total || 1))
    result.set(item.id, share)
    extra -= share
    return { id: item.id, fraction: numerator % (total || 1), share }
  })
  for (const item of fractions.sort((a, b) => b.fraction - a.fraction).slice(0, extra)) result.set(item.id, item.share + 1)
  return items.map(item => result.get(item.id) ?? 0)
}

interface Props {
  connections: readonly Member[]
  models: readonly { id: string; displayName: string }[]
  vendors: readonly ConnectionVendorView[]
  save: (id: string, model: string, percent: number) => Promise<void>
  t: (key: ModelsSettingsLocaleKey) => string
}

/** @param props 服务和模型目录。@returns 多个自备密钥服务共同提供的模型。 */
export function ModelShares({ connections, models, vendors, save, t }: Props) {
  const groups = new Map<string, Member[]>()
  for (const item of connections) {
    if (!item.serviceId || item.source !== 'byok') continue
    for (const model of Object.keys(item.modelShares ?? {})) {
      const group = groups.get(model) ?? []
      group.push(item)
      groups.set(model, group)
    }
  }
  const [draft, setDraft] = useState<(Edit & { model: string })>()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState<string>()
  const multiple = [...groups].filter(([, items]) => items.length > 1)
  if (!multiple.length) return null
  return <section className={styles.section} aria-label={t('splitTitle')}>
    <h2 className={styles.sectionTitle}>{t('splitTitle')}</h2>
    {multiple.map(([model, items]) => {
      const edit = draft?.model === model ? draft : undefined
      const invalid = edit && (!/^\d{1,3}$/u.test(edit.value) || Number(edit.value) > 100 ? 'splitInvalid'
        : Number(edit.value) === 0 && !items.some(item => item.id !== edit.id && item.modelShares?.[model]) ? 'splitLast' : undefined)
      const values = percentages(items, model, invalid ? undefined : edit)
      const title = models.find(item => item.id === model)?.displayName ?? model
      const commit = async () => {
        if (!edit || saving) return
        const index = items.findIndex(item => item.id === edit.id)
        if (invalid || index < 0 || Number(edit.value) === percentages(items, model)[index]) {
          setDraft(undefined)
          return
        }
        setSaving(true)
        try { await save(edit.id, model, Number(edit.value)) }
        catch { setFailed(model) }
        finally { setDraft(undefined); setSaving(false) }
      }
      return <section className={styles.splitCard} key={model} aria-label={title}>
        <h3 className={styles.sectionTitle}>{title}</h3>
        <div className={styles.splitBar} aria-hidden="true">
          {items.map((item, i) => values[i] ? <span key={item.id} data-color={i % 5} style={{ flexGrow: values[i] }} /> : null)}
        </div>
        {items.map((item, i) => {
          const name = items.some(other => other.id !== item.id && other.upstream === item.upstream)
            ? item.upstream + ' · ' + String(i + 1) : item.upstream
          const unavailable = pluginUnavailable(item, vendors)
          return <label className={styles.splitLine} key={item.id}>
            <span className={styles.swatch} data-color={i % 5} />
            <strong>{name}</strong>
            {!values[i] && <span>{t('connectionStandby')}</span>}
            {unavailable ? t('statusPluginOff') : !item.enabled ? t('serviceDisabled') : null}
            <span className={styles.percent}>
              <input aria-label={name} type="text" inputMode="numeric"
                value={edit?.id === item.id ? edit.value : values[i]} disabled={unavailable}
                readOnly={saving} aria-invalid={!!invalid && edit.id === item.id}
                onChange={event => { setFailed(undefined); setDraft({ model, id: item.id, value: event.target.value }) }}
                onBlur={() => { if (edit?.id === item.id) void commit() }}
                onKeyDown={event => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                  if (event.key === 'Escape' && edit && !saving) { event.stopPropagation(); setDraft(undefined) }
                }} />%
            </span>
          </label>
        })}
        {(invalid || failed === model) && <span className={styles.rowDetail} data-tone="error" role="alert">{t(invalid ?? 'splitError')}</span>}
      </section>
    })}
  </section>
}
