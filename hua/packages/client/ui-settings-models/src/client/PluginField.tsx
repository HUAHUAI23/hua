/** 生成连接和备案适配器的双语表单字段。 */
import { useCallback, type ChangeEvent } from 'react'
import type { PluginSetting } from '@hua/connections/types'
import { Field, SecretInput, Select, TextInput } from '@hua/ui-kit/client'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** @param props 声明、当前值和编辑状态。@returns 密钥不回填的表单控件。 */
export function PluginField({ field, value, busy, change, lang, t, saved, focus }: {
  field: PluginSetting
  value: string
  busy: boolean
  change: (key: string, next: string) => void
  lang: 'zh' | 'en'
  t: (key: ModelsSettingsLocaleKey) => string
  saved: boolean
  focus?: boolean
}) {
  const label = field.label[lang]
  const choose = useCallback((next: string) => { change(field.key, next) }, [change, field.key])
  const edit = useCallback((event: ChangeEvent<HTMLInputElement>) => { choose(event.target.value) }, [choose])
  return <Field label={label} hint={field.type === 'secret' ? undefined : field.hint?.[lang]}>
    {field.type === 'select' ? <Select aria-label={label} value={value} disabled={busy} onChange={choose}
      options={field.options.map(item => ({ label: item.label[lang], value: item.value }))} />
      : field.type === 'secret' ? <SecretInput data-modal-autofocus={focus ? '' : undefined} t={t} value={value} disabled={busy} onChange={edit}
        placeholder={saved ? t('reviewSaved') : ''} />
        : <TextInput autoComplete="off" value={value} disabled={busy} onChange={edit} />}
  </Field>
}
